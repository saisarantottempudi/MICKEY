import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  categoryConfig, categoriesFor, categoryLabel, findCategory, addCategory, renameCategory,
  setCategoryHidden, deleteCategory, categoryInUse, CATEGORY_MAX, CATEGORY_GLYPHS,
} from '../js/categories.js';
import { SPEND_CATEGORIES, INCOME_CATEGORIES } from '../js/models.js';

const S = (categories) => ({ displayCurrency: 'GBP', categories });

test('no setting: built-ins in model order, nothing hidden', () => {
  assert.deepEqual(categoryConfig({}), { custom: [], labels: {}, hidden: [] });
  const spend = categoriesFor({}, 'spend');
  assert.deepEqual(spend.map((c) => c.id), SPEND_CATEGORIES.map((c) => c.id));
  assert.ok(spend.every((c) => c.builtIn && !c.hidden && c.kind === 'spend'));
  assert.deepEqual(categoriesFor({}, 'income').map((c) => c.id), INCOME_CATEGORIES.map((c) => c.id));
});

test('malformed setting is ignored, never throws', () => {
  for (const bad of [null, 'x', 5, { custom: 'x', labels: 3, hidden: {} }, { custom: [null, { id: 5 }] }]) {
    assert.deepEqual(categoryConfig(S(bad)), { custom: [], labels: {}, hidden: [] });
  }
});

test('addCategory: trims, appends after built-ins sorted by label, unique ids', () => {
  let s = S();
  const r1 = addCategory(s, { name: '  Pets ', icon: CATEGORY_GLYPHS[1] });
  s = S(r1.config);
  const r2 = addCategory(s, { name: 'Coffee' });
  s = S(r2.config);
  const list = categoriesFor(s, 'spend');
  assert.deepEqual(list.slice(-2).map((c) => c.label), ['Coffee', 'Pets']);
  const pets = findCategory(s, 'spend', r1.id);
  assert.equal(pets.label, 'Pets');
  assert.equal(pets.icon, CATEGORY_GLYPHS[1]);
  assert.equal(pets.builtIn, false);
  assert.equal(findCategory(s, 'spend', r2.id).icon, CATEGORY_GLYPHS[0]); // default glyph
  assert.notEqual(r1.id, r2.id);
  assert.ok(!SPEND_CATEGORIES.some((c) => c.id === r1.id));
  // Same slug again after a rename still gets a fresh id.
  const renamed = S(renameCategory(s, 'spend', r1.id, 'Animals'));
  const r3 = addCategory(renamed, { name: 'Pets' });
  assert.notEqual(r3.id, r1.id);
});

test('addCategory validation: empty, too long, duplicate (case-insensitive, incl. built-in), bad glyph', () => {
  assert.throws(() => addCategory(S(), { name: '   ' }), /Enter a name/);
  assert.throws(() => addCategory(S(), { name: 'x'.repeat(CATEGORY_MAX + 1) }), /24 characters/);
  assert.doesNotThrow(() => addCategory(S(), { name: 'x'.repeat(CATEGORY_MAX) }));
  assert.throws(() => addCategory(S(), { name: 'groceries' }), /already/);
  const s = S(addCategory(S(), { name: 'Pets' }).config);
  assert.throws(() => addCategory(s, { name: 'PETS' }), /already/);
  assert.throws(() => addCategory(S(), { name: 'Ok', icon: '<b>' }), /symbol/);
});

test('rename built-in and custom; renaming back to default drops the override', () => {
  let s = S(renameCategory(S(), 'spend', 'takeout', 'Eating out'));
  assert.equal(categoryLabel(s, 'spend', 'takeout'), 'Eating out');
  assert.equal(categoryConfig(s).labels['spend:takeout'], 'Eating out');
  // Income "Other" is independent from spend "Other".
  s = S(renameCategory(s, 'income', 'other', 'Refunds'));
  assert.equal(categoryLabel(s, 'income', 'other'), 'Refunds');
  assert.equal(categoryLabel(s, 'spend', 'other'), 'Other');
  s = S(renameCategory(s, 'spend', 'takeout', 'Takeout'));
  assert.equal(categoryConfig(s).labels['spend:takeout'], undefined);
  assert.throws(() => renameCategory(s, 'spend', 'takeout', 'Groceries'), /already/);
  assert.doesNotThrow(() => renameCategory(s, 'spend', 'takeout', 'TAKEOUT')); // itself, case change
  assert.throws(() => renameCategory(s, 'spend', 'nope', 'X'), /not found/i);
});

test('hide/show: hidden vanish from the default list but keep their label', () => {
  const s = S(setCategoryHidden(S(), 'spend', 'gifts', true));
  assert.ok(!categoriesFor(s, 'spend').some((c) => c.id === 'gifts'));
  const all = categoriesFor(s, 'spend', { includeHidden: true });
  assert.equal(all.find((c) => c.id === 'gifts').hidden, true);
  assert.equal(categoryLabel(s, 'spend', 'gifts'), 'Gifts');
  const shown = S(setCategoryHidden(s, 'spend', 'gifts', false));
  assert.ok(categoriesFor(shown, 'spend').some((c) => c.id === 'gifts'));
  assert.throws(() => setCategoryHidden(S(), 'spend', 'other', true), /Other/);
});

test('label fallback: unknown id -> that kind\'s Other label', () => {
  assert.equal(categoryLabel({}, 'spend', 'gone'), 'Other');
  assert.equal(categoryLabel({}, 'income', undefined), 'Other');
  assert.equal(categoryLabel({}, 'income', 'salary'), 'Salary');
});

test('delete: built-in refused, in-use custom refused (entries or rules), unused custom removed', () => {
  const { config, id } = addCategory(S(), { name: 'Pets' });
  const s = S(config);
  assert.throws(() => deleteCategory(s, 'groceries', [], []), /BuiltIn/);
  const entries = [{ kind: 'spend', categoryId: id }];
  assert.equal(categoryInUse('spend', id, entries, []), true);
  assert.throws(() => deleteCategory(s, id, entries, []), /InUse/);
  assert.throws(() => deleteCategory(s, id, [], [{ kind: 'spend', categoryId: id }]), /InUse/);
  // A deleted entry no longer counts as a use.
  assert.equal(categoryInUse('spend', id, [{ kind: 'spend', categoryId: id, deletedAt: 'x' }], []), false);
  const after = S(deleteCategory(s, id, [], []));
  assert.equal(findCategory(after, 'spend', id), null);
});

test('pure: inputs are never mutated', () => {
  const settings = S({ custom: [], labels: {}, hidden: [] });
  const snap = JSON.stringify(settings);
  addCategory(settings, { name: 'Pets' });
  renameCategory(settings, 'spend', 'gifts', 'Presents');
  setCategoryHidden(settings, 'spend', 'gifts', true);
  assert.equal(JSON.stringify(settings), snap);
});

test('categoryResolver: one lookup per kind, unknown ids fold into that kind’s Other, same objects as findCategory', async () => {
  const { categoryResolver, findCategory } = await import('../js/categories.js');
  const settings = { categories: { custom: [{ id: 'custom-pets', label: 'Pets', icon: '★' }], labels: { 'spend:takeout': 'Eating out' }, hidden: ['spend:gifts'] } };
  const resolve = categoryResolver(settings);
  assert.deepEqual(resolve('spend', 'takeout'), findCategory(settings, 'spend', 'takeout'));
  assert.equal(resolve('spend', 'takeout').label, 'Eating out');
  assert.equal(resolve('spend', 'gifts').hidden, true);
  assert.equal(resolve('spend', 'custom-pets').label, 'Pets');
  assert.equal(resolve('spend', 'custom-deleted').id, 'other');
  assert.equal(resolve('spend', undefined).id, 'other');
  assert.equal(resolve('income', 'salary').label, 'Salary');
  assert.equal(resolve('income', 'groceries').id, 'other');
  assert.equal(resolve('income', 'groceries').kind, 'income');
  assert.equal(resolve('spend', 'other').kind, 'spend');
});
