/**
 * On a phone, the board is photographed with the bar the union adds (`withAnswerBox`'s `screenshot`).
 *
 * A phone lays a page out wider than its screen and zooms it out, so no viewport capture holds the board in its own
 * coordinates and the element photographs itself. The element was Yidun's panel-plus-bar union, and photographing
 * "itself" meant the panel alone: the 请依次点击 bar naming the characters and their order was cut off, and the
 * pointer gave the same wrong clicks every round (Tier 3 mobile 0/4 on 2026-12-11, mouse 4/4 on the same boards).
 * Mirror of `python/tests/test_a_phone_shot_keeps_the_prompt_bar.py`.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { CaptchaKrakenSolver, withAnswerBox } from './solver';

function optional(name: string): any | null {
  try {
    return require(name);
  } catch {
    return null;
  }
}

const playwright = optional('playwright');

// Yidun's float layout: a 320x175 panel over a separate 320x40 bar, siblings under .yidun. The page is wider than a
// phone's screen, which is what makes the phone zoom it out; the spacer puts the board below the first screenful.
const PAGE =
  '<meta name="viewport" content="width=980">' +
  '<div style="width:980px;height:900px"></div>' +
  '<div class="yidun" style="width:320px">' +
  '<div class="yidun_panel" style="height:175px;background:#3a6"></div>' +
  '<div class="yidun_control" style="height:40px;background:#c33">请依次点击</div></div>';

test('on a phone, the shot holds the panel and the bar under it', { skip: !playwright && 'playwright not installed' }, async (t) => {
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
  const p = path.join(os.tmpdir(), `ck-phone-bar-${process.pid}.png`);
  try {
    const ctx = await browser.newContext({ ...playwright.devices['Pixel 7'] });
    const page = await ctx.newPage();
    await page.setContent(PAGE);
    const solver: any = new CaptchaKrakenSolver();
    solver.page = page;
    const board = withAnswerBox(await page.$('.yidun_panel'), await page.$('.yidun_control'), 2);
    assert.ok(Math.abs((await board.boundingBox())!.height - 215) <= 1);

    await solver.shot(board, p);
    const png = fs.readFileSync(p);
    const w = png.readUInt32BE(16), h = png.readUInt32BE(20);
    assert.ok(Math.abs(h / w - 215 / 320) <= 0.01, `the shot is not the panel and its bar: ${w}x${h}`);
    // Read back through a page, since the test has no PNG decoder of its own.
    const view = await browser.newPage();
    const [top, bottom] = await view.evaluate(async (src: string) => {
      const img = new Image();
      img.src = src;
      await img.decode();
      const c = document.createElement('canvas');
      c.width = img.width; c.height = img.height;
      const g = c.getContext('2d')!;
      g.drawImage(img, 0, 0);
      const at = (y: number) => Array.from(g.getImageData(img.width >> 1, y, 1, 1).data.slice(0, 3));
      return [at(3), at(img.height - 3)];
    }, `data:image/png;base64,${png.toString('base64')}`);
    assert.ok(bottom[0] > 150 && bottom[1] < 100, `the bottom of the shot is not the bar: ${bottom}`);
    assert.ok(top[1] > top[0], `the top of the shot is not the panel: ${top}`);
  } finally {
    fs.rmSync(p, { force: true });
    await browser.close();
  }
});

test('a union no bigger than its element is left to the element\'s own shot', async () => {
  const el: any = { boundingBox: async () => ({ x: 0, y: 0, width: 320, height: 175 }) };
  const far: any = { boundingBox: async () => ({ x: 0, y: 2000, width: 320, height: 40 }) };
  const solver: any = new CaptchaKrakenSolver();
  solver.page = { evaluate: async () => [0, 0], screenshot: async () => assert.fail('a page capture was taken') };
  assert.equal(await solver.shotUnion(withAnswerBox(el, far, 2), 'x.png', 1000, 'disabled', undefined, {}), false);
});
