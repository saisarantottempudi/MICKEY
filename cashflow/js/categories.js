// Live category list: built-ins (models.js) plus the user's custom spend categories, renamed labels
// and hidden flags. Pure: no DOM, no I/O, never mutates inputs. Stored as the `categories` setting
// (synced like other settings):
//   { custom: [{id, label, icon}], labels: {'spend:takeout': 'Eating out'}, hidden: ['spend:gifts'] }
// Labels and hidden flags are keyed `${kind}:${id}` because spend and income both have an 'other'.
// Custom categories are spend-only. Hidden categories leave the Add picker; entries keep their label.
import { SPEND_CATEGORIES, INCOME_CATEGORIES } from './models.js';

export const CATEGORY_MAX = 24;
/** Small fixed set of plain symbols for custom categories (the first is the default). */
export const CATEGORY_GLYPHS = ['•', '★', '◆', '▲', '■', '♥', '✦', '☀', '☂', '✿', '♪', '☕'];

const BUILT_IN = { spend: SPEND_CATEGORIES, income: INCOME_CATEGORIES };
const kindOf = (k) => (k === 'income' ? 'income' : 'spend');
const key = (kind, id) => `${kindOf(kind)}:${id}`;
const fail = (m) => new Error(m);

/** Normalised copy of settings.categories; anything malformed is dropped. */
export function categoryConfig(settings) {
  const raw = settings?.categories;
  const ok = raw && typeof raw === 'object' && !Array.isArray(raw);
  const custom = ok && Array.isArray(raw.custom)
    ? raw.custom.filter((c) => c && typeof c.id === 'string' && typeof c.label === 'string')
      .map((c) => ({ id: c.id, label: c.label, icon: CATEGORY_GLYPHS.includes(c.icon) ? c.icon : CATEGORY_GLYPHS[0] }))
    : [];
  const labels = {};
  if (ok && raw.labels && typeof raw.labels === 'object' && !Array.isArray(raw.labels)) {
    for (const [k, v] of Object.entries(raw.labels)) if (typeof v === 'string' && v.trim()) labels[k] = v;
  }
  const hidden = ok && Array.isArray(raw.hidden) ? raw.hidden.filter((x) => typeof x === 'string') : [];
  return { custom, labels, hidden };
}

/**
 * Categories of `kind` as [{id, label, icon, kind, builtIn, hidden}]: built-ins in model order, then
 * custom (spend only) by label. Hidden ones are left out unless includeHidden.
 */
export function categoriesFor(settings, kind, { includeHidden = false } = {}) {
  const k = kindOf(kind);
  const cfg = categoryConfig(settings);
  const hidden = new Set(cfg.hidden);
  const built = BUILT_IN[k].map((c) => ({
    id: c.id, label: cfg.labels[key(k, c.id)] ?? c.label, icon: c.icon, kind: k, builtIn: true, hidden: hidden.has(key(k, c.id)),
  }));
  const custom = k === 'spend'
    ? cfg.custom.map((c) => ({ ...c, kind: k, builtIn: false, hidden: hidden.has(key(k, c.id)) }))
      .sort((a, b) => a.label.localeCompare(b.label))
    : [];
  return [...built, ...custom].filter((c) => includeHidden || !c.hidden);
}

export function findCategory(settings, kind, id) {
  return categoriesFor(settings, kind, { includeHidden: true }).find((c) => c.id === id) ?? null;
}

/**
 * resolve(kind, id) -> the live category, with unknown / missing ids folded into that kind's Other.
 * Builds one Map per kind on first use, so view-models can resolve thousands of entries cheaply.
 * Insights and Activity both use it, so a drill-down always matches the figure it came from.
 */
export function categoryResolver(settings) {
  const maps = {};
  return (kind, id) => {
    const k = kindOf(kind);
    const m = maps[k] ??= new Map(categoriesFor(settings, k, { includeHidden: true }).map((c) => [c.id, c]));
    return m.get(id) ?? m.get('other');
  };
}

/** Live label; an unknown id falls back to that kind's "Other" label. */
export function categoryLabel(settings, kind, id) {
  return (findCategory(settings, kind, id) ?? findCategory(settings, kind, 'other')).label;
}

function cleanName(name, settings, kind, exceptId) {
  const label = String(name ?? '').trim().replace(/\s+/g, ' ');
  if (!label) throw fail('Enter a name');
  if (label.length > CATEGORY_MAX) throw fail(`Use ${CATEGORY_MAX} characters or fewer`);
  const lower = label.toLowerCase();
  const clash = categoriesFor(settings, kind, { includeHidden: true })
    .find((c) => c.id !== exceptId && c.label.toLowerCase() === lower);
  if (clash) throw fail(`There’s already a category called ${clash.label}`);
  return label;
}

const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'category';

/** Add a custom spend category. Returns {config, id}. Throws Error(message) when invalid. */
export function addCategory(settings, { name, icon } = {}) {
  const cfg = categoryConfig(settings);
  const label = cleanName(name, settings, 'spend');
  if (icon != null && icon !== '' && !CATEGORY_GLYPHS.includes(icon)) throw fail('Choose one of the symbols');
  const taken = new Set([...SPEND_CATEGORIES, ...INCOME_CATEGORIES, ...cfg.custom].map((c) => c.id));
  const base = `custom-${slug(label)}`;
  let id = base;
  for (let n = 2; taken.has(id); n++) id = `${base}-${n}`;
  return {
    id,
    config: { ...cfg, custom: [...cfg.custom, { id, label, icon: icon || CATEGORY_GLYPHS[0] }] },
  };
}

/** Rename any category. Renaming a built-in back to its own name drops the override. */
export function renameCategory(settings, kind, id, name) {
  const k = kindOf(kind);
  const cfg = categoryConfig(settings);
  const cat = findCategory(settings, k, id);
  if (!cat) throw fail('Category not found');
  const label = cleanName(name, settings, k, id);
  if (!cat.builtIn) {
    return { ...cfg, custom: cfg.custom.map((c) => (c.id === id ? { ...c, label } : c)) };
  }
  const labels = { ...cfg.labels };
  const original = BUILT_IN[k].find((c) => c.id === id).label;
  if (label === original) delete labels[key(k, id)]; else labels[key(k, id)] = label;
  return { ...cfg, labels };
}

/** Hide or show a category. "Other" is the fallback and can't be hidden. */
export function setCategoryHidden(settings, kind, id, hide) {
  const k = kindOf(kind);
  if (id === 'other') throw fail('Other can’t be hidden: it’s used when no category is chosen');
  const cfg = categoryConfig(settings);
  if (!findCategory(settings, k, id)) throw fail('Category not found');
  const rest = cfg.hidden.filter((x) => x !== key(k, id));
  return { ...cfg, hidden: hide ? [...rest, key(k, id)] : rest };
}

export function categoryInUse(kind, id, entries, rules) {
  const k = kindOf(kind);
  const uses = (r) => r && !r.deletedAt && r.kind === k && r.categoryId === id;
  return (entries ?? []).some(uses) || (rules ?? []).some(uses);
}

/** Delete an unused custom category. Throws Error('BuiltIn') or Error('InUse'). */
export function deleteCategory(settings, id, entries, rules) {
  const cfg = categoryConfig(settings);
  if (!cfg.custom.some((c) => c.id === id)) throw fail('BuiltIn');
  if (categoryInUse('spend', id, entries, rules)) throw fail('InUse');
  return {
    ...cfg,
    custom: cfg.custom.filter((c) => c.id !== id),
    hidden: cfg.hidden.filter((x) => x !== key('spend', id)),
  };
}
