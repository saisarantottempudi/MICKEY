import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSheetStack } from '../js/ui/sheet-stack.js';

const key = (k, o = {}) => ({ key: k, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; }, ...o });

test('Escape closes only the topmost sheet, wherever focus is', () => {
  const stack = createSheetStack();
  const closed = [];
  const a = () => closed.push('a');
  const b = () => closed.push('b');
  stack.push(a); stack.push(b);
  assert.equal(stack.size(), 2);
  const e = key('Escape');
  assert.equal(stack.onKeydown(e), true);
  assert.deepEqual(closed, ['b']);
  assert.equal(e.defaultPrevented, true);
  stack.remove(b); // the sheet removes itself as it closes
  stack.onKeydown(key('Escape'));
  assert.deepEqual(closed, ['b', 'a']);
});

test('other keys, handled events and an empty stack do nothing; remove is idempotent', () => {
  const stack = createSheetStack();
  assert.equal(stack.onKeydown(key('Escape')), false);
  let n = 0;
  const c = () => n++;
  stack.push(c);
  assert.equal(stack.onKeydown(key('Enter')), false);
  assert.equal(stack.onKeydown(key('Escape', { defaultPrevented: true })), false);
  assert.equal(n, 0);
  stack.remove(c); stack.remove(c);
  assert.equal(stack.size(), 0);
});

test('Escape during IME composition (e.g. confirming a candidate) does not close the sheet', () => {
  const stack = createSheetStack();
  let n = 0;
  stack.push(() => n++);
  assert.equal(stack.onKeydown(key('Escape', { isComposing: true })), false);
  assert.equal(stack.onKeydown(key('Escape', { keyCode: 229 })), false);
  assert.equal(n, 0);
  assert.equal(stack.onKeydown(key('Escape')), true);
});
