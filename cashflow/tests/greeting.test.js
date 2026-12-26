import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SLOTS, slotOf, createPhrasePicker } from '../js/greeting.js';

test('greeting: every hour lands in the right time of day', () => {
  const expected = { 0: 'late', 4: 'late', 5: 'morning', 11: 'morning', 12: 'afternoon', 16: 'afternoon', 17: 'evening', 20: 'evening', 21: 'night', 23: 'night' };
  for (const [hour, key] of Object.entries(expected)) assert.equal(slotOf(Number(hour)).key, key, `hour ${hour}`);
});

test('greeting: each time of day has six different lines, none ending in punctuation', () => {
  for (const { key, phrases } of SLOTS) {
    assert.equal(new Set(phrases).size, 6, key);
    for (const p of phrases) assert.doesNotMatch(p, /[.!?,]$/, p);
  }
});

test('greeting: the line stays put within a time of day and is drawn again in the next', () => {
  const draws = [0, 0.99, 0.5];
  const pick = createPhrasePicker(() => draws.shift());
  assert.equal(pick(2), SLOTS[0].phrases[0]);
  assert.equal(pick(3), SLOTS[0].phrases[0]);
  assert.equal(pick(9), SLOTS[1].phrases[5]);
  assert.equal(pick(2), SLOTS[0].phrases[0]);
  assert.equal(draws.length, 1);
});
