import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { lerpNumberText, navDirection, lerpPath, motionOn } from '../js/motion.js';

const read = (f) => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');

test('motion: a figure counts from the old value to the new, keeping its shape', () => {
  assert.equal(lerpNumberText('£100.00', '£200.00', 0.5), '£150.00');
  assert.equal(lerpNumberText('£1,000.00', '£3,000.00', 0.5), '£2,000.00');
  assert.equal(lerpNumberText('₹1,00,000.00', '₹3,00,000.00', 0.5), '₹2,00,000.00');
  assert.equal(lerpNumberText('−£50.00', '£50.00', 0.25), '−£25.00');
  for (const t of [0, 1]) assert.equal(lerpNumberText('£10.00', '£20.50', t), t ? '£20.50' : '£10.00');
});

test('motion: text that is not one figure is left alone', () => {
  assert.equal(lerpNumberText('No accounts yet', '£5.00 safe to spend', 0.5), '£5.00 safe to spend');
  assert.equal(lerpNumberText('1 of 2', '2 of 2', 0.5), '2 of 2');
  assert.equal(lerpNumberText('£10.00', '₹1,000.00', 0.5), '₹1,000.00'); // another currency: no counting
});

test('motion: forward slides from the right, back from the left', () => {
  assert.equal(navDirection('launcher', 'home'), 1);
  assert.equal(navDirection('home', 'accounts'), 1);
  assert.equal(navDirection('accounts', 'home'), -1);
  assert.equal(navDirection('todos', 'launcher'), -1);
  assert.equal(navDirection('home', 'home'), 0);
  assert.equal(navDirection(null, 'home'), 0);
});

test('motion: an icon path turns into another of the same shape', () => {
  const dash = 'M7.5 12.5L12 12.5L16.5 12.5';
  const tick = 'M7.5 12.5L10.5 15.5L16.5 9';
  assert.equal(lerpPath(dash, tick, 0), dash);
  assert.equal(lerpPath(dash, tick, 1), tick);
  assert.equal(lerpPath(dash, tick, 0.5), 'M7.5 12.5L11.25 14L16.5 10.75');
});

test('motion: nothing moves without a browser that can, or when less motion is asked for', () => {
  assert.equal(motionOn(), false);
  assert.match(read('css/motion.css'), /prefers-reduced-motion: no-preference/);
  assert.match(read('index.html'), /href="css\/motion\.css"/);
});
