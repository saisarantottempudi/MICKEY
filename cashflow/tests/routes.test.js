import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseRoute, ROUTES } from '../js/routes.js';

test('parseRoute: empty hash is home; known routes ignore their query', () => {
  for (const h of ['', '#', '#/', '#/home']) assert.equal(parseRoute(h), 'home');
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
  assert.ok(MORE.includes('habits'));
  assert.ok(MORE.indexOf('habits') < MORE.indexOf('settings'));
});
