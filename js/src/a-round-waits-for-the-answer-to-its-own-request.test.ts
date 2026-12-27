// A round is not over while the page is still waiting for its server's answer to what the driver just did.
//
// The outcome window after an answer is one second. On a slow network the vendor's answer check takes longer, and
// the next round then began on a widget that had not been judged yet: a grid's selected tiles were clicked again,
// which unselects them; a released slider was slid a second time; a page already submitted was asked about again.
// The page's own traffic says when that is the case. A request its scripts sent after the answer began, and that
// has not been answered, is the judgement still on its way.
//
// The two ports must behave identically here; this drives the same rounds as the Python test of the same name.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { Phase, Vendor, Verdict } from './kinds';
import { CaptchaKrakenSolver } from './solver';
import { PhaseBudget } from './timing';
import { VerdictLog } from './verdicts';

const WINDOW_MS = 40;
const CEILING_MS = 400;
const LATE_MS = 150;

const request = (kind = 'fetch', url = 'https://example.test/verify') => ({ resourceType: () => kind, url: () => url });

function response(of: object, url = 'https://example.test/verify', body = '', whileRead: () => void = () => {}) {
  return { url: () => url, status: () => 200, request: () => of, text: async () => { whileRead(); return body; } };
}

/** Just the event surface: the page emits an event by calling what was registered for it. */
function listeningPage() {
  const listeners = new Map<string, ((heard: any) => void)[]>();
  return {
    listeners,
    on: (event: string, listener: (heard: any) => void) => {
      listeners.set(event, [...(listeners.get(event) ?? []), listener]);
    },
    off: (event: string, listener: (heard: any) => void) => {
      listeners.set(event, (listeners.get(event) ?? []).filter((l) => l !== listener));
    },
    emit<T>(event: string, heard: T): T {
      for (const listener of [...(listeners.get(event) ?? [])]) listener(heard);
      return heard;
    },
  };
}

// ── the log ──────────────────────────────────────────────────────────────────

test('a scripted request sent after the answer began is awaited until it is answered', () => {
  const page = listeningPage();
  const log = new VerdictLog(page as any);
  log.beginAnswer();
  assert.equal(log.awaitingReply, false);
  const sent = page.emit('request', request('xhr'));
  assert.equal(log.awaitingReply, true);
  page.emit('response', response(sent));
  assert.equal(log.awaitingReply, false);
});

test('a request that failed is no longer awaited', () => {
  const page = listeningPage();
  const log = new VerdictLog(page as any);
  log.beginAnswer();
  page.emit('requestfailed', page.emit('request', request('script')));
  assert.equal(log.awaitingReply, false);
});

test("a request sent before the answer began is not the answer's", () => {
  const page = listeningPage();
  const log = new VerdictLog(page as any);
  page.emit('request', request('fetch'));
  log.beginAnswer();
  assert.equal(log.awaitingReply, false);
});

for (const kind of ['image', 'document', 'websocket', 'eventsource', 'ping', 'beacon', 'media']) {
  test(`only what the page's scripts ask is awaited: ${kind}`, () => {
    const page = listeningPage();
    const log = new VerdictLog(page as any);
    log.beginAnswer();
    page.emit('request', request(kind));
    assert.equal(log.awaitingReply, false);
  });
}

test('the verdict is readable before its request stops being awaited', async () => {
  const page = listeningPage();
  const log = new VerdictLog(page as any);
  log.beginAnswer();
  const sent = page.emit('request', request('xhr'));
  const seen: boolean[] = [];
  page.emit('response', response(sent, 'https://api.hcaptcha.com/checkcaptcha/x', '{"pass": true}',
    () => seen.push(log.awaitingReply)));
  assert.equal(log.awaitingReply, true, 'the request stopped being awaited before its verdict had been read');
  assert.deepEqual((await log.fresh()).map((v) => v.verdict), [Verdict.ACCEPTED]);
  assert.deepEqual(seen, [true]);
  assert.equal(log.awaitingReply, false);
});

test('a promised request is awaited before it is heard', () => {
  const page = listeningPage();
  const log = new VerdictLog(page as any);
  log.beginAnswer();
  page.emit('response', response(page.emit('request', request())));    // the board's telemetry while the hand moves
  log.expectRequest();
  assert.equal(log.awaitingReply, true);
  page.emit('request', request('image'));
  assert.equal(log.awaitingReply, true, "a picture was taken for the answer's own request");
  const sent = page.emit('request', request());
  assert.equal(log.awaitingReply, true);
  page.emit('response', response(sent));
  assert.equal(log.awaitingReply, false);
  log.expectRequest();
  log.beginAnswer();
  assert.equal(log.awaitingReply, false, "the last answer's promise was carried into the next");
});

test('a promise to a vendor whose judge is known is kept only by that judge', async () => {
  // The page's own traffic, analytics on a busy site, must not end the wait for a slide still to be judged.
  const page = listeningPage();
  const log = new VerdictLog(page as any);
  log.beginAnswer();
  log.expectRequest(Vendor.GEETEST);
  page.emit('response', response(page.emit('request', request('fetch', 'https://example.test/collect'))));
  const other = 'https://api.hcaptcha.com/checkcaptcha/x';
  page.emit('response', response(page.emit('request', request('fetch', other)), other));
  await log.fresh();
  assert.equal(log.awaitingReply, true, "another request was taken for the slide's own");
  const judge = 'https://gcaptcha4.geetest.com/verify?callback=x';
  page.emit('response', response(page.emit('request', request('script', judge)), judge));
  await log.fresh();
  assert.equal(log.awaitingReply, false);
});

test('a page that cannot be listened to awaits nothing', async () => {
  const log = new VerdictLog({} as any);
  log.beginAnswer();
  log.expectRequest();
  assert.equal(log.awaitingReply, false);
  await log.close();
});

test('closing the log lets go of every listener', async () => {
  const page = listeningPage();
  await new VerdictLog(page as any).close();
  assert.deepEqual([...page.listeners.values()].flat(), []);
});

// ── the round ────────────────────────────────────────────────────────────────

/** A solver whose every round sends one request after its answer begins; `state.onLook` runs at each look the
 *  outcome wait takes at the page. */
function driver(page: ReturnType<typeof listeningPage>, { interacts = true, loops = 2 } = {}) {
  const solver: any = new CaptchaKrakenSolver({
    maxSolveLoops: loops, postSolveOutcomeTimeoutMs: WINDOW_MS, postSolveOutcomePollMs: 5,
    postSubmitChangeTimeoutMs: CEILING_MS, staleElementBackoffMs: 0, detectionTimeoutMs: 0,
  });
  const budget = solver.budget = new PhaseBudget();
  const state = {
    started: [] as number[], sent: [] as object[], present: true, onLook: () => {}, kind: 'fetch',
    beforeAnswer: false, inSolveSingle: true, answered: null as number | null, budget,
  };
  solver.solveSingle = async () => {
    state.started.push(Date.now());
    if (state.beforeAnswer) state.sent.push(page.emit('request', request(state.kind)));
    solver.verdicts.beginAnswer();
    if (!state.beforeAnswer && state.inSolveSingle) state.sent.push(page.emit('request', request(state.kind)));
    return { didInteract: interacts, tokenUsage: [] };
  };
  solver.detectCaptcha = async () => {
    state.onLook();
    return state.present ? { el: {}, at: {}, vendor: 'hcaptcha', role: 'challenge' } : null;
  };
  solver.isCaptchaSolved = async () => false;
  solver.isChallengeFreshlyRendered = async () => false;
  solver.bannerKind = async () => null;
  solver.isBlocked = async () => false;
  solver.human.reset = async () => {};
  return { solver, state };
}

/** The first round's request is answered LATE_MS after it began, well past the window. */
function answerLate(page: ReturnType<typeof listeningPage>, state: ReturnType<typeof driver>['state'], closes: boolean) {
  state.onLook = () => {
    if (state.answered === null && state.started.length && Date.now() - state.started[0] >= LATE_MS) {
      page.emit('response', response(state.sent[0]));
      state.answered = Date.now();
      state.present = !closes;
    }
  };
}

const gap = (state: { started: number[] }) => state.started[1] - state.started[0];

test('an answer accepted after the window is a solve, not another round', async () => {
  const page = listeningPage();
  const { solver, state } = driver(page);
  answerLate(page, state, true);
  const result = await solver.solveImpl(page);
  assert.equal(result.isSolved, true);
  assert.equal(state.started.length, 1, 'a second round began on a widget still waiting to be judged');
  assert.ok((state.budget.totals.get(Phase.AWAIT_VERDICT) ?? 0) >= LATE_MS * 0.9,
    'the wait was not filed under the verdict');
});

test('the next round starts only after a late refusal has landed and had its window', async () => {
  const page = listeningPage();
  const { solver, state } = driver(page);
  answerLate(page, state, false);
  await assert.rejects(solver.solveImpl(page));
  assert.ok(state.answered !== null && state.started[1] >= state.answered,
    'the next round began before the page had its answer');
  assert.ok(state.started[1] - state.answered >= WINDOW_MS * 0.9,
    'a late answer was not given the window an answer on time gets');
});

test('an answer that lands just inside the window gets a window of its own', async () => {
  // The widget closes a moment after it hears that it passed; a round that began in that moment clicked a board
  // already accepted.
  const page = listeningPage();
  const { solver, state } = driver(page);
  solver.config.postSolveOutcomeTimeoutMs = 200;
  state.onLook = () => {
    if (!state.started.length) return;
    if (state.answered === null && Date.now() - state.started[0] >= 140) {
      page.emit('response', response(state.sent[0]));
      state.answered = Date.now();
    } else if (state.answered !== null && Date.now() - state.answered >= 120) {
      state.present = false;
    }
  };
  assert.equal((await solver.solveImpl(page)).isSolved, true);
  assert.equal(state.started.length, 1, 'a second round began on a widget that had just been accepted');
});

test("a request sent during the window's last look is still waited for", async () => {
  // A look takes time, a real one a few hundred milliseconds: what the page sent while it ran must not be missed.
  const page = listeningPage();
  const { solver, state } = driver(page);
  state.inSolveSingle = false;
  solver.isCaptchaSolved = async () => {
    if (!state.started.length) return false;
    if (!state.sent.length) {
      state.sent.push(page.emit('request', request()));
      await new Promise((resolve) => setTimeout(resolve, WINDOW_MS * 1.5));
    } else if (state.answered === null && Date.now() - state.started[0] >= LATE_MS) {
      page.emit('response', response(state.sent[0]));
      state.answered = Date.now();
    }
    return false;
  };
  await assert.rejects(solver.solveImpl(page));
  assert.ok(state.answered !== null && state.started[1] >= state.answered,
    'the next round began before the page had its answer');
});

for (const sends of [true, false]) {
  test(`a release is waited on before its request is heard: ${sends ? 'sent late' : 'never sent'}`, async () => {
    // A browser can hold a request for seconds before it announces it, and the next slide then began on a handle still
    // out on its track, waiting to be judged.
    const page = listeningPage();
    const { solver, state } = driver(page);
    state.inSolveSingle = false;
    const begin = solver.solveSingle;
    solver.solveSingle = async () => {
      const done = await begin();
      solver.verdicts.expectRequest();
      return done;
    };
    state.onLook = () => {
      if (sends && state.started.length === 1 && !state.sent.length && Date.now() - state.started[0] >= LATE_MS) {
        state.sent.push(page.emit('request', request()));
        page.emit('response', response(state.sent[0]));
        state.answered = Date.now();
      }
    };
    await assert.rejects(solver.solveImpl(page));
    if (sends) {
      assert.ok(state.started[1] >= state.answered! + WINDOW_MS * 0.9, 'the next round began before the answer had its window');
      assert.ok(gap(state) < CEILING_MS, `held for ${gap(state)}ms`);
    } else {
      assert.ok(gap(state) >= (WINDOW_MS + CEILING_MS) * 0.95 && gap(state) < CEILING_MS * 3, `held for ${gap(state)}ms`);
    }
  });
}

test('a request that is never answered holds a round no longer than the ceiling', async () => {
  const page = listeningPage();
  const { solver, state } = driver(page);
  await assert.rejects(solver.solveImpl(page), /after 2 solve loops/);
  // The ceiling is counted from the end of the outcome window, not from the action.
  assert.ok(gap(state) >= (WINDOW_MS + CEILING_MS) * 0.95 && gap(state) < CEILING_MS * 3, `held for ${gap(state)}ms`);
});

test('a page that never stops asking holds a round no longer than the ceiling and one window', async () => {
  // A heartbeat: every look finds the last request answered and a new one sent.
  const page = listeningPage();
  const { solver, state } = driver(page);
  solver.isCaptchaSolved = async () => {
    if (state.started.length) {
      page.emit('response', response(state.sent[state.sent.length - 1]));
      state.sent.push(page.emit('request', request()));
    }
    return false;
  };
  await assert.rejects(solver.solveImpl(page), /after 2 solve loops/);
  assert.ok(gap(state) < CEILING_MS + WINDOW_MS * 3, `held for ${gap(state)}ms`);
});

test('nothing in flight costs nothing', async () => {
  const page = listeningPage();
  const { solver, state } = driver(page);
  state.onLook = () => { for (const sent of state.sent) page.emit('response', response(sent)); };
  await assert.rejects(solver.solveImpl(page));
  assert.ok(gap(state) < CEILING_MS / 2, `an answered request held the round for ${gap(state)}ms`);
});

for (const setup of [{ beforeAnswer: true }, { kind: 'image' }]) {
  test(`a request that is not the answer's holds nothing: ${JSON.stringify(setup)}`, async () => {
    const page = listeningPage();
    const { solver, state } = driver(page);
    Object.assign(state, setup);
    await assert.rejects(solver.solveImpl(page));
    assert.ok(gap(state) < CEILING_MS / 2, `held for ${gap(state)}ms`);
  });
}

test('a round that performed nothing still looks once and goes on', async () => {
  const page = listeningPage();
  const { solver, state } = driver(page, { interacts: false });
  await assert.rejects(solver.solveImpl(page));
  assert.ok(gap(state) < CEILING_MS / 2, `held for ${gap(state)}ms`);
  assert.equal(state.budget.totals.has(Phase.AWAIT_VERDICT), false);
});
