// GeeTest's line-art board blanks for a frame now and then. Counted as a screen, "board, blank, board" read as a closed
// cycle, and the film ended at its floor with one or two of the three screens on it, often
// without the asked-for icon ever being filmed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import { CaptchaKrakenSolver } from './solver';

const FLOOR_MS = 200;

/** Film a board whose screen at `ms` is `screen(ms)`; returns the screens on the film. */
async function film(screen: (ms: number) => string): Promise<{ screens: Set<string>; moved: boolean }> {
  const solver: any = new CaptchaKrakenSolver({ videoBurstDurationMs: FLOOR_MS, videoBurstMaxMs: 2000, videoBurstFps: 100 });
  const t0 = Date.now();
  solver.shot = async (_el: any, dest: string) => fs.writeFileSync(dest, screen(Date.now() - t0));
  solver.runCvTool = async (_cmd: string, { image }: { image: string }) => ({ painted: fs.readFileSync(image, 'utf8') !== 'blank' });
  const rec = solver.startKeyframeBurst({} as any);
  const { dir, moved } = await rec.finish();
  const screens = new Set(fs.readdirSync(dir).map((f) => fs.readFileSync(`${dir}/${f}`, 'utf8')));
  fs.rmSync(dir, { recursive: true, force: true });
  return { screens, moved };
}

const flashes = (ms: number) => ms % 100 < 25 && ms > 40;

test('a cycle with blank flashes in it is filmed to its last screen', async () => {
  const { screens, moved } = await film((ms) => (flashes(ms) ? 'blank' : 'ABC'[Math.floor(ms / 190) % 3]));
  assert.ok(moved, 'a cycling board was called still');
  assert.deepEqual(['A', 'B', 'C'].filter((s) => !screens.has(s)), [], 'the film ended before the board had shown every screen');
});

test('a still board that flashed once ends its film without waiting for the ceiling', async () => {
  const started = Date.now();
  await film((ms) => (ms > 40 && ms < 70 ? 'blank' : 'A'));
  assert.ok(Date.now() - started < 1000, `filmed for ${Date.now() - started}ms`);
});
