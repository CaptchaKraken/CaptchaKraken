// ALTCHA's toggle passes on one click with no model call, and its code challenge is one typed answer.
//
// Two traps are pinned here. The widget fills its hidden field before it shows the code challenge, so a filled field is
// not a solve; and its proof of work can outlast the wait after a click, when a second click would start it over.
// The Python test of the same name drives the same page.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { CaptchaKrakenSolver } from './solver';

function optional(name: string): any | null {
  try {
    return require(name);
  } catch {
    return null;
  }
}

const playwright = optional('playwright');
const PAGE = pathToFileURL(path.join(__dirname, '..', '..', 'python', 'tests', 'fixtures', 'altcha_widget.html')).href;

interface Case { name: string; query: string; answers: string[]; started: number; sent: string[] }

const CASES: Case[] = [
  { name: 'the toggle', query: 'work=50', answers: [], started: 1, sent: [] },
  { name: 'a proof of work longer than the wait after a click', query: 'work=1500', answers: [], started: 1, sent: [] },
  { name: 'a widget that starts itself', query: 'work=1500&onload=1', answers: [], started: 1, sent: [] },
  { name: 'the code', query: 'code=1', answers: ['AB3DE'], started: 1, sent: ['AB3DE'] },
  { name: 'a refused code', query: 'code=1', answers: ['XXXXX', 'AB3DE'], started: 2, sent: ['XXXXX', 'AB3DE'] },
  { name: 'a code too short to send', query: 'code=1', answers: ['AB', 'AB3DE'], started: 2, sent: ['AB3DE'] },
];

test('ALTCHA is started once with no model call, and its code is typed', { skip: !playwright && 'playwright not installed' }, async (t) => {
  // Any installed Chromium will do: the pinned playwright's own build is often not the one in the cache.
  const cache = path.join(os.homedir(), '.cache', 'ms-playwright');
  const cached = (fs.existsSync(cache) ? fs.readdirSync(cache) : []).filter((d) => d.startsWith('chromium-')).sort().reverse()
    .map((d) => path.join(cache, d, 'chrome-linux64', 'chrome')).filter((exe) => fs.existsSync(exe));
  let browser: any = null;
  const failures: string[] = [];
  for (const executablePath of [undefined, ...cached]) {
    try {
      browser = await playwright.chromium.launch({ headless: true, executablePath, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
      break;
    } catch (err) {
      failures.push(String(err).split('\n')[0]);
    }
  }
  if (!browser) {
    t.skip(`no chromium: ${failures.join('; ')}`);
    return;
  }
  const reporting = process.env.CAPTCHA_REPORT_OUTCOME;
  process.env.CAPTCHA_REPORT_OUTCOME = '0';
  try {
    await Promise.all(CASES.map(async ({ name, query, answers, started, sent }) => {
      const page = await browser.newPage();
      await page.goto(`${PAGE}?${query}`);
      const solver: any = new CaptchaKrakenSolver({ humanization: 'none', postSubmitChangeTimeoutMs: 200 });
      const asked: Array<[string, boolean]> = [];
      solver.waitForBoardPainted = async () => ({ verdict: 'painted', waitedMs: 0 });
      solver.getSolution = async (_shot: string, vendor: string, _retry: unknown, textMode: boolean) => {
        asked.push([vendor, textMode]);
        return { actions: [{ action: 'type', text: answers[asked.length - 1] }], token_usage: [] };
      };
      assert.equal((await solver.solve(page)).isSolved, true, name);
      assert.equal(await page.getAttribute('.altcha', 'data-state'), 'verified', name);
      assert.equal(await page.inputValue('[name=username]'), '', `${name}: the code went into the host form`);
      assert.deepEqual(asked, answers.map(() => ['altcha', true]), name);
      assert.deepEqual(await page.evaluate('window.seen'), { started, answers: sent }, name);
    }));
  } finally {
    if (reporting === undefined) delete process.env.CAPTCHA_REPORT_OUTCOME; else process.env.CAPTCHA_REPORT_OUTCOME = reporting;
    await browser.close();
  }
});
