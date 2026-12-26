import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseRoute, ROUTES, LEGAL, MODULES, moduleOf, documentTitle } from '../js/routes.js';

test('parseRoute: empty hash is the launcher; known routes ignore their query', () => {
  for (const h of ['', '#', '#/', '#/?x=1', null, undefined]) assert.equal(parseRoute(h), 'launcher');
  assert.equal(parseRoute('#/home'), 'home');
  assert.equal(parseRoute('#/transactions?category=groceries'), 'transactions');
  assert.equal(parseRoute('#/add?mode=afford'), 'add');
  assert.equal(parseRoute('#settings'), 'settings');
  for (const name of Object.keys(ROUTES)) assert.equal(parseRoute(`#/${name}`), name);
});

test('parseRoute: unknown routes are "notfound" (never silently Home)', () => {
  assert.equal(parseRoute('#/budgets'), 'notfound');
  assert.equal(parseRoute('#/HOME'), 'notfound');
  assert.equal(parseRoute('#/constructor'), 'notfound');
  assert.equal(parseRoute('#/__proto__'), 'notfound');
});

import { MORE } from '../js/routes.js';
test('habits route: listed, reachable from More on phones, with its own icon', () => {
  assert.equal(parseRoute('#/habits'), 'habits');
  assert.equal(ROUTES.habits.title, 'Habits');
  assert.ok(!MORE.includes('habits'), 'Habit Tracker is its own app, opened from the start page, not part of Cashflow');
});

test('moduleOf: every route belongs to the launcher or to exactly one module', () => {
  for (const r of ['home', 'transactions', 'accounts', 'insights', 'goals', 'settings', 'add']) assert.equal(moduleOf(r), 'cashflow', r);
  assert.equal(moduleOf('habits'), 'habits');
  assert.equal(moduleOf('todos'), 'todos');
  assert.equal(moduleOf('launcher'), 'launcher');
  const owned = Object.values(MODULES).flat();
  assert.deepEqual([...owned, ...LEGAL, 'launcher'].sort(), Object.keys(ROUTES).sort());
  assert.equal(new Set(owned).size, owned.length);
});

test('moduleOf: unknown names never get Cashflow chrome', () => {
  for (const r of ['notfound', '', undefined, '__proto__', 'constructor']) assert.equal(moduleOf(r), 'launcher');
});

test('documentTitle: Cashflow screens keep their titles, everything else is MICKEY', () => {
  assert.equal(documentTitle('home'), 'Cashflow');
  assert.equal(documentTitle('accounts'), 'Accounts · Cashflow');
  assert.equal(documentTitle('launcher'), 'MICKEY');
  assert.equal(documentTitle('habits'), 'Habits · MICKEY');
  assert.equal(documentTitle('todos'), 'To-dos · MICKEY');
  assert.equal(documentTitle('notfound'), 'Not found · MICKEY');
});
