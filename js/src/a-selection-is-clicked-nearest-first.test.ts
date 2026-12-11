// The model lists the targets of a selection in reading order. Pressed in that order, every board is swept top-left
// first, a pattern a vendor can learn, so the driver presses the target nearest the pointer next, most of the time.
// A vendor whose click puzzles can ask for an order keeps the model's order: there, the order is the answer.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { CaptchaKrakenSolver } from './solver';
import { photographsItself } from './fake-dom.test';
import { NEAREST_FIRST_P, visitOrder, type Point } from './humanize';
import { Vendor } from './kinds';
import { SELECTORS } from './selectors';

const ROW: Point[] = [[0, 0], [10, 0], [25, 0], [45, 0]];
const always = (r: number) => () => r;

test('from the far end, the nearest target is pressed first', () => {
  assert.deepEqual(visitOrder(ROW, [50, 0], always(0)), [3, 2, 1, 0]);
});

test('the walk sometimes takes the second nearest instead', () => {
  assert.deepEqual(visitOrder(ROW, [50, 0], always(NEAREST_FIRST_P)), [2, 3, 0, 1]);
});

test('every target is pressed exactly once', () => {
  const points: Point[] = Array.from({ length: 9 }, (_, i) => [(i % 3) * 100, Math.floor(i / 3) * 100]);
  for (let n = 0; n < 50; n++) assert.deepEqual([...visitOrder(points, [150, 150])].sort((a, b) => a - b), [...points.keys()]);
});

test('a reCAPTCHA grid is pressed from the tile nearest the pointer', async () => {
  const solver: any = photographsItself(new CaptchaKrakenSolver({ recaptchaFadeOnsetGraceMs: 0 }));
  const clicked: number[][] = [];
  solver.waitForGridCellsLoaded = async () => true;
  solver.gridCellStates = async () => ({ empty: [], changing: [], loaded: [], selected: [] });
  solver.emitStep = async () => {};
  solver.solveFrameFreshnessGuarded = async () => ({
    actions: [{ action: 'click', target_bounding_boxes: [[0, 0, 0.33, 0.33], [0.34, 0.34, 0.66, 0.66], [0.67, 0.67, 1, 1]] }],
    token_usage: [],
  });
  solver.executeClick = async (_p: any, _el: any, action: any) => { clicked.push(action.target_bounding_box); };
  solver.getVerifyButton = async () => null;
  solver.human.at = [295, 295];
  const element = { screenshot: async () => Buffer.from(''), contentFrame: async () => ({}), boundingBox: async () => ({ x: 0, y: 0, width: 300, height: 300 }) };
  const grid = [[0, 0, 100, 100], [100, 100, 200, 200], [200, 200, 300, 300]];
  const random = Math.random;
  Math.random = always(0);
  try {
    await solver.solveRecaptchaGrid({}, element, 1, null, { boxes: grid, size: 3, screenshotW: 300, screenshotH: 300 }, { x: 0, y: 0, width: 300, height: 300 });
  } finally {
    Math.random = random;
  }
  assert.deepEqual(clicked, [[0.67, 0.67, 1, 1], [0.34, 0.34, 0.66, 0.66], [0, 0, 0.33, 0.33]]);
});

const DIAGONAL = [[0, 0, 0.33, 0.33], [0.34, 0.34, 0.66, 0.66], [0.67, 0.67, 1, 1]];
const BOX = { x: 0, y: 0, width: 300, height: 300 };

function fromBottomRight(vendor: Vendor): number[][] {
  const solver: any = new CaptchaKrakenSolver();
  solver.human.at = [295, 295];
  const random = Math.random;
  Math.random = always(0);
  try {
    return solver.pressOrder(DIAGONAL, BOX, vendor);
  } finally {
    Math.random = random;
  }
}

test('a selection on any other vendor is pressed nearest-first', () => {
  assert.deepEqual(fromBottomRight(Vendor.HCAPTCHA), [...DIAGONAL].reverse());
});

test("a vendor whose puzzles can ask for an order keeps the model's order", () => {
  for (const vendor of [Vendor.YIDUN, Vendor.DINGXIANG, Vendor.GEETEST, Vendor.TENCENT, Vendor.UNKNOWN]) {
    assert.equal(SELECTORS[vendor].orderedClicks, true, `${vendor} serves click-in-order puzzles`);
    assert.deepEqual(fromBottomRight(vendor), DIAGONAL, vendor);
  }
});
