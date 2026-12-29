// The film is a check beside the ask, not a step after it. Every board its vendor had not described, and so every
// board behind a custom selector, waited out a four-second film with the answer already in hand.
//
// The real recorder with a fake camera: what is under test is when the film is read.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import { CaptchaKrakenSolver } from './solver';

const FLOOR_MS = 2000;
const NO_ACTIONS = { actions: [], token_usage: [] };
const WIDGET = {
  el: { contentFrame: async () => null, boundingBox: async () => null },
  at: {},
  vendor: 'unknown',
  role: 'challenge',
};

/** One round over a board showing `screen(n, answered)` at shot n, with a model that answers after ten shots. */
async function round(screen: (n: number, answered: boolean) => string, model: () => any = () => NO_ACTIONS, photoIsOld = false) {
  const solver: any = new CaptchaKrakenSolver({ videoBurstDurationMs: FLOOR_MS, videoBurstMaxMs: 3 * FLOOR_MS, videoBurstFps: 50 });
  const asked: string[] = [];
  let waited = false;
  const film = solver.startKeyframeBurst.bind(solver);
  solver.startKeyframeBurst = (...args: any[]) => {
    const rec = film(...args);
    return { ...rec, verdict: () => { waited = true; return rec.verdict(); } };
  };
  let shots = 0;
  let answered = false;
  solver.answerBox = async () => null;
  solver.classifyByRecording = async () => 'settled';
  solver.isCaptchaSolved = async () => false;
  solver.waitForBoardPainted = async () => ({ waitedMs: 0 });
  solver.paintOf = async () => 'painted';
  solver.shot = async (_el: any, dest: string) => fs.writeFileSync(dest, screen(shots++, answered));
  solver.getVerifyButton = async () => null;
  solver.captchaFrameChangedSince = async () => photoIsOld && asked.length === 1;
  solver.getSolution = async () => {
    asked.push('still');
    while (shots < 10) await new Promise((r) => setTimeout(r, 5));
    answered = true;
    return model();
  };
  solver.getAnimatedSolution = async () => { asked.push('video'); return NO_ACTIONS; };
  const failed = await solver.solveSingle({}, WIDGET, 1, null).then(() => null, (e: Error) => e);
  return { solver, asked, failed, waited };
}

test('a board that has not moved is answered when the model answers', async () => {
  const { asked, waited } = await round(() => 'one-screen');
  assert.deepEqual(asked, ['still']);
  assert.equal(waited, false, 'the answer waited for the film');
});

test('a board that moved while the model read it is solved as a video', async () => {
  const { asked } = await round((n) => `screen-${Math.floor(n / 2) % 3}`);
  assert.deepEqual(asked, ['still', 'video']);
});

test('a second screen is enough to wait for the film', async () => {
  // The second screen shows before the answer, the first comes back after it.
  const { asked } = await round((n, answered) => (n > 3 && !answered ? 'b' : 'a'));
  assert.deepEqual(asked, ['still', 'video']);
});

test('a board that moved between its photo and the film waits for the film and is read again', async () => {
  // The film's one screen is not the screen the model read.
  const { asked, waited } = await round(() => 'one-screen', undefined, true);
  assert.equal(waited, true);
  assert.deepEqual(asked, ['still', 'still']);
});

test('a board answered before its film was done is filmed if the answer fails', async () => {
  const { solver } = await round(() => 'one-screen');
  assert.equal(solver.shouldRetryAsAnimated('unknown'), true);
  solver.resetSolveState();
  assert.equal(solver.shouldRetryAsAnimated('unknown'), false, 'carried into the next solve');
});

test('an ask that failed leaves the film to finish', async () => {
  const { failed, waited } = await round(() => 'one-screen', () => { throw new Error('no answer'); });
  assert.match(String(failed), /no answer/);
  assert.equal(waited, true, 'there was no answer to act on, yet the film was cut short');
});
