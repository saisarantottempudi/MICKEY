// Transactions (Activity) view-model. Pure: no DOM, no I/O. Real entries only; recurring rules are
// projected by the forecast and never listed here.
import { formatMoney, addDays } from '../format.js';
import { convert, FALLBACK_RATES } from '../fx.js';
import { isLiability } from '../models.js';
import { categoryResolver } from '../categories.js';
import { isIsoDate } from './entry-form.js';

export const DEFAULT_LIMIT = 200;
export const DELETED_ACCOUNT = 'Deleted account';

const live = (xs) => (xs ?? []).filter((r) => r && !r.deletedAt);
const fmt = (iso, o) => new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', ...o }).format(new Date(`${iso}T00:00:00Z`));

/** "Today", "Yesterday", "Tomorrow", "Mon 3 Jan", or "Tue 1 Dec 2026" outside the current year. */
export function dayLabel(iso, todayIso) {
  if (iso === todayIso) return 'Today';
  if (iso === addDays(todayIso, -1)) return 'Yesterday';
  if (iso === addDays(todayIso, 1)) return 'Tomorrow';
  const sameYear = iso.slice(0, 4) === todayIso.slice(0, 4);
  const wd = fmt(iso, { weekday: 'short' });
  const dm = fmt(iso, { day: 'numeric', month: 'short', ...(sameYear ? {} : { year: 'numeric' }) });
  return `${wd} ${dm}`;
}

/**
 * Filters from the hash query: `?account=<id>`, `?category=<id>` (implies kind spend: Insights drills
 * down into spend), `&from=YYYY-MM-DD&to=YYYY-MM-DD` (a range only when both are valid and from <= to).
 */
export function parseTxnQuery(hash) {
  const q = String(hash ?? '').split('?')[1];
  if (!q) return {};
  const p = new URLSearchParams(q);
  const out = {};
  if (p.get('account')) out.accountId = p.get('account');
  if (p.get('category')) { out.categoryId = p.get('category'); out.kind = 'spend'; }
  const from = p.get('from');
  const to = p.get('to');
  if (isIsoDate(from) && isIsoDate(to) && from <= to) { out.from = from; out.to = to; }
  return out;
}

/**
 * filters: {q, kind ('spend'|'income'|'transfer', anything else = all), categoryId, accountId, from?, to?}
 * Returns {currency, groups: [{date, label, rows}], total, shown, hasMore, summary: {count, net, currency}, isEmpty}.
 * summary.net: income minus spend in the display currency; transfers count only when filtering by
 * account (money moved out of or into that account).
 */
export function transactionsViewModel(state, filters = {}, todayIso, limit = DEFAULT_LIMIT, { format = formatMoney } = {}) {
  const settings = state?.settings ?? {};
  const currency = settings.displayCurrency === 'INR' ? 'INR' : 'GBP';
  const rates = settings.rates ?? FALLBACK_RATES;
  const byId = new Map(live(state?.accounts).map((a) => [a.id, a]));
  const nameOf = (id) => byId.get(id)?.name ?? DELETED_ACCOUNT;
  const all = live(state?.entries);

  const kind = ['spend', 'income', 'transfer'].includes(filters.kind) ? filters.kind : null;
  const q = String(filters.q ?? '').trim().toLowerCase();
  const { categoryId, accountId } = filters;
  const from = isIsoDate(filters.from) ? filters.from : null;
  const to = isIsoDate(filters.to) ? filters.to : null;
  // Live labels (renamed / custom / hidden categories) from the categories setting.
  // Unknown ids resolve to Other exactly as Insights does, so drill-downs match its figures.
  const resolve = categoryResolver(settings);
  const category = (e) => resolve(e.kind === 'income' ? 'income' : 'spend', e.categoryId);

  const titleOf = (e, cat) => {
    if (e.kind === 'transfer') {
      const dst = byId.get(e.toAccountId);
      if (dst && isLiability(dst)) return `Pay bill · ${dst.name}`;
      // Shared (split) accounts: the others' share of a bill you paid, or money settling up.
      const shared = [dst, byId.get(e.accountId)].find((a) => a?.type === 'shared');
      if (shared) return `${e.splitGroup && shared === dst ? 'Split' : 'Settle up'} · ${shared.name}`;
      return 'Transfer';
    }
    return e.kind === 'income' && cat.id === 'other' ? 'Income' : cat.label;
  };
  // Search text without formatting anything (formatting is done for the shown rows only).
  const haystack = (e) => {
    const cat = e.kind === 'transfer' ? null : category(e);
    return [e.note, cat?.label, titleOf(e, cat), nameOf(e.accountId), e.kind === 'transfer' ? nameOf(e.toAccountId) : '']
      .filter(Boolean).join(' ').toLowerCase();
  };

  const rowOf = (e) => {
    const cat = e.kind === 'transfer' ? null : category(e);
    const dst = e.kind === 'transfer' ? byId.get(e.toAccountId) : null;
    const title = titleOf(e, cat);
    const sign = e.kind === 'spend' ? '−' : e.kind === 'income' ? '+' : '';
    const conv = convert(e.amount, e.currency, currency, rates);
    const toCurrency = dst?.currency;
    const cross = e.kind === 'transfer' && e.toAmount != null && toCurrency && toCurrency !== e.currency;
    return {
      id: e.id,
      kind: e.kind,
      date: e.date,
      currency: e.currency,
      title,
      icon: cat?.icon ?? null,
      subtitle: e.kind === 'transfer' ? `${nameOf(e.accountId)} → ${nameOf(e.toAccountId)}` : nameOf(e.accountId),
      note: e.note ?? '',
      amountDisplay: `${sign}${format(e.amount, e.currency)}`,
      toAmountDisplay: cross ? format(e.toAmount, toCurrency) : null,
      converted: e.kind === 'spend' ? -conv : conv,
      tone: e.kind,
      split: !!e.splitGroup,
    };
  };

  const matches = all.filter((e) => (!kind || e.kind === kind)
    && (!categoryId || (e.kind !== 'transfer' && category(e).id === categoryId))
    && (!accountId || e.accountId === accountId || e.toAccountId === accountId)
    && (!from || e.date >= from) && (!to || e.date <= to))
    .filter((e) => !q || haystack(e).includes(q))
    .sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0)
      || String(b.updatedAt ?? '').localeCompare(String(a.updatedAt ?? ''))
      || String(a.id).localeCompare(String(b.id)));

  let net = 0;
  for (const e of matches) {
    if (e.kind === 'income') net += convert(e.amount, e.currency, currency, rates);
    else if (e.kind === 'spend') net -= convert(e.amount, e.currency, currency, rates);
    else if (accountId) {
      if (e.accountId === accountId) net -= convert(e.amount, e.currency, currency, rates);
      if (e.toAccountId === accountId) {
        const dstCur = byId.get(e.toAccountId)?.currency ?? e.currency;
        net += e.toAmount != null ? convert(e.toAmount, dstCur, currency, rates) : convert(e.amount, e.currency, currency, rates);
      }
    }
  }

  const cap = Number.isFinite(limit) && limit > 0 ? Math.floor(limit) : DEFAULT_LIMIT;
  const groups = [];
  for (const e of matches.slice(0, cap)) {
    let g = groups[groups.length - 1];
    if (!g || g.date !== e.date) { g = { date: e.date, label: dayLabel(e.date, todayIso), rows: [] }; groups.push(g); }
    g.rows.push(rowOf(e));
  }

  return {
    currency,
    groups,
    total: matches.length,
    shown: Math.min(cap, matches.length),
    hasMore: matches.length > cap,
    summary: { count: matches.length, net, currency },
    isEmpty: all.length === 0,
  };
}
