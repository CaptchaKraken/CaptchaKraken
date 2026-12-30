// A click board with no Verify says nothing until enough is marked, and what a short answer marked stays marked. Pressing
// such a mark again takes it off. Tier 3, 2026-12-30, Yidun's photo swap: answers in a row named one tile, a pixel apart,
// so none was the same answer again, and each press undid the one before it.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { CaptchaKrakenSolver } from './solver';

type Point = [number, number];
const answer = (...points: Point[]) => [{ action: 'click', target_bounding_boxes: points.map(([x, y]) => [x, y, x + 0.024, y + 0.024]) }];

const onASilentBoard = (): any => {
  const solver: any = new CaptchaKrakenSolver({});
  solver.verdicts = { listening: true, exchanges: 0 };
  return solver;
};

/** One round on a board with no Verify: what is pressed, or null when the answer counts as a repeat. */
const press = (solver: any, actions: any[], board = 'marked'): Point[] | null => {
  if (solver.noteAnswer(actions, null, board)) return null;
  const left = solver.withoutStandingMarks(actions);
  solver.rememberMarks(left, board);
  return left.flatMap((a: any) => a.target_bounding_boxes.map((b: number[]) => [b[0], b[1]]));
};

test('the same tile a pixel away is the same answer', () => {
  const solver = onASilentBoard();
  assert.deepEqual(press(solver, answer([0.610, 0.180]), 'clean'), [[0.610, 0.180]]);
  assert.equal(press(solver, answer([0.613, 0.174])), null);
  assert.equal(press(solver, answer([0.611, 0.181])), null);
});

test('a longer answer adds only what is not marked yet', () => {
  const solver = onASilentBoard();
  press(solver, answer([0.19, 0.48], [0.49, 0.71], [0.78, 0.71]), 'clean');
  assert.deepEqual(press(solver, answer([0.194, 0.485], [0.49, 0.48], [0.49, 0.71], [0.784, 0.711])), [[0.49, 0.48]]);
});

test('a board that answered its server keeps no marks', () => {
  const solver = onASilentBoard();
  press(solver, answer([0.19, 0.48], [0.49, 0.71]), 'clean');
  solver.verdicts.exchanges += 1;
  assert.deepEqual(press(solver, answer([0.19, 0.48], [0.78, 0.71])), [[0.19, 0.48], [0.78, 0.71]]);
});

test('a board that looks as it did before our clicks keeps no marks', () => {
  const solver = onASilentBoard();
  press(solver, answer([0.19, 0.48], [0.49, 0.71]), 'clean');
  assert.deepEqual(press(solver, answer([0.19, 0.48], [0.78, 0.71]), 'clean'), [[0.19, 0.48], [0.78, 0.71]]);
});

test('a new solve keeps no marks', () => {
  const solver = onASilentBoard();
  press(solver, answer([0.19, 0.48], [0.49, 0.71]), 'clean');
  solver.resetSolveState();
  assert.deepEqual(press(solver, answer([0.19, 0.48], [0.78, 0.71])), [[0.19, 0.48], [0.78, 0.71]]);
});

test('a refreshed board keeps no marks', () => {
  const solver = onASilentBoard();
  press(solver, answer([0.19, 0.48], [0.49, 0.71]), 'clean');
  solver.noteAnswer([{ action: 'refresh' }], null, 'marked');
  assert.deepEqual(press(solver, answer([0.19, 0.48], [0.78, 0.71]), 'another'), [[0.19, 0.48], [0.78, 0.71]]);
});

test('a click given as one box or a point leaves a mark too', () => {
  for (const form of [{ target_bounding_box: [0.19, 0.48, 0.214, 0.504] }, { target_coordinates: [0.202, 0.492] }]) {
    const solver = onASilentBoard();
    solver.noteAnswer([{ action: 'click', ...form }], null, 'clean');
    solver.rememberMarks([{ action: 'click', ...form }], 'clean');
    assert.equal(press(solver, answer([0.194, 0.485])), null);
  }
});
