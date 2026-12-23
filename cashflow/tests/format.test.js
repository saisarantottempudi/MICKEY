import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseAmount, formatMoney, addDays, addMonths, today } from '../js/format.js';

test('parseAmount converts to minor units', () => {
  assert.equal(parseAmount('1,234.50'), 123450);
  assert.equal(parseAmount('7'), 700);
  assert.equal(parseAmount('0.5'), 50);
});

test('parseAmount accepts western and Indian thousands separators and a leading symbol', () => {
  assert.equal(parseAmount('1,234'), 123400);
  assert.equal(parseAmount('1,23,456.78'), 12345678);
  assert.equal(parseAmount('1,234,567.8'), 123456780);
  assert.equal(parseAmount('£12.50'), 1250);
  assert.equal(parseAmount(' £ 12.50 '), 1250);
  assert.equal(parseAmount('₹1,00,000.00'), 10000000);
  assert.equal(parseAmount('12,34,567'), 1234567 * 100);
});

test('parseAmount rejects commas that are not thousands separators', () => {
  for (const bad of ['12,50', '12,5', '1,2,3', '12,34,5', ',123', '123,', '1,,234', '1234,567', '1,234.5,6', '££5', '5£']) {
    assert.throws(() => parseAmount(bad), { message: 'invalid amount' }, bad);
  }
});

test('parseAmount rejects invalid input', () => {
  for (const bad of ['0', '-5', '12.345', 'abc', '']) {
    assert.throws(() => parseAmount(bad), { message: 'invalid amount' }, bad);
  }
});

test('formatMoney uses locale grouping per currency', () => {
  assert.equal(formatMoney(123450, 'INR'), '₹1,234.50');
  assert.equal(formatMoney(12345678, 'INR'), '₹1,23,456.78');
  assert.equal(formatMoney(-2500, 'GBP'), '-£25.00');
});

test('date helpers', () => {
  assert.equal(addMonths('2027-01-31', 1), '2027-02-28');
  assert.equal(addMonths('2027-12-15', 1), '2028-01-15');
  assert.equal(addMonths('2027-03-31', -1), '2027-02-28');
  assert.equal(addDays('2027-02-28', 1), '2027-03-01');
  assert.equal(addDays('2027-01-01', -1), '2026-12-31');
  assert.match(today(), /^\d{4}-\d{2}-\d{2}$/);
});
