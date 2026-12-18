// A round's outcome is read by the loop head of the round after it, and the last round has no round after it.
//
// A vendor that answers slowly closes its widget seconds after Submit. On a paged puzzle the walk to the matching
// screen had already spent most of the loops, so the widget closed inside the final round: its handle went stale,
// the loops ran out, and the solve was reported "still detected" although nothing was looked at again. The board
// had accepted the answer.
//
// The two ports must behave identically here; this drives the same rounds as the Python test of the same name.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { CaptchaKrakenSolver } from './solver';

const LOOPS = 6;

/** Every round presses something until the last, whose handle goes stale; `closes` says whether the widget went with it. */
function driver(closes: boolean, lastRound: () => Promise<never>) {
  const solver: any = new CaptchaKrakenSolver({ maxSolveLoops: LOOPS, postSolveOutcomeTimeoutMs: 1, staleElementBackoffMs: 0,
    detectionTimeoutMs: 0 });
  const state = { rounds: 0, present: true };
  solver.solveSingle = async () => {
    state.rounds++;
    if (state.rounds < LOOPS) return { didInteract: true, tokenUsage: [] };
    state.present = !closes;
    return lastRound();
  };
  solver.detectCaptcha = async () => (state.present ? { vendor: 'funcaptcha', role: 'challenge' } : null);
  solver.isCaptchaSolved = async () => false;
  solver.bannerKind = async () => null;
  solver.isChallengeFreshlyRendered = async () => false;
  solver.isBlocked = async () => false;
  solver.human.reset = async () => {};
  return { solver, state };
}

const stale = async (): Promise<never> => { throw new Error('Could not get bounding box of captcha element'); };
const unsupported = async (): Promise<never> => {
  throw Object.assign(new Error('UNSUPPORTED_CAPTCHA: nothing usable'), { unsupported: true });
};

test('a widget that closed during the last round was solved', async () => {
  const { solver, state } = driver(true, stale);
  const result = await solver.solveImpl({});
  assert.equal(result.isSolved, true, 'the answer was taken and the solve was reported lost');
  assert.equal(state.rounds, LOOPS, 'the look after the last round is not another round');
});

test('a widget that closed while the last round had nothing usable was solved', async () => {
  const { solver } = driver(true, unsupported);
  assert.equal((await solver.solveImpl({})).isSolved, true);
});

test('a widget still up after the last round is still a failure, with the round that failed named', async () => {
  const { solver, state } = driver(false, stale);
  await assert.rejects(solver.solveImpl({}), /still detected after 6 solve loops; the last failed round: the challenge handle went stale/);
  assert.equal(state.rounds, LOOPS);
});
