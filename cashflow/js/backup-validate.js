// Backup file validation, shared by the import confirm sheet (settings-logic backupSummary) and
// store.importJson. Pure: no DOM, no I/O. A file is accepted only if EVERY record is well formed and
// every account reference resolves inside the file; otherwise nothing is imported.
// Returns {ok, errors, counts, backup}: errors are short user-readable lines ("Entry 12: ..."),
// at most MAX_ERRORS; backup is the parsed file minus device-local settings (rates).
import { CURRENCIES, ACCOUNT_TYPES, DEVICE_LOCAL_SETTINGS as LOCAL_ONLY, HABIT_KINDS, HABIT_ICONS, HABIT_TEMPLATES, HABIT_NAME_MAX, hasBadKeys, isBadKey } from './models.js';
import { validateSpace, validateBoard, validateTask } from './todos.js';
import { isIsoDate } from './format.js';

const SPLIT_GROUP_MAX = 40; // same limit as js/split.js (not imported: keeps this module free of UI code)

export const NOT_BACKUP = 'This file isn’t a MICKEY backup. Choose a file exported from MICKEY.';
export const MAX_ERRORS = 5;
const KEYS = ['accounts', 'entries', 'rules', 'goals', 'settings'];
const OPTIONAL_KEYS = ['habits', 'habitLogs', 'spaces', 'boards', 'tasks']; // added later: older backups don't have them
const KINDS = ['spend', 'income', 'transfer'];
const FREQUENCIES = ['weekly', 'monthly', 'yearly'];
const THEMES = ['system', 'light', 'dark'];
const DEVICE_LOCAL_SETTINGS = new Set(LOCAL_ONLY);
const NOUN = { accounts: 'Account', entries: 'Entry', rules: 'Repeating item', goals: 'Goal', settings: 'Setting', habits: 'Habit', habitLogs: 'Habit tick', spaces: 'Space', boards: 'Board', tasks: 'Task' };

const isRecord = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isText = (v) => typeof v === 'string' && v.trim() !== '';
const isInt = (v) => Number.isSafeInteger(v);
const isPositive = (v) => isInt(v) && v > 0;
const minor = (cur) => (cur === 'INR' ? 'paise' : cur === 'GBP' ? 'pence' : 'pence or paise');
const wholeAbove = (label, cur) => `${label} must be a whole number of ${minor(cur)} above zero`;

function checkAccount(a, has) {
  const out = [];
  if (!isText(a.name)) out.push('name is missing');
  if (!ACCOUNT_TYPES.includes(a.type)) out.push('unknown account type');
  if (!CURRENCIES.includes(a.currency)) out.push('currency must be GBP or INR');
  if (!isInt(a.openingBalance)) out.push(`opening balance must be a whole number of ${minor(a.currency)}`);
  if (a.parentId != null && (!has(a.parentId) || a.parentId === a.id)) out.push('parent account not in this file');
  if (a.maturesToAccountId != null && (!has(a.maturesToAccountId) || a.maturesToAccountId === a.id)) out.push('maturity account not in this file');
  if (a.maturityDate != null && !isIsoDate(a.maturityDate)) out.push('maturity date must be a real date');
  if (a.createdOn != null && !isIsoDate(a.createdOn)) out.push('creation date must be a real date');
  if (a.settleBy != null && (a.type !== 'shared' || !isIsoDate(a.settleBy))) out.push('settle-by date must be a real date on a shared account');
  for (const [k, label] of [['statementDay', 'statement day'], ['dueDay', 'due day']]) {
    if (a[k] != null && !(isInt(a[k]) && a[k] >= 1 && a[k] <= 28)) out.push(`${label} must be 1 to 28`);
  }
  if (a.creditLimit != null && !(isInt(a.creditLimit) && a.creditLimit >= 0)) out.push(`credit limit must be a whole number of ${minor(a.currency)}`);
  if (a.rateAPR != null && !(typeof a.rateAPR === 'number' && Number.isFinite(a.rateAPR) && a.rateAPR >= 0 && a.rateAPR <= 100)) out.push('interest rate must be 0 to 100');
  if (a.instalments != null) {
    if (!Array.isArray(a.instalments)) out.push('instalments must be a list');
    else a.instalments.forEach((r, i) => {
      if (!isRecord(r) || !isIsoDate(r.dueDate) || !isPositive(r.amount)) out.push(`instalment ${i + 1} needs a real date and an amount above zero`);
      else if (r.paidBy != null && !(typeof r.paidBy === 'string' && r.paidBy.length > 0 && r.paidBy.length <= 100)) out.push(`instalment ${i + 1} has an unreadable payment link`);
    });
  }
  return out;
}

/** Shared by entries and rules: kind, amount, currency, accounts, transfer destination, category. */
function checkMoneyMove(r, has) {
  const out = [];
  if (!KINDS.includes(r.kind)) out.push('kind must be spend, income or transfer');
  if (!isPositive(r.amount)) out.push(wholeAbove('amount', r.currency));
  if (!CURRENCIES.includes(r.currency)) out.push('currency must be GBP or INR');
  if (!has(r.accountId)) out.push('account not in this file');
  if (r.kind === 'transfer') {
    if (!has(r.toAccountId) || r.toAccountId === r.accountId) out.push('destination account not in this file');
    if (r.toAmount != null && !isPositive(r.toAmount)) out.push(wholeAbove('amount received', null));
    if (r.rate != null && !(typeof r.rate === 'number' && Number.isFinite(r.rate) && r.rate > 0)) out.push('rate must be above zero');
  }
  if (r.categoryId != null && typeof r.categoryId !== 'string') out.push('category must be text');
  if (r.note != null && typeof r.note !== 'string') out.push('note must be text');
  return out;
}

function checkEntry(e, has) {
  const out = checkMoneyMove(e, has);
  if (!isIsoDate(e.date)) out.push('date must be a real date (YYYY-MM-DD)');
  // Links the two records of a split bill (js/split.js).
  if (e.splitGroup != null && !(isText(e.splitGroup) && e.splitGroup.length <= SPLIT_GROUP_MAX)) out.push('split link must be short text');
  return out;
}

function checkRule(r, has) {
  const out = checkMoneyMove(r, has);
  if (!FREQUENCIES.includes(r.frequency)) out.push('repeat must be weekly, monthly or yearly');
  if (!isIsoDate(r.startDate)) out.push('start date must be a real date (YYYY-MM-DD)');
  if (r.endDate != null && !isIsoDate(r.endDate)) out.push('end date must be a real date (YYYY-MM-DD)');
  if (r.dayOfMonth != null && !(isInt(r.dayOfMonth) && r.dayOfMonth >= 1 && r.dayOfMonth <= 31)) out.push('day of month must be 1 to 31');
  return out;
}

function checkGoal(g, has) {
  const out = [];
  if (!isText(g.name)) out.push('name is missing');
  if (!CURRENCIES.includes(g.currency)) out.push('currency must be GBP or INR');
  if (!isPositive(g.targetAmount)) out.push(wholeAbove('target', g.currency));
  if (g.targetDate != null && !isIsoDate(g.targetDate)) out.push('deadline must be a real date (YYYY-MM-DD)');
  if (!Array.isArray(g.accountIds) || g.accountIds.some((id) => !has(id))) out.push('linked account not in this file');
  return out;
}

function checkSetting(s) {
  const v = s.value;
  if (s.id === 'displayCurrency' && !CURRENCIES.includes(v)) return ['display currency must be GBP or INR'];
  if (s.id === 'bufferCurrency' && !CURRENCIES.includes(v)) return ['buffer currency must be GBP or INR'];
  if (s.id === 'buffer' && !(isInt(v) && v >= 0)) return ['safety buffer must be a whole number of pence or paise'];
  if (s.id === 'theme' && !THEMES.includes(v)) return ['theme must be system, light or dark'];
  if (s.id === 'categories' && v != null && !isRecord(v)) return ['categories must be a list of settings'];
  return [];
}

const isAmount = (p) => isPositive(p.amount) && CURRENCIES.includes(p.currency);
function checkRuleParams(rule) {
  if (!isRecord(rule) || !HABIT_TEMPLATES.includes(rule.template)) return 'unknown money habit';
  const p = rule.params ?? {};
  if (!isRecord(p)) return 'money habit settings are malformed';
  if (p.categoryId != null && !(isText(p.categoryId) && p.categoryId.length <= 60)) return 'category must be text';
  const t = rule.template;
  if ((t === 'weekly_spend_under' || t === 'save_monthly') && !isAmount(p)) return 'amount must be a whole number of pence or paise above zero, in GBP or INR';
  if (t === 'category_limit_per_week' && !(isText(p.categoryId) && isInt(p.maxCount) && p.maxCount >= 0 && p.maxCount <= 99)) return 'needs a category and a limit of 0 to 99';
  return null;
}
function checkSchedule(s) {
  if (!isRecord(s)) return 'schedule is missing';
  if (s.type === 'daily') return null;
  if (s.type === 'weekdays') {
    const ok = Array.isArray(s.days) && s.days.length > 0 && s.days.every((d) => isInt(d) && d >= 0 && d <= 6) && new Set(s.days).size === s.days.length;
    return ok ? null : 'weekdays must be a list of days 0 to 6';
  }
  if (s.type === 'perWeek') return isInt(s.times) && s.times >= 1 && s.times <= 7 ? null : 'times a week must be 1 to 7';
  return 'unknown schedule';
}
/** A habit (js/habits.js). Ids never contain ':' (habit tick ids are `${habitId}:${date}`). */
function checkHabit(hb) {
  const out = [];
  if (hb.id.includes(':')) out.push('id must not contain a colon');
  const name = typeof hb.name === 'string' ? hb.name.trim() : '';
  if (!name || name.length > HABIT_NAME_MAX) out.push(`name must be 1 to ${HABIT_NAME_MAX} characters`);
  if (!HABIT_ICONS.includes(hb.icon)) out.push('unknown icon');
  if (!HABIT_KINDS.includes(hb.kind)) out.push('kind must be manual or auto');
  if (!isIsoDate(hb.startDate)) out.push('start date must be a real date (YYYY-MM-DD)');
  if (hb.archived != null && typeof hb.archived !== 'boolean') out.push('archived must be true or false');
  const problem = hb.kind === 'manual' ? checkSchedule(hb.schedule) : hb.kind === 'auto' ? checkRuleParams(hb.rule) : null;
  if (problem) out.push(problem);
  return out;
}
/** A tick: id is exactly `${habitId}:${date}`; hasHabit says whether the habit is known (file / shape). */
function checkHabitLog(l, hasHabit) {
  const out = [];
  if (!isIsoDate(l.date)) out.push('date must be a real date (YYYY-MM-DD)');
  if (!isText(l.habitId) || l.habitId.includes(':') || l.id !== `${l.habitId}:${l.date}`) out.push('id must be the habit id and date');
  else if (!hasHabit(l.habitId)) out.push('habit not in this file');
  return out;
}

/** Problems with a habit record about to be saved (empty list = fine). Used by the store. */
export const habitProblems = (rec) => (isRecord(rec) && isText(rec.id) ? checkHabit(rec) : ['missing id']);

const CHECKS = { accounts: checkAccount, entries: checkEntry, rules: checkRule, goals: checkGoal, settings: checkSetting, habits: checkHabit, habitLogs: checkHabitLog,
  // To-dos (js/todos.js): shape only here; validateBackup also resolves their references inside the file.
  spaces: (r) => validateSpace(r), boards: (r) => validateBoard(r), tasks: (r) => validateTask(r) };

/** Settings that sync between devices (device-local ones like rates never do). */
export const SYNCED_SETTINGS = Object.freeze(['displayCurrency', 'buffer', 'bufferCurrency', 'theme', 'categories']);

const strings = (v) => Array.isArray(v) && v.every((x) => typeof x === 'string');
function checkCategoriesStrict(v) {
  if (!isRecord(v)) return ['categories must be a list of settings'];
  if (v.custom != null && !(Array.isArray(v.custom) && v.custom.every((c) => isRecord(c) && isText(c.id) && isText(c.label) && (c.icon == null || typeof c.icon === 'string')))) return ['custom categories are malformed'];
  if (v.labels != null && !(isRecord(v.labels) && Object.values(v.labels).every((x) => typeof x === 'string'))) return ['category labels are malformed'];
  if (v.hidden != null && !strings(v.hidden)) return ['hidden categories are malformed'];
  return [];
}

/**
 * Problems with ONE record arriving from sync (empty list = acceptable), using the same strict rules as
 * a backup file: integer minor-unit amounts, known currencies/kinds/types, real ISO dates. Stricter than
 * import where sync needs it: demo records, unknown or device-local settings and dangerous keys are
 * refused. Account references are only checked for shape (the account may arrive in a later page).
 */
export function syncRecordProblems(storeName, rec) {
  const check = CHECKS[storeName];
  if (!check) return ['unknown table'];
  if (!isRecord(rec) || !isText(rec.id) || isBadKey(rec.id)) return ['missing id'];
  if (hasBadKeys(rec)) return ['unexpected field'];
  if (typeof rec.updatedAt !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(rec.updatedAt)) return ['bad timestamp'];
  if (rec.deletedAt != null && (typeof rec.deletedAt !== 'string' || Number.isNaN(Date.parse(rec.deletedAt)))) return ['bad timestamp'];
  if (rec.isDemo) return ['demo record'];
  if (storeName === 'settings') {
    if (!SYNCED_SETTINGS.includes(rec.id)) return ['unknown setting'];
    if (rec.id === 'categories') return checkCategoriesStrict(rec.value);
    if (rec.id === 'theme' && !THEMES.includes(rec.value)) return ['unknown theme'];
    return checkSetting(rec);
  }
  if (storeName === 'habitLogs' || storeName === 'habits') {
    // Tombstones are checked like live records here: a tick's id must always name its habit and date.
    if (storeName === 'habits' && rec.deletedAt) return rec.id.includes(':') ? ['bad id'] : [];
    return check(rec, (id) => !isBadKey(id));
  }
  return check(rec, (id) => isText(id) && !isBadKey(id));
}

/** text: the file's contents (a string) or an already parsed object. */
export function validateBackup(text) {
  const fail = (errors) => ({ ok: false, errors: errors.slice(0, MAX_ERRORS), counts: null, backup: null });
  let badKey = false;
  let b = text;
  if (typeof text === 'string') {
    try {
      b = JSON.parse(text, (k, v) => { if (isBadKey(k)) badKey = true; return v; });
    } catch { return fail([NOT_BACKUP]); }
  }
  if (!isRecord(b) || b.version !== 1 || KEYS.some((k) => !Array.isArray(b[k]))) return fail([NOT_BACKUP]);
  if (OPTIONAL_KEYS.some((k) => b[k] != null && !Array.isArray(b[k]))) return fail([NOT_BACKUP]);
  if (badKey) return fail(['The file contains an unexpected field (__proto__ or constructor), so it can’t be imported.']);
  b = { ...b, ...Object.fromEntries(OPTIONAL_KEYS.map((k) => [k, b[k] ?? []])) };

  const accountIds = new Set(b.accounts.filter((a) => isRecord(a) && isText(a.id)).map((a) => a.id));
  const has = (id) => typeof id === 'string' && accountIds.has(id);
  const habitIds = new Set(b.habits.filter((x) => isRecord(x) && isText(x.id) && !x.deletedAt).map((x) => x.id));
  const hasHabit = (id) => habitIds.has(id);
  const liveById = (list) => new Map(list.filter((x) => isRecord(x) && isText(x.id) && !x.deletedAt).map((x) => [x.id, x]));
  const spaces = liveById(b.spaces);
  const boards = liveById(b.boards);
  const problemsOf = (key, rec) => {
    if (key === 'boards') return spaces.has(rec.spaceId) ? validateBoard(rec) : ['space not in this file'];
    if (key === 'tasks') return boards.has(rec.boardId) ? validateTask(rec, boards.get(rec.boardId)) : ['board not in this file'];
    return CHECKS[key](rec, key === 'habitLogs' ? hasHabit : has);
  };
  const errors = [];
  for (const key of [...KEYS, ...OPTIONAL_KEYS]) {
    const seen = new Set();
    b[key].forEach((rec, i) => {
      if (errors.length >= MAX_ERRORS) return;
      const label = `${NOUN[key]} ${i + 1}`;
      if (!isRecord(rec)) { errors.push(`${label}: not a record`); return; }
      if (!isText(rec.id) || isBadKey(rec.id)) { errors.push(`${label}: missing id`); return; }
      if (seen.has(rec.id)) { errors.push(`${label}: duplicate id`); return; }
      seen.add(rec.id);
      if (rec.deletedAt) return; // tombstones carry no money
      const problems = problemsOf(key, rec);
      if (problems.length) errors.push(`${label}: ${problems[0]}`);
    });
  }
  if (errors.length) return fail(errors);

  // Undo can bring a to-do tombstone back, so a malformed one (hand-edited file) is left out.
  for (const k of ['spaces', 'boards', 'tasks']) b[k] = b[k].filter((r) => !r.deletedAt || (typeof r.deletedAt === 'string' && !Number.isNaN(Date.parse(r.deletedAt)) && !CHECKS[k](r).length));

  const liveCount = (k) => b[k].filter((r) => !r.deletedAt).length;
  return {
    ok: true,
    errors: [],
    counts: { accounts: liveCount('accounts'), entries: liveCount('entries'), rules: liveCount('rules'), goals: liveCount('goals'), habits: liveCount('habits'), spaces: liveCount('spaces'), boards: liveCount('boards'), tasks: liveCount('tasks') },
    backup: { ...b, settings: b.settings.filter((s) => !DEVICE_LOCAL_SETTINGS.has(s.id)) },
  };
}

/** One message for the UI: the first few problems, and that nothing was imported. */
export function backupErrorMessage(errors) {
  if (errors.length === 1 && errors[0] === NOT_BACKUP) return NOT_BACKUP;
  if (errors.length === 1 && !/^\w[\w ]* \d+:/.test(errors[0])) return errors[0];
  const shown = errors.slice(0, 3).join('. ');
  return `This backup has problems, so nothing was imported. ${shown}.`;
}
