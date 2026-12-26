// Moving a task: the pure state machine (js/ui/dnd.js) and its geometry. The same machine drives mouse,
// touch and keyboard; tests/board-ui.test.js drives the keyboard path through the real screen.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { nextDndState, movedText, dropIndex, nearestColumn, edgeSpeed } from '../js/ui/dnd.js';

const columns = () => [
  { id: 'todo', name: 'To do', ids: ['a', 'b', 'c'] },
  { id: 'doing', name: 'Doing', ids: ['d'] },
  { id: 'done', name: 'Done', ids: [] },
];
const pickup = (taskId, over = {}) => ({ type: 'pickup', taskId, title: `Task ${taskId}`, columns: columns(), ...over });
const run = (...events) => events.reduce((s, e) => nextDndState(s, typeof e === 'string' ? { type: e } : e), { phase: 'idle' });

test('pick up says where the task is and which keys to use', () => {
  const s = run(pickup('b'));
  assert.equal(s.phase, 'dragging');
  assert.deepEqual(s.at, { columnId: 'todo', index: 1 });
  assert.equal(s.say, 'Picked up “Task b”. To do, position 2 of 3. Arrow keys move it, Space drops it, Escape cancels.');
});

test('arrows move within a column and say the new position', () => {
  const s = run(pickup('b'), 'down');
  assert.deepEqual(s.at, { columnId: 'todo', index: 2 });
  assert.equal(s.say, 'To do, position 3 of 3.');
  assert.equal(run(pickup('b'), 'up').say, 'To do, position 1 of 3.');
});

test('arrows across columns keep the height where possible', () => {
  assert.deepEqual(run(pickup('c'), 'right').at, { columnId: 'doing', index: 1 });
  assert.equal(run(pickup('c'), 'right').say, 'Doing, position 2 of 2.');
  assert.deepEqual(run(pickup('c'), 'right', 'right').at, { columnId: 'done', index: 0 });
  assert.equal(run(pickup('c'), 'right', 'right').say, 'Done, position 1 of 1.');
  assert.deepEqual(run(pickup('c'), 'right', 'left').at, { columnId: 'todo', index: 1 });
});

test('the ends hold, and say so', () => {
  for (const [events, say] of [
    [[pickup('a'), 'up'], 'Already at the top of To do.'],
    [[pickup('c'), 'down'], 'Already at the bottom of To do.'],
    [[pickup('a'), 'left'], 'To do is the first column.'],
    [[pickup('a'), 'right', 'right', 'right'], 'Done is the last column.'],
  ]) {
    const s = run(...events);
    assert.equal(s.say, say);
    assert.equal(s.phase, 'dragging');
  }
});

test('drop names the task above as beforeId and the one below as afterId, never the task itself', () => {
  assert.deepEqual(run(pickup('a'), 'down', 'drop').move, { taskId: 'a', columnId: 'todo', beforeId: 'b', afterId: 'c' });
  assert.deepEqual(run(pickup('c'), 'up', 'up', 'drop').move, { taskId: 'c', columnId: 'todo', beforeId: null, afterId: 'a' });
  assert.deepEqual(run(pickup('c'), 'right', 'drop').move, { taskId: 'c', columnId: 'doing', beforeId: 'd', afterId: null });
  assert.deepEqual(run(pickup('a'), 'right', 'right', 'drop').move, { taskId: 'a', columnId: 'done', beforeId: null, afterId: null });
  assert.equal(run(pickup('a'), 'right', 'drop').phase, 'idle');
});

test('dropping where it was moves nothing and says so', () => {
  const s = run(pickup('b'), 'down', 'up', 'drop');
  assert.equal(s.move, undefined);
  assert.equal(s.phase, 'idle');
  assert.equal(s.say, '“Task b” stays in To do, position 2 of 3.');
});

test('Escape restores: nothing moves, and the original place is announced', () => {
  const s = run(pickup('b'), 'right', 'cancel');
  assert.equal(s.phase, 'idle');
  assert.equal(s.move, undefined);
  assert.equal(s.say, 'Move cancelled. “Task b” is still in To do, position 2 of 3.');
});

test('a pointer sets the place directly, clamped, without chatter', () => {
  const s = run(pickup('a', { pointer: true }), { type: 'over', columnId: 'todo', index: 99 });
  assert.deepEqual(s.at, { columnId: 'todo', index: 2 });
  assert.equal(s.say, undefined);
  assert.deepEqual(run(pickup('a'), { type: 'over', columnId: 'gone', index: 0 }).at, { columnId: 'todo', index: 0 });
});

test('say and move belong to one step only; events while idle do nothing', () => {
  const s = run(pickup('a'), 'down', { type: 'over', columnId: 'todo', index: 1 });
  assert.equal(s.say, undefined);
  for (const e of ['up', 'drop', 'cancel']) assert.deepEqual(run(e), { phase: 'idle' });
  assert.deepEqual(run(pickup('zzz')), { phase: 'idle' });
  const input = Object.freeze(pickup('a'));
  run(input, 'down');
  assert.deepEqual(input.columns, columns());
});

test('the final position reads as in the spec; long titles are shortened', () => {
  assert.equal(movedText('X', 'Doing', 2, 4), 'Moved “X” to Doing, position 2 of 4');
  assert.ok(movedText('y'.repeat(200), 'Doing', 1, 1).length < 100);
});

test('geometry: index from card middles, nearest column, scroll speed near an edge', () => {
  assert.deepEqual([0, 50, 51, 200].map((y) => dropIndex([50, 150], y)), [0, 0, 1, 2]);
  const rects = [{ left: 0, right: 100 }, { left: 120, right: 220 }];
  assert.deepEqual([-50, 105, 115, 500].map((x) => nearestColumn(rects, x)), [0, 0, 1, 1]);
  assert.equal(edgeSpeed(500, 0, 1000), 0);
  assert.ok(edgeSpeed(5, 0, 1000) < 0);
  assert.ok(edgeSpeed(995, 0, 1000) > 0);
  assert.ok(edgeSpeed(-400, 0, 1000) >= -20, 'bounded');
});
