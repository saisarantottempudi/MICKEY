import 'fake-indexeddb/auto';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb, put, getAll, remove, clear, putMany } from '../js/db.js';
import { createStore } from '../js/store.js';
import { demoData } from '../js/seed-demo.js';
import { buildForecast } from '../js/forecast.js';
import { netWorth } from '../js/ledger.js';
import { FALLBACK_RATES } from '../js/fx.js';

let n = 0;
const fresh = async () => {
  const db = await openDb(`t-${++n}-${Math.random()}`);
  return { db, s: await createStore(db) };
};
const acct = (o = {}) => ({ name: 'A', type: 'current', currency: 'GBP', openingBalance: 0, ...o });
const spend = (accountId, o = {}) => ({ kind: 'spend', date: '2027-01-05', accountId, amount: 500, currency: 'GBP', ...o });
const TODAY = '2027-01-10';

test('db: put/getAll/remove/clear/putMany round-trip', async () => {
  const db = await openDb(`db-${Math.random()}`);
  await put(db, 'goals', { id: 'g1', name: 'x' });
  await putMany(db, 'goals', [{ id: 'g2' }, { id: 'g3' }]);
  assert.equal((await getAll(db, 'goals')).length, 3);
  await remove(db, 'goals', 'g1');
  assert.deepEqual((await getAll(db, 'goals')).map((r) => r.id), ['g2', 'g3']);
  await clear(db, 'goals');
  assert.deepEqual(await getAll(db, 'goals'), []);
});

test('addEntry persists, notifies once, sets updatedAt', async () => {
  const { db, s } = await fresh();
  const a = await s.addAccount(acct());
  let calls = 0;
  const off = s.subscribe(() => calls++);
  const e = await s.addEntry(spend(a.id));
  assert.equal(calls, 1);
  assert.match(e.updatedAt, /^\d{4}-\d\d-\d\dT/);
  assert.equal(s.state.entries.length, 1);
  assert.equal((await getAll(db, 'entries')).length, 1);
  off();
  await s.addEntry(spend(a.id));
  assert.equal(calls, 1);
  const reloaded = await createStore(db);
  assert.equal(reloaded.state.entries.length, 2);
});

test('update merges and bumps updatedAt; unknown id is NotFound', async () => {
  const { s } = await fresh();
  const a = await s.addAccount(acct());
  const e = await s.addEntry(spend(a.id));
  await new Promise((r) => setTimeout(r, 5));
  const u = await s.updateEntry(e.id, { amount: 900 });
  assert.equal(u.amount, 900);
  assert.equal(u.currency, 'GBP');
  assert.ok(u.updatedAt > e.updatedAt);
  await assert.rejects(s.updateEntry('nope', {}), /NotFound/);
  await assert.rejects(s.updateAccount('nope', {}), /NotFound/);
});

test('integrity: unknown account, invalid transfer', async () => {
  const { s } = await fresh();
  const a = await s.addAccount(acct());
  await assert.rejects(s.addEntry(spend('ghost')), /UnknownAccount/);
  const t = { kind: 'transfer', date: '2027-01-05', accountId: a.id, amount: 100, currency: 'GBP' };
  await assert.rejects(s.addEntry({ ...t, toAccountId: a.id }), /InvalidTransfer/);
  await assert.rejects(s.addEntry(t), /InvalidTransfer/);
  await assert.rejects(s.addEntry({ ...t, toAccountId: 'ghost' }), /UnknownAccount/);
  assert.equal(s.state.entries.length, 0);
});

test('deleteAccount blocked by live entries and rules; allowed afterwards', async () => {
  const { s } = await fresh();
  const a = await s.addAccount(acct());
  const b = await s.addAccount(acct({ name: 'B' }));
  const e = await s.addEntry(spend(a.id));
  await assert.rejects(s.deleteAccount(a.id), /AccountHasEntries/);
  await s.deleteEntry(e.id);
  const r = await s.addRule({ kind: 'spend', accountId: b.id, amount: 100, currency: 'GBP', frequency: 'monthly', startDate: '2027-01-01' });
  await assert.rejects(s.deleteAccount(b.id), /AccountHasRules/);
  await s.deleteRule(r.id);
  await s.deleteAccount(a.id);
  await s.deleteAccount(b.id);
  assert.equal(s.state.accounts.length, 0);
});

test('transfer is one record: delete tombstones once; edit keeps it consistent', async () => {
  const { db, s } = await fresh();
  const a = await s.addAccount(acct());
  const b = await s.addAccount(acct({ name: 'B' }));
  const c = await s.addAccount(acct({ name: 'C' }));
  const t = await s.addEntry({ kind: 'transfer', date: '2027-01-05', accountId: a.id, toAccountId: b.id, amount: 100, currency: 'GBP' });
  await s.updateEntry(t.id, { toAccountId: c.id });
  assert.equal(s.state.entries.length, 1);
  assert.equal(s.state.entries[0].toAccountId, c.id);
  await assert.rejects(s.updateEntry(t.id, { toAccountId: 'ghost' }), /UnknownAccount/);
  await s.deleteEntry(t.id);
  assert.equal(s.state.entries.length, 0);
  const stored = await getAll(db, 'entries');
  assert.equal(stored.length, 1);
  assert.ok(stored[0].deletedAt);
  await assert.rejects(s.deleteEntry(t.id), /NotFound/);
});

test('settings: defaults, persistence, rates device-local', async () => {
  const { db, s } = await fresh();
  assert.deepEqual(s.state.settings, { displayCurrency: 'GBP', buffer: 0, theme: 'system', rates: FALLBACK_RATES });
  await s.setSetting('displayCurrency', 'INR');
  await s.setSetting('rates', { GBP_INR: 110, asOf: '2027-01-01', source: 'manual', stale: false });
  assert.equal(s.state.settings.displayCurrency, 'INR');
  assert.equal(s.state.settings.rates.GBP_INR, 110);
  assert.deepEqual((await s.outbox()).map((o) => o.id), ['settings:displayCurrency']);
  const re = await createStore(db);
  assert.equal(re.state.settings.displayCurrency, 'INR');
  assert.equal(re.state.settings.rates.GBP_INR, 110);
  assert.ok(!('rates' in JSON.parse(s.exportJson()).settings.reduce((o, r) => ({ ...o, [r.id]: 1 }), {})));
});

test('outbox: deduped per record, latest wins; ack removes', async () => {
  const { s } = await fresh();
  const a = await s.addAccount(acct());
  await s.updateAccount(a.id, { name: 'A2' });
  await s.updateAccount(a.id, { name: 'A3' });
  let ob = await s.outbox();
  assert.equal(ob.length, 1);
  assert.equal(typeof ob[0].seq, 'number');
  assert.deepEqual(ob[0], { id: `accounts:${a.id}`, store: 'accounts', recordId: a.id, updatedAt: s.state.accounts[0].updatedAt, seq: ob[0].seq });
  await s.ackOutbox(ob.map(({ id, seq }) => ({ id, seq })));
  assert.deepEqual(await s.outbox(), []);
});

test('applyRemote: newer applies, older ignored, tombstone removes; never queued', async () => {
  const { s } = await fresh();
  const rec = { id: 'r1', name: 'Remote', type: 'current', currency: 'GBP', openingBalance: 0, updatedAt: '2027-01-02T00:00:00.000Z' };
  assert.equal(await s.applyRemote('accounts', rec), true);
  assert.equal(s.state.accounts.length, 1);
  assert.equal(await s.applyRemote('accounts', { ...rec, name: 'Old', updatedAt: '2027-01-01T00:00:00.000Z' }), false);
  assert.equal(s.state.accounts[0].name, 'Remote');
  assert.equal(await s.applyRemote('accounts', { ...rec, name: 'New', updatedAt: '2027-01-03T00:00:00.000Z' }), true);
  assert.equal(s.state.accounts[0].name, 'New');
  let calls = 0;
  s.subscribe(() => calls++);
  assert.equal(await s.applyRemote('accounts', { ...rec, deletedAt: '2027-01-04T00:00:00.000Z', updatedAt: '2027-01-04T00:00:00.000Z' }), true);
  assert.equal(s.state.accounts.length, 0);
  assert.equal(calls, 1);
  assert.deepEqual(await s.outbox(), []);
});

test('exportJson -> importJson into fresh store gives deep-equal state', async () => {
  const { s } = await fresh();
  const a = await s.addAccount(acct());
  const b = await s.addAccount(acct({ name: 'B', currency: 'INR' }));
  await s.addEntry(spend(a.id));
  await s.addEntry({ kind: 'transfer', date: '2027-01-06', accountId: a.id, toAccountId: b.id, amount: 100, currency: 'GBP', toAmount: 10500, rate: 105 });
  await s.addRule({ kind: 'income', accountId: a.id, amount: 1000, currency: 'GBP', frequency: 'monthly', startDate: '2027-01-01' });
  await s.saveGoal({ name: 'G', targetAmount: 1000, currency: 'GBP', targetDate: '2028-01-01', accountIds: [a.id] });
  await s.setSetting('buffer', 5000);
  const dead = await s.addEntry(spend(a.id));
  await s.deleteEntry(dead.id);
  const json = s.exportJson();
  assert.equal(JSON.parse(json).version, 1);
  const { s: s2 } = await fresh();
  await s2.addAccount(acct({ name: 'pre-existing' }));
  let calls = 0;
  s2.subscribe(() => calls++);
  await s2.importJson(json);
  assert.equal(calls, 1);
  const { rates: _a, ...x } = s.state.settings;
  const { rates: _b, ...y } = s2.state.settings;
  assert.deepEqual({ ...s2.state, settings: y }, { ...s.state, settings: x });
  assert.equal(s2.state.accounts.length, 2);
});

test('importJson rejects bad input as InvalidBackup and leaves data intact', async () => {
  const { s } = await fresh();
  await s.addAccount(acct());
  for (const bad of ['not json', '{"version":2}', '{"version":1}', JSON.stringify({ version: 1, accounts: [{}], entries: [], rules: [], goals: [], settings: [] }), 'null']) {
    await assert.rejects(s.importJson(bad), /InvalidBackup/);
  }
  assert.equal(s.state.accounts.length, 1);
});

test('loadDemo adds only demo records (once); clearDemo keeps real ones', async () => {
  const { db, s } = await fresh();
  const real = await s.addAccount(acct({ name: 'Real' }));
  await s.addEntry(spend(real.id));
  const realOutbox = (await s.outbox()).length;
  let calls = 0;
  s.subscribe(() => calls++);
  await s.loadDemo(TODAY);
  assert.equal(calls, 1);
  const demoAccts = s.state.accounts.filter((a) => a.isDemo);
  assert.equal(demoAccts.length, 8); // + Demo Flat Share (Task 15)
  assert.ok(s.state.entries.filter((e) => e.isDemo).length > 40);
  assert.equal(s.state.accounts.length, 9);
  assert.deepEqual(await s.outbox().then((o) => o.length), realOutbox);
  const before = s.state.entries.length;
  await s.loadDemo(TODAY);
  assert.equal(s.state.entries.length, before);
  assert.equal(calls, 1);
  await s.clearDemo();
  assert.equal(calls, 2);
  assert.deepEqual(s.state.accounts.map((a) => a.id), [real.id]);
  assert.equal(s.state.entries.length, 1);
  assert.equal(s.state.rules.length + s.state.goals.length, 0);
  assert.equal((await getAll(db, 'accounts')).length, 1);
});

test('demoData: shape, isDemo, valid dates, no future entries, rule links', () => {
  const d = demoData(TODAY);
  const iso = /^\d{4}-\d\d-\d\d$/;
  for (const k of ['accounts', 'entries', 'rules', 'goals']) {
    assert.ok(d[k].length > 0);
    for (const r of d[k]) { assert.equal(r.isDemo, true); assert.equal(typeof r.id, 'string'); }
  }
  assert.equal(new Set(Object.values(d).flat().map((r) => r.id)).size, Object.values(d).flat().length);
  const names = d.accounts.map((a) => a.name);
  for (const nm of ['Demo UK Current', 'Demo India Savings', 'Demo Card', 'Demo Pay-later', 'Demo FD', 'Demo Pot']) assert.ok(names.includes(nm), nm);
  assert.deepEqual(new Set(d.accounts.map((a) => a.type)), new Set(['current', 'savings', 'pot', 'deposit', 'credit_card', 'pay_later', 'cash', 'shared']));
  assert.deepEqual(new Set(d.entries.map((e) => e.currency)), new Set(['GBP', 'INR']));
  for (const e of d.entries) { assert.match(e.date, iso); assert.ok(e.date <= TODAY); }
  assert.ok(new Set(d.entries.filter((e) => e.kind === 'spend').map((e) => e.categoryId)).size >= 8);
  assert.ok(d.entries.some((e) => e.kind === 'transfer' && e.rate && e.toAmount));
  assert.ok(d.entries.some((e) => e.recurringId === 'demo-rule-rent'));
  assert.ok(d.entries.some((e) => e.kind === 'income' && e.recurringId === 'demo-rule-salary'));
  const ids = new Set(d.accounts.map((a) => a.id));
  for (const e of d.entries) { assert.ok(ids.has(e.accountId)); if (e.toAccountId) assert.ok(ids.has(e.toAccountId)); }
  const card = d.accounts.find((a) => a.type === 'credit_card');
  assert.ok(card.creditLimit && card.statementDay && card.dueDay);
  assert.equal(d.accounts.find((a) => a.type === 'pay_later').instalments.filter((i) => !i.paid).length, 3);
  assert.equal(d.goals[0].name, 'Move fund');
});

test('demo-loaded store yields a valid forecast and finite net worth', async () => {
  const { s } = await fresh();
  await s.loadDemo(TODAY);
  const { accounts, entries, rules, settings } = s.state;
  const f = buildForecast({ accounts, entries, rules, rates: settings.rates, currency: 'GBP', today: TODAY });
  assert.equal(f.points.length, 91);
  assert.ok(f.points.every((p) => Number.isFinite(p.balance)));
  assert.ok(Number.isFinite(netWorth(accounts, entries, settings.rates, 'GBP')));
});

test('ackOutbox keeps an item rewritten after it was read (seq); seq survives reload', async () => {
  const { db, s } = await fresh();
  const a = await s.addAccount(acct());
  const old = await s.outbox();
  await s.updateAccount(a.id, { name: 'newer' });
  await s.ackOutbox(old.map(({ id, seq }) => ({ id, seq })));
  const left = await s.outbox();
  assert.equal(left.length, 1);
  assert.ok(left[0].seq > old[0].seq);
  const re = await createStore(db);
  await re.updateAccount(a.id, { name: 'after reload' });
  assert.ok((await re.outbox())[0].seq > left[0].seq);
});

test('clearDemo throws DemoInUse when real records reference demo accounts; nothing deleted', async () => {
  const { s } = await fresh();
  await s.loadDemo(TODAY);
  const demoAcc = s.state.accounts[0];
  const e = await s.addEntry(spend(demoAcc.id));
  const before = s.state.accounts.length;
  await assert.rejects(s.clearDemo(), /DemoInUse/);
  assert.equal(s.state.accounts.length, before);
  assert.ok(s.state.entries.some((x) => x.isDemo));
  await s.deleteEntry(e.id);
  const g = await s.saveGoal({ name: 'real', targetAmount: 1, currency: 'GBP', targetDate: '2028-01-01', accountIds: [demoAcc.id] });
  await assert.rejects(s.clearDemo(), /DemoInUse/);
  await s.deleteGoal(g.id);
  const r = await s.addAccount(acct({ parentId: demoAcc.id }));
  await assert.rejects(s.clearDemo(), /DemoInUse/);
  await s.updateAccount(r.id, { parentId: undefined });
  await s.clearDemo();
  assert.deepEqual(s.state.accounts.map((x) => x.id), [r.id]);
});

test('a throwing subscriber neither rejects the write nor starves later subscribers', async () => {
  const { s } = await fresh();
  const orig = console.error;
  const logged = [];
  console.error = (...a) => logged.push(a);
  try {
    let second = 0;
    s.subscribe(() => { throw new Error('boom'); });
    s.subscribe(() => second++);
    await s.addAccount(acct());
    assert.equal(second, 1);
    assert.equal(s.state.accounts.length, 1);
    assert.equal(logged[0][0], 'subscriber failed');
  } finally {
    console.error = orig;
  }
});

test('failed write leaves both data and outbox unchanged (single transaction)', async () => {
  const { db, s } = await fresh();
  const a = await s.addAccount(acct());
  const obBefore = await s.outbox();
  await assert.rejects(s.updateAccount(a.id, { name: 'x', bad: () => {} }));
  assert.equal(s.state.accounts[0].name, 'A');
  assert.equal((await getAll(db, 'accounts'))[0].name, 'A');
  assert.deepEqual(await s.outbox(), obBefore);
  // data put succeeds first, outbox put is the failing one: still atomic
  await assert.rejects(s.setSetting('theme', () => {}));
  assert.deepEqual(await getAll(db, 'settings'), []);
  assert.deepEqual(await s.outbox(), obBefore);
});

test('failing importJson leaves prior data and outbox intact', async () => {
  const { db, s } = await fresh();
  const a = await s.addAccount(acct());
  const obBefore = await s.outbox();
  const bad = JSON.stringify({ version: 1, accounts: [{ id: 'z', name: 'Z' }], entries: [], rules: [], goals: [], settings: [] });
  // force the transaction itself to fail after clear: make a record uncloneable via a poisoned parse
  const origParse = JSON.parse;
  JSON.parse = (t) => { const o = origParse(t); o.accounts[0].f = () => {}; return o; };
  try { await assert.rejects(s.importJson(bad)); } finally { JSON.parse = origParse; }
  assert.deepEqual(s.state.accounts.map((x) => x.id), [a.id]);
  assert.equal((await getAll(db, 'accounts')).length, 1);
  assert.deepEqual(await s.outbox(), obBefore);
});

test('restoreEntry undoes a delete: tombstone removed, updatedAt bumped, queued, persisted', async () => {
  const { db, s } = await fresh();
  const a = await s.addAccount(acct());
  const e = await s.addEntry(spend(a.id));
  await s.deleteEntry(e.id);
  assert.equal(s.state.entries.length, 0);
  await new Promise((r) => setTimeout(r, 5));
  const back = await s.restoreEntry(e.id);
  assert.equal('deletedAt' in back, false);
  assert.ok(back.updatedAt > e.updatedAt);
  assert.deepEqual(s.state.entries.map((x) => x.id), [e.id]);
  const ob = (await s.outbox()).find((o) => o.id === `entries:${e.id}`);
  assert.equal(ob.updatedAt, back.updatedAt);
  const reloaded = await createStore(db);
  assert.equal(reloaded.state.entries.length, 1);
  await assert.rejects(s.restoreEntry(e.id), /NotFound/); // already live
  await assert.rejects(s.restoreEntry('nope'), /NotFound/);
});

test('restoreEntry refuses when its account is gone; restoreAccount undoes an account delete', async () => {
  const { s } = await fresh();
  const a = await s.addAccount(acct());
  const b = await s.addAccount(acct({ name: 'B' }));
  const e = await s.addEntry(spend(a.id));
  await s.deleteEntry(e.id);
  await s.deleteAccount(a.id);
  await assert.rejects(s.restoreEntry(e.id), /UnknownAccount/);
  assert.equal(s.state.entries.length, 0);
  const back = await s.restoreAccount(a.id);
  assert.equal('deletedAt' in back, false);
  assert.deepEqual(s.state.accounts.map((x) => x.id).sort(), [a.id, b.id].sort());
  await s.restoreEntry(e.id);
  assert.equal(s.state.entries.length, 1);
  await assert.rejects(s.restoreAccount(b.id), /NotFound/);
});

test('restoreRule undoes deleteRule (queued, persisted); refuses when its account is gone', async () => {
  const { db, s } = await fresh();
  const a = await s.addAccount(acct());
  const r = await s.addRule({ kind: 'spend', accountId: a.id, amount: 999, currency: 'GBP', frequency: 'monthly', dayOfMonth: 5, startDate: '2027-01-05' });
  await s.deleteRule(r.id);
  assert.equal(s.state.rules.length, 0);
  await new Promise((res) => setTimeout(res, 5));
  const back = await s.restoreRule(r.id);
  assert.equal('deletedAt' in back, false);
  assert.ok(back.updatedAt > r.updatedAt);
  assert.deepEqual(s.state.rules.map((x) => x.id), [r.id]);
  assert.equal((await s.outbox()).find((o) => o.id === `rules:${r.id}`).updatedAt, back.updatedAt);
  assert.equal((await createStore(db)).state.rules.length, 1);
  await assert.rejects(s.restoreRule(r.id), /NotFound/);
  await s.deleteRule(r.id);
  // Delete the rule first (an account with a live rule can't be deleted), then its account.
  const b = await s.addAccount(acct({ name: 'B' }));
  const r2 = await s.addRule({ kind: 'spend', accountId: b.id, amount: 1, currency: 'GBP', frequency: 'weekly', startDate: '2027-01-05' });
  await s.deleteRule(r2.id);
  await s.deleteAccount(b.id);
  await assert.rejects(s.restoreRule(r2.id), /UnknownAccount/);
});

test('restoreGoal undoes deleteGoal', async () => {
  const { s } = await fresh();
  const g = await s.saveGoal({ name: 'G', targetAmount: 100, currency: 'GBP', accountIds: [] });
  await s.deleteGoal(g.id);
  assert.equal(s.state.goals.length, 0);
  await s.restoreGoal(g.id);
  assert.equal(s.state.goals.length, 1);
});

test('setSettings writes several keys in one commit, one notification, queued (rates excluded)', async () => {
  const { db, s } = await fresh();
  let calls = 0;
  s.subscribe(() => calls++);
  await s.setSettings({ buffer: 5000, bufferCurrency: 'INR', rates: { GBP_INR: 110, asOf: TODAY, source: 'manual', stale: false } });
  assert.equal(calls, 1);
  assert.equal(s.state.settings.buffer, 5000);
  assert.equal(s.state.settings.bufferCurrency, 'INR');
  const ids = (await s.outbox()).map((o) => o.id).sort();
  assert.deepEqual(ids, ['settings:buffer', 'settings:bufferCurrency']);
  assert.equal((await createStore(db)).state.settings.bufferCurrency, 'INR');
});

test('eraseAll empties every store and the outbox, back to default settings', async () => {
  const { db, s } = await fresh();
  await s.loadDemo(TODAY);
  const a = await s.addAccount(acct());
  await s.addEntry(spend(a.id));
  await s.setSetting('theme', 'dark');
  let calls = 0;
  s.subscribe(() => calls++);
  await s.eraseAll();
  assert.equal(calls, 1);
  for (const k of ['accounts', 'entries', 'rules', 'goals']) assert.deepEqual(s.state[k], []);
  assert.equal(s.state.settings.theme, 'system');
  assert.deepEqual(await s.outbox(), []);
  for (const k of ['accounts', 'entries', 'rules', 'goals', 'settings']) assert.deepEqual(await getAll(db, k), [], k);
  const again = await createStore(db);
  assert.equal(again.state.accounts.length, 0);
});

test('deleteAccount refuses while live pots, goals or matures-to deposits point at it (final review)', async () => {
  const { s } = await fresh();
  const cur = await s.addAccount(acct({ name: 'Demo Current' }));
  const pot = await s.addAccount(acct({ name: 'Demo Pot', type: 'pot', parentId: cur.id }));
  await assert.rejects(s.deleteAccount(cur.id), /AccountHasPots/);
  await s.deleteAccount(pot.id);
  const sav = await s.addAccount(acct({ name: 'Demo Savings', type: 'savings' }));
  const g = await s.saveGoal({ name: 'Demo goal', targetAmount: 1000, currency: 'GBP', accountIds: [sav.id] });
  await assert.rejects(s.deleteAccount(sav.id), /AccountHasGoals/);
  await s.deleteGoal(g.id);
  const dep = await s.addAccount(acct({ name: 'Demo FD', type: 'deposit', maturityDate: '2027-06-01', maturesToAccountId: sav.id }));
  await assert.rejects(s.deleteAccount(sav.id), /AccountHasDeposits/);
  await s.deleteAccount(dep.id);
  await s.deleteAccount(sav.id);
  await s.deleteAccount(cur.id);
  assert.equal(s.state.accounts.length, 0);
});
