// Cloudflare draws its checkbox in a closed shadow root, where no selector reaches: the browser's own frame list does. A
// vendor's frame is its checkbox only at a size the vendor draws one at. Sizes measured live on 2026-12-30 in Chrome and
// Camoucat. Mirror of python/tests/test_a_checkbox_in_a_closed_root_is_found.py.
import assert from 'node:assert/strict';
import test from 'node:test';

import { fakeDom, iframeMatches } from './fake-dom.test';
import type { Page, PlaywrightElementHandle, PlaywrightFrame, PlaywrightLocator } from './playwright-types';
import { fromPuppeteer } from './puppeteer-adapter';
import { SelectorConfigError, loadConfig } from './selectors';
import { CaptchaKrakenSolver } from './solver';

const CF = 'https://challenges.cloudflare.com/cdn-cgi/challenge-platform/h/b/turnstile/if/ov2/av0/rcv/x/0x4/auto/fbE/new/normal';
const RC = 'https://www.google.com/recaptcha/api2/anchor?ar=1&k=6Lf&size=normal';
const HC = 'https://newassets.hcaptcha.com/captcha/v1/abc/static/hcaptcha.html#frame=checkbox&id=0';
type Size = readonly [number, number];
interface Listed extends PlaywrightFrame { handle: PlaywrightElementHandle; src: string }

/** A frame as the browser lists it; the page's own has no parent. */
function frame(src: string, [w, h]: Size = [0, 0], parent: Listed | null = null, shown = true): Listed {
  const el = { tagName: 'IFRAME', offsetWidth: w, offsetHeight: h, matches: (s: string) => iframeMatches(src).includes(s) };
  const handle = {
    isVisible: async () => shown, contentFrame: async () => null, evaluate: async (fn: any, arg: any) => fn(el, arg),
  } as unknown as PlaywrightElementHandle;
  return { ...fakeDom([]), src, handle, url: () => src, parentFrame: () => parent, frameElement: async () => handle };
}
const at = (fs: Listed[]): PlaywrightLocator => ({
  locator: () => at([]), filter: () => at(fs), all: async () => fs.map((f) => at([f])), count: async () => fs.length,
  elementHandle: async () => fs[0]?.handle ?? null,
});
const page = (listed: Listed[], reachable: Listed[] = []): Page => ({
  locator: (s: string) => at(reachable.filter((f) => iframeMatches(f.src).includes(s))), frames: () => listed,
}) as unknown as Page;
const detect = (p: Page) => (new CaptchaKrakenSolver({}) as any).detectCaptcha(p);
const MAIN = frame('https://example.com/');

test('every standard checkbox is found, in a closed root and out of one', async () => {
  for (const [src, vendor, sizes] of [
    [CF, 'turnstile', [[300, 65], [420, 65], [150, 140]]], [RC, 'recaptcha', [[304, 78], [164, 144]]], [HC, 'hcaptcha', [[302, 76], [158, 138]]],
  ] as const) {
    for (const size of sizes) {
      const f = frame(src, size, MAIN);
      for (const p of [page([MAIN, f]), page([MAIN, f], [f])]) {
        const found = await detect(p);
        assert.deepEqual([found?.vendor, found?.role], [vendor, 'checkbox'], `${vendor} ${size}`);
        assert.equal(found.el, f.handle);
      }
    }
  }
});

test('a frame of any other size is not the checkbox', async () => {
  for (const [src, size] of [[CF, [0, 0]], [CF, [300, 150]], [CF, [500, 600]], [RC, [256, 60]], [HC, [300, 150]]] as const) {
    const f = frame(src, size, MAIN);
    assert.equal(await detect(page([MAIN, f])), null);
    assert.equal(await detect(page([MAIN, f], [f])), null);
    const solver = new CaptchaKrakenSolver({}) as any;
    solver.vendorsOnTheWire = async () => ['loaded'];
    assert.match(await solver.noWidgetMessage(page([MAIN, f]), 0), new RegExp(`not the size of a checkbox \\(\\w+ ${size[0]}x${size[1]}\\)`));
  }
});

test('the checkbox is found beside a frame of the wrong size', async () => {
  const [badge, box] = [frame(RC, [256, 60], MAIN), frame(RC, [304, 78], MAIN)];
  assert.equal((await detect(page([MAIN, badge, box], [badge, box]))).el, box.handle);
});

test('a hidden frame, and one inside a hidden frame, are not shown', async () => {
  const embed = (shown: boolean) => frame('https://shop.example/embed', [600, 400], MAIN, shown);
  assert.equal(await detect(page([MAIN, frame(CF, [300, 65], MAIN, false)])), null);
  assert.equal(await detect(page([MAIN, frame(CF, [300, 65], embed(false))])), null);
  assert.ok(await detect(page([MAIN, frame(CF, [300, 65], embed(true))])));
  let deep = embed(false);
  for (let i = 0; i < 6; i++) deep = frame('https://shop.example/embed', [600, 400], deep);
  assert.equal(await detect(page([MAIN, frame(CF, [300, 65], deep)])), null);
});

test("a frame inside the vendor's own frame is part of that widget", async () => {
  const outer = frame(CF, [500, 600], MAIN);
  assert.equal(await detect(page([MAIN, outer, frame(CF, [300, 65], outer)])), null);
});

test('a page that lists no frames still works', async () => {
  assert.equal(await detect(fakeDom([]) as unknown as Page), null);
});

test('the Puppeteer adapter lists the frames too', async () => {
  const el = { tagName: 'IFRAME', offsetWidth: 300, offsetHeight: 65, matches: (s: string) => iframeMatches(CF).includes(s) };
  const main = { url: () => 'https://example.com/', parentFrame: () => null };
  const cf = {
    url: () => CF, parentFrame: () => main, $$: async () => [],
    frameElement: async () => ({ isVisible: async () => true, contentFrame: async () => null, evaluate: async (fn: any, arg: any) => fn(el, arg) }),
  };
  const found = await detect(fromPuppeteer({ $$: async () => [], frames: () => [main, cf] } as any));
  assert.equal(found?.vendor, 'turnstile');
});

test('a size that is not four numbers is named', () => {
  for (const sizes of [[[300, 65]], [['300', 320, 60, 70]], '300x65', [[true, 1, 1, 1]], [[320, 258, 70, 90]], [[-1, 5, 1, 1]]]) {
    assert.throws(() => loadConfig({ vendors: { turnstile: { hosts: [], checkbox_sizes: sizes } } } as any),
      (e: Error) => e instanceof SelectorConfigError && /turnstile\.checkbox_sizes/.test(e.message));
  }
});
