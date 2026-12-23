// Savings goal progress. Pure: no I/O. Money in integer minor units of goal.currency.
import { accountBalance } from './ledger.js';
import { convert } from './fx.js';
import { addDays, addMonths } from './format.js';

// Round half away from zero.
const roundHalf = (x) => Math.sign(x) * Math.round(Math.abs(x));

// Earmarked balance in goal currency using only live entries dated on/before `asOf`.
function earmarked(goal, accounts, entries, rates, asOf) {
  const upTo = entries.filter((e) => !e.deletedAt && e.date <= asOf);
  let sum = 0;
  for (const id of goal.accountIds ?? []) {
    const a = accounts.find((x) => x.id === id);
    if (!a) continue;
    sum += convert(accountBalance(a, upTo), a.currency, goal.currency, rates);
  }
  return sum;
}

export function goalProgress(goal, accounts, entries, rates, todayIso) {
  const target = goal.targetAmount;
  const saved = earmarked(goal, accounts, entries, rates, todayIso);
  const before = earmarked(goal, accounts, entries, rates, addDays(todayIso, -90));
  const monthlyRate = roundHalf((saved - before) / 3) || 0;
  const pct = target > 0 && saved > 0 ? Math.min(100, Math.round((saved / target) * 100)) : 0;

  let projectedDate = null;
  if (target > 0 && saved >= target) projectedDate = todayIso;
  else if (target > 0 && monthlyRate > 0) projectedDate = addMonths(todayIso, Math.ceil((target - saved) / monthlyRate));

  // Reached counts as on track even past the deadline; with no deadline any projection is on track.
  const reached = target > 0 && saved >= target;
  const onTrack = reached || (projectedDate !== null && (!goal.targetDate || projectedDate <= goal.targetDate));
  return { saved, pct, monthlyRate, projectedDate, onTrack };
}
