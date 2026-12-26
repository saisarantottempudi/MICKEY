// Constants and tiny predicates only. Money is integer minor units + currency code.
export const CURRENCIES = ['INR', 'GBP'];

const BAD_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const MAX_DEPTH = 8;
/** Names that must never be used as a record id or field name. */
export const isBadKey = (k) => BAD_KEYS.has(k);
/** True if v (deeply) has a __proto__ / constructor / prototype key, or nests absurdly deep. */
export function hasBadKeys(v, depth = 0) {
  if (v === null || typeof v !== 'object') return false;
  if (depth > MAX_DEPTH) return true;
  return Object.keys(v).some((k) => BAD_KEYS.has(k) || hasBadKeys(v[k], depth + 1));
}

// Settings that belong to one device and never leave it: not synced, not exported, not imported.
// The one list shared by the store (outbox/applyRemote/export), backup validation and sync.
// The app PIN (js/pin.js) is kept in localStorage, not in settings; its names are listed so that a
// record carrying one is dropped everywhere too.
export const DEVICE_LOCAL_SETTINGS = Object.freeze(['rates', 'pin', 'pinAttempts', 'pinAutoLock']);

export const ACCOUNT_TYPES = ['current', 'savings', 'pot', 'deposit', 'credit_card', 'pay_later', 'cash', 'shared'];

export const SPEND_CATEGORIES = [
  { id: 'health', label: 'Health', icon: '🩺' },
  { id: 'shopping', label: 'Shopping', icon: '🛍️' },
  { id: 'electronics', label: 'Electronics', icon: '💻' },
  { id: 'entertainment', label: 'Entertainment', icon: '🎬' },
  { id: 'subscriptions', label: 'Subscriptions', icon: '🔁' },
  { id: 'travel', label: 'Travel', icon: '✈️' },
  { id: 'transport', label: 'Transport', icon: '🚌' },
  { id: 'gifts', label: 'Gifts', icon: '🎁' },
  { id: 'donation', label: 'Donation', icon: '🤲' },
  { id: 'takeout', label: 'Takeout', icon: '🥡' },
  { id: 'groceries', label: 'Groceries', icon: '🛒' },
  { id: 'rent-housing', label: 'Rent/Housing', icon: '🏠' },
  { id: 'bills-utilities', label: 'Bills & Utilities', icon: '💡' },
  { id: 'phone-internet', label: 'Phone & Internet', icon: '📱' },
  { id: 'education', label: 'Education', icon: '🎓' },
  { id: 'insurance', label: 'Insurance', icon: '🛡️' },
  { id: 'personal-care', label: 'Personal Care', icon: '💇' },
  { id: 'fees-interest', label: 'Fees & Interest', icon: '🏦' },
  { id: 'visa-immigration', label: 'Visa & Immigration', icon: '🛂' },
  { id: 'family-support', label: 'Family Support', icon: '👪' },
  { id: 'other', label: 'Other', icon: '📦' },
];

export const INCOME_CATEGORIES = [
  { id: 'salary', label: 'Salary', icon: '💼' },
  { id: 'interest', label: 'Interest', icon: '📈' },
  { id: 'other', label: 'Other', icon: '💰' },
];

export function isLiability(account) {
  return account.type === 'credit_card' || account.type === 'pay_later';
}

/** Splitwise-style either-way balance: positive = others owe you, negative = you owe them. */
export function isShared(account) {
  return account?.type === 'shared';
}

export function isSpendable(account) {
  if (isShared(account)) return false; // a receivable / payable, never cash to spend
  if (typeof account.spendable === 'boolean') return account.spendable;
  return ['current', 'cash', 'savings'].includes(account.type);
}

// ---------------------------------------------------------------- habits (js/habits.js)
export const HABIT_KINDS = Object.freeze(['manual', 'auto']);
export const HABIT_NAME_MAX = 40;
/** Fixed glyph set (inline SVG ids drawn by js/ui/habit-icons.js); the first is the default. */
export const HABIT_ICONS = Object.freeze(['check', 'walk', 'run', 'dumbbell', 'book', 'water', 'moon', 'leaf', 'pen', 'code', 'coin', 'heart']);
/** Auto money-habit templates: evaluated from entries on the fly, never stored as logs. */
export const HABIT_TEMPLATES = Object.freeze(['no_spend_day', 'log_daily', 'weekly_spend_under', 'category_limit_per_week', 'save_monthly', 'no_new_paylater_month']);
/** Manual schedule weekdays are 0 = Monday ... 6 = Sunday (weeks start on Monday everywhere). */
export const HABIT_SCHEDULES = Object.freeze(['daily', 'weekdays', 'perWeek']);
/** Account types that count as savings for the save_monthly habit. */
export const SAVINGS_TYPES = Object.freeze(['savings', 'pot', 'deposit']);
