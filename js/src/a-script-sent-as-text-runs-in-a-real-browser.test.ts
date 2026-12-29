// Playwright calls a function it is given, but only evaluates a string. A string holding an uncalled function answered
// undefined for every page: a board opened before solve() was never known to be a still, and was filmed for 4s first.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { PIXEL_RATIO_JS } from './humanize';
import { Vendor } from './kinds';
import { VerdictLog } from './verdicts';

const playwright = (() => { try { return require('playwright'); } catch { return null; } })();

test('a script sent as text runs in a real browser', { skip: !playwright && 'playwright not installed' }, async (t) => {
  // Any installed Chromium will do: the pinned playwright's own build is often not the one in the cache.
  const cache = path.join(os.homedir(), '.cache', 'ms-playwright');
  const cached = (fs.existsSync(cache) ? fs.readdirSync(cache) : []).filter((d) => d.startsWith('chromium-')).sort().reverse()
    .map((d) => path.join(cache, d, 'chrome-linux64', 'chrome')).filter((exe) => fs.existsSync(exe));
  let browser: any = null;
  for (const executablePath of [undefined, ...cached]) {
    try {
      browser = await playwright.chromium.launch({ headless: true, executablePath, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
      break;
    } catch { /* the next one */ }
  }
  if (!browser) return t.skip('no chromium');
  try {
    const page = await (await browser.newContext({ deviceScaleFactor: 2 })).newPage();
    await page.route('**/*', (route: any) => (/api\.|imgs3\./.test(route.request().url())
      ? route.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg"/>' })
      : route.fulfill({ contentType: 'text/html', body: '<body></body>' })));
    await page.goto('https://newassets.hcaptcha.com/');
    // The deal, then its board. Both as pictures: the browser's timeline leaves out a fetch the test answers itself.
    for (const url of ['https://api.hcaptcha.com/getcaptcha/key', 'https://imgs3.hcaptcha.com/tip/a/b.jpeg']) {
      await page.evaluate((src: string) => new Promise((done) => {
        const img = new Image();
        img.onload = img.onerror = done;
        img.src = src;
      }), url);
    }
    assert.equal(await new VerdictLog(page).boardMotion(Vendor.HCAPTCHA), false, 'the board was dealt as a still before we listened');
    assert.equal(await page.evaluate(PIXEL_RATIO_JS), 2);
  } finally {
    await browser.close();
  }
});
