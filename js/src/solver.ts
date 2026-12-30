/**
 * Browser page driver. Finds the widget, photographs it, asks the bundled Python engine what to do,
 * and performs the answer. Mirrors python/src/captchakraken/page_solver.py.
 */
import {
  PlaywrightPage as Page,
  PlaywrightElementHandle as ElementHandle,
  PlaywrightFrame as Frame,
  PlaywrightLocator as Locator,
  PlaywrightScope as Scope,
  ViewportSize,
} from './playwright-types';
import { watchPage, CaptchaWatcher, WatchOptions } from './watcher';
import { Humanizer, gauss, hold, resolveHumanizer, visitOrder } from './humanize.js';
import { execFile, spawn, spawnSync, ChildProcessWithoutNullStreams } from 'child_process';
import { promisify } from 'util';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { createHash, randomUUID } from 'crypto';
import { PhaseBudget, timingsEnabled } from './timing';
import { CaptureRect, cropPng, enclosingRect } from './png';
import { CaptchaKrakenConfig, SolverResult, ClickAction, DragAction, HoldAction, RefreshAction, SlideAction, TypeAction, CaptchaAction, SolveResult, CliResponse, TokenUsage, Vector } from './types';
import { ActionKind, FrameRole, KeyframeMode, Outcome, PaintVerdict, PauseKind, Phase, RecaptchaBanner, RetryMode, SettleVerdict, SolveStage, Vendor, Verdict, isOneOf } from './kinds';
import { VerdictLog } from './verdicts';
import { aggregateTokenUsage } from './token-usage';
import { parseApiError } from './errors';
import { DEFAULT_RECAPTCHA_MAX_DYNAMIC_ROUNDS } from './limits';
import { resolvePythonCommand } from './python-command';
import { buildSolveArgs, parseSolveOutput, redactCommand, solveEnv } from './cli-invocation';
import { getBundledCliRoot, isHostedEndpoint, isLegacyHostedName, LEGACY_MODEL_WARNING, resolveLoraName } from './model-name';
import { DEFAULT_CONFIG_PATH, DEFAULT_TABLE, SelectorTable, VendorSelectors, WidgetProbe } from './selectors';

const execFileAsync = promisify(execFile);
/** The ceiling on one ask, matching the Python planner's own default. */
const CLI_ASK_TIMEOUT_MS = 120_000;
/** And the floor, so a nearly-spent budget still gets a real attempt rather than a certain timeout. */
const CLI_ASK_MIN_TIMEOUT_MS = 10_000;
const log = (message: string, ...args: any[]) => console.log(`[Solver] ${message}`, ...args);
const delay = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const tmp = (prefix: string) => path.join(os.tmpdir(), `${prefix}_${Date.now()}_${Math.floor(Math.random() * 1e9)}.png`);
const unlink = (f: string | null | undefined) => { if (f && fs.existsSync(f)) { try { fs.unlinkSync(f); } catch { /* best-effort */ } } };
const rmdir = (d: string | null | undefined) => { if (d) { try { fs.rmSync(d, { recursive: true, force: true }); } catch { /* best-effort */ } } };
const sha1 = (f: string) => createHash('sha1').update(fs.readFileSync(f)).digest('hex');
/** Two clicks this close, as a share of the board's side, are one mark: the model names a tile a few pixels apart. */
const SAME_MARK = 0.05;
type Corners = [number, number, number, number];
const bboxCenter = (b: [number, number, number, number]): [number, number] => [(b[0] + b[2]) / 2, (b[1] + b[3]) / 2];

type Box = { x: number; y: number; width: number; height: number };

function commandExists(command: string): boolean {
  try {
    const probe = spawnSync(command, ['--version'], { stdio: 'ignore', shell: false });
    return !probe.error && probe.status === 0;
  } catch {
    return false;
  }
}

function getVenvPython(cliRoot: string): string | null {
  for (const rel of ['bin/python', 'bin/python3', 'Scripts/python.exe', 'Scripts/python']) {
    const c = path.join(cliRoot, '.venv', rel);
    if (fs.existsSync(c)) return c;
  }
  return null;
}

/** Env for the Python CLI: the bundled `python/src` goes first on PYTHONPATH so the engine imports without a pip install. */
function cliEnv(cliRoot: string, extra?: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const srcDir = path.join(cliRoot, 'src');
  return { ...process.env, PYTHONPATH: process.env.PYTHONPATH ? `${srcDir}${path.delimiter}${process.env.PYTHONPATH}` : srcDir, ...extra };
}

/** Width and height from the IHDR chunk, so no image-size dependency is needed. */
function readPngDimensions(filePath: string): { width: number; height: number } | null {
  try {
    const fd = fs.openSync(filePath, 'r');
    try {
      const buf = new Uint8Array(24);
      if (fs.readSync(fd, buf, 0, 24, 0) < 24 || buf[1] !== 0x50 || buf[2] !== 0x4e || buf[3] !== 0x47) return null;
      const beU32 = (o: number) => (buf[o] << 24 | buf[o + 1] << 16 | buf[o + 2] << 8 | buf[o + 3]) >>> 0;
      const width = beU32(16);
      const height = beU32(20);
      return width && height ? { width, height } : null;
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return null;
  }
}

interface GridSession {
  gridBoxes: number[][];
  elementBox: Box;
  scaleX: number;
  scaleY: number;
  screenshotW: number;
  screenshotH: number;
}

interface GridCellStates {
  empty: number[];
  changing: number[];
  loaded: number[];
  selected: number[];
}

/** What detection found: the handle to photograph, the locator to search inside, and which table entry named it. */
export interface Widget {
  el: ElementHandle;
  at: Locator;
  vendor: Vendor;
  role: FrameRole;
}

// A named set, not `=== UNKNOWN`: naming a new vendor would otherwise silently switch off typed-challenge
// detection for MTCaptcha/Yandex/BotDetect and the animated probe for GeeTest/Tencent.
const VENDORS_WITH_BESPOKE_HANDLING: ReadonlySet<Vendor> = new Set<Vendor>([Vendor.HCAPTCHA, Vendor.RECAPTCHA]);

// Long enough to resolve a locator `all()` just returned, short enough that a widget gone in between reads as stale, not hung.
const HANDLE_TIMEOUT_MS = 1000;
/**
 * A typed captcha's text box widens the shot only when it sits by the image: the union may be at most this many
 * times the image's area. A vendor-named box found in the enclosing form can be a whole login form away.
 */
const ANSWER_BOX_MAX_GROWTH = 4;

/**
 * A slider's handle widens the shot only when it sits just outside the picture: the union may be at most this many
 * times the picture's area. Yidun's bar is 40px under a 175px panel (x1.23).
 */
const SLIDER_TRACK_MAX_GROWTH = 2;

/**
 * A typed captcha's image and its text box, photographed and pointed into as one element.
 * The same union carries a slider's handle when the vendor draws its track outside the widget element: Yidun's
 * float layout pops `.yidun_panel` above a separate bar. Every training board shows the bar with its handle, and on
 * the bare panel the pointer had no handle to name, so it dragged the piece (which Yidun ignores) or named the hole.
 *
 * BotDetect's widget element is a 280x50 strip holding only the image; its text box is a sibling. Every training
 * board and every real capture of a typed captcha shows the box under the image, and on the bare strip the pointer
 * read the image as a click puzzle or doubled a glyph. The answer's points are taken in this union's frame, so
 * `boundingBox` is the union everywhere the round reads it; everything else is the element's own.
 */
/** Read off a `withAnswerBox` union: the element it widens. */
export const UNION_OF = Symbol('the element a union widens');

export function withAnswerBox(el: ElementHandle, box: ElementHandle, maxGrowth = ANSWER_BOX_MAX_GROWTH): ElementHandle {
  const union = async () => {
    const a = await el.boundingBox();
    const b = a ? await box.boundingBox() : null;
    if (!a || !b) return a;
    const x0 = Math.min(a.x, b.x), y0 = Math.min(a.y, b.y);
    const x1 = Math.max(a.x + a.width, b.x + b.width), y1 = Math.max(a.y + a.height, b.y + b.height);
    if ((x1 - x0) * (y1 - y0) > maxGrowth * Math.max(a.width * a.height, 1)) return a;
    return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
  };
  return new Proxy(el, {
    get(target, key) {
      if (key === 'boundingBox') return union;
      if (key === UNION_OF) return el;
      const v = Reflect.get(target, key, target);
      return typeof v === 'function' ? v.bind(target) : v;
    },
  });
}

/** Every visible match of `selectors`, in selector order, queried at once. A selector this adapter can't parse is skipped, not fatal. */
const visible = async (scope: Scope, selectors: readonly string[]): Promise<Locator[]> =>
  (await Promise.all(selectors.map((s) => scope.locator(s).filter({ visible: true }).all().catch(() => [])))).flat();
/** The presses in a plan made only of clicks; null for a plan with any other action in it. */
/** Where a click action presses, in whichever form it says so; empty for any other action. */
const clickPoints = (a: any): [number, number][] => {
  if (a?.action !== ActionKind.CLICK) return [];
  const boxes: Corners[] = a.target_bounding_boxes?.length ? a.target_bounding_boxes : [a.target_bounding_box].filter(Boolean);
  return boxes.length ? boxes.map(bboxCenter) : [a.target_coordinates].filter(Boolean).map(([x, y]) => [x, y]);
};
const clickCount = (actions: any[]): number | null => actions.length && actions.every((a) => a?.action === ActionKind.CLICK)
  ? actions.reduce((n, a) => n + (a.target_bounding_boxes?.length ?? 1), 0)
  : null;
const handleOf = (at: Locator): Promise<ElementHandle | null> => at.elementHandle({ timeout: HANDLE_TIMEOUT_MS }).catch(() => null);
const handles = async (ats: Locator[]): Promise<ElementHandle[]> => (await Promise.all(ats.map(handleOf))).filter((h): h is ElementHandle => h !== null);
const frameOf = async (at: Locator): Promise<Frame | null> => (await (await handleOf(at))?.contentFrame().catch(() => null)) ?? null;
/**
 * The frame that holds the photographed board, when it is not the widget's own frame, else null. Proton draws its
 * board, its Next and its pieces a frame below the padded widget frame. Its Verify was looked for in the widget frame,
 * never found, and the dragged answer was never submitted (fixture 0/4 on 2026-11-14).
 */
export const boardFrame = async (element: ElementHandle, frame: Frame | null): Promise<Frame | null> => {
  if (!frame) return null;
  const owner = (await element.ownerFrame?.().catch(() => null)) ?? null;
  if (!owner || owner === frame) return null;
  // Only a frame INSIDE the widget's: the widget's own iframe element lives in the host page, which is no board.
  const below = [...(frame.childFrames?.() ?? [])];
  while (below.length) {
    const f = below.shift()!;
    if (f === owner) return owner;
    below.push(...(f.childFrames?.() ?? []));
  }
  return null;
};
// How many frames deep a widget is looked for. Imperva's block page wrapping hCaptcha's enclave is two; the rest is room
// for a site that frames such a page. Mirrors page_solver.py FRAME_DEPTH.
const FRAME_DEPTH = 4;
/** The scope holds a match of `selector`. A scope that cannot be asked is kept: dropping it could hide a widget. */
const holdsAny = async (scope: Scope, selector: string): Promise<boolean> => {
  try {
    return (await scope.locator(selector).count()) > 0;
  } catch {
    return true;
  }
};
/**
 * Where the host-page selectors are read: the page, then the inside of every VISIBLE frame a widget may sit in, a level
 * at a time, to FRAME_DEPTH levels. A hidden frame is not entered because Playwright judges an element visible within
 * its own document, whatever its frame's visibility. A frame holding nothing of any vendor's is walked through but not
 * kept, so a page of ads costs a count per frame, not every probe per frame.
 */
export const hostScopes = async (page: Page, sel: SelectorTable): Promise<Scope[]> => {
  const scopes: Scope[] = [page];
  let level: Scope[] = [page];
  for (let depth = 0; depth < FRAME_DEPTH && level.length; depth++) {
    const found = (await Promise.all(level.map((scope) => visible(scope, sel.frames)))).flat();
    level = (await Promise.all(found.map(frameOf))).filter((f): f is Frame => f !== null);
    const kept = await Promise.all(level.map((f) => holdsAny(f, sel.markers)));
    scopes.push(...level.filter((_, i) => kept[i]));
  }
  return scopes;
};
const visibleIn = async (scopes: readonly Scope[], selectors: readonly string[]): Promise<Locator[]> =>
  (await Promise.all(scopes.map((scope) => visible(scope, selectors)))).flat();
/** A frame taken from the browser's own list, in the shape of the locator detection would have found it by. */
const listedAt = (el: ElementHandle, frame: Frame): Locator => ({
  locator: (selector) => frame.locator(selector),
  filter: () => listedAt(el, frame),
  all: async () => [listedAt(el, frame)],
  count: async () => 1,
  elementHandle: async () => el,
});
/**
 * Every visible vendor frame the BROWSER lists, wherever the page put it. Cloudflare draws its checkbox in a closed
 * shadow root, which no selector reaches into in an ordinary browser. A frame inside a vendor's own frame is part of
 * that widget, not another one. An adapter that lists no frames finds none. Mirrors page_solver.py _listed_frames.
 */
const listedFrames = async (page: Page, sel: SelectorTable): Promise<Locator[]> => {
  const hosts = sel.vendors.flatMap(([, v]) => v.hosts);
  const vendors = (f: Frame): boolean => hosts.some((h) => (f.url?.() ?? '').includes(h));
  const found = await Promise.all((page.frames?.() ?? []).filter(vendors).map(async (frame) => {
    try {
      const el = await frame.frameElement?.();
      if (!el || !(await el.isVisible())) return null;
      // Each frame around it has to show too: visibility is judged within one document.
      let inside = frame.parentFrame?.() ?? null;
      while (inside?.parentFrame?.()) {
        if (vendors(inside) || !(await (await inside.frameElement?.())?.isVisible())) return null;
        inside = inside.parentFrame();
      }
      return listedAt(el, frame);
    } catch {
      return null;
    }
  }));
  return found.filter((at): at is Locator => at !== null);
};
const answersTo = async (at: Locator, selector: string): Promise<boolean> =>
  (await (await handleOf(at))?.evaluate((el, s) => el.matches(s), selector).catch(() => false)) === true;
/** A frame's own size in CSS px, before any transform. Null for an element that is no frame, or cannot be asked. */
const frameSize = async (at: Locator): Promise<readonly [number, number] | null> => {
  const size = await (await handleOf(at))?.evaluate((el) => (el.tagName === 'IFRAME'
    ? [(el as HTMLElement).offsetWidth, (el as HTMLElement).offsetHeight] : null)).catch(() => null);
  return Array.isArray(size) ? [size[0], size[1]] : null;
};
const hasText = async (el: ElementHandle): Promise<boolean> => !!((await el.textContent().catch(() => null)) ?? '').trim();

const SLIDE_TOLERANCE_PX = 2;
const SLIDE_MAX_CORRECTIONS = 3;
// The nudge that shows the tracker what the handle moves: enough to separate the part from still ground, little
// enough that a piece resting against the board's edge stays on it. Mirrors page_solver.py SLIDE_PROBE_PX.
const SLIDE_PROBE_PX = 8;
// How far short of the end of its track an overshooting handle stays, in CSS px. Mirrors page_solver.py SLIDE_END_MARGIN_PX.
const SLIDE_END_MARGIN_PX = 12;
// A part that moves less than this while the handle travels more than half a probe has reached the end of its track:
// pushing on only carries the pointer away from the handle. Mirrors page_solver.py SLIDE_STALL_PX.
const SLIDE_STALL_PX = 1;
/** How far past travel `s` the pointer may swing and stay clear of the end of the track, in CSS px; undefined for a
 * carried piece, which has no track. Mirrors page_solver.py `_slide_room`. */
export function slideRoom(width: number, handleX: number, s: number | [number, number], k: number): number | undefined {
  if (Array.isArray(s)) return undefined;
  const end = width - 2 * handleX, travel = s / k;
  return end * travel > 0 ? Math.max(0, Math.abs(end) - Math.abs(travel) - SLIDE_END_MARGIN_PX) : 0;
}

const slideOffset = (s: number | [number, number]): [number, number] => (Array.isArray(s) ? [s[0], s[1]] : [s, 0]);
// A band whose background moved less than this (CSS px) did not roll. The first drag after a reload can leave every
// band where it was, so a zero is read twice before it is believed.
const BAND_STILL_PX = 0.5;

/** One read of a `band` strip: how far its picture sits right of where it started (background offset plus box), its rows, and the width its picture repeats at. */
export interface BandRead { x: number; top: number; bottom: number; period: number }

/**
 * How far the band that rolled must roll in all, in CSS px, for the answer's two points to meet; null when no band
 * rolled. The answer names a point on one band and where it belongs on the other. When the point's own band rolls it
 * travels to the target; when the target's band rolls the target travels to the point. A band repeats, so the roll
 * is taken the way the probe showed it going, within one turn of its picture.
 */
export function bandRoll(rest: readonly BandRead[], now: readonly BandRead[], seed: readonly [number, number],
  goal: readonly [number, number]): { band: number; roll: number } | null {
  let band = -1;
  let moved = 0;
  now.forEach((b, i) => {
    const d = b.x - (rest[i]?.x ?? b.x);
    if (Math.abs(d) > Math.abs(moved)) { band = i; moved = d; }
  });
  if (band < 0 || Math.abs(moved) < BAND_STILL_PX) return null;
  const b = now[band];
  const on = (y: number) => y >= b.top && y < b.bottom;
  let roll = on(goal[1]) && !on(seed[1]) ? seed[0] - goal[0] : goal[0] - seed[0];
  if (b.period > 0) {
    roll = ((roll % b.period) + b.period) % b.period;
    if (moved < 0 && roll > 0) roll -= b.period;
  }
  return { band, roll };
}
/** Did the handle travel while the part stayed put? Each side is the travel and the part's point of one look. */
const slideStalled = (before: [number | [number, number], [number, number]], now: [number | [number, number], [number, number]], k: number): boolean => {
  const [ax, ay] = slideOffset(before[0]);
  const [bx, by] = slideOffset(now[0]);
  const moved = Math.hypot(now[1][0] - before[1][0], now[1][1] - before[1][1]);
  return Math.hypot(bx - ax, by - ay) > (SLIDE_PROBE_PX / 2) * k && moved < SLIDE_STALL_PX * k;
};

interface SlideStepRequest {
  first: string; probe: string; current: string; probe_s: number; s: number | [number, number];
  goal: number[]; seed: number[] | null; handle: number[]; bounds: number[]; tol: number;
  history: { s: number | number[]; params: number[] }[];
  /** The board has holes the piece was not cut from: check `goal` against the piece's own picture. */
  decoys?: boolean;
}

interface SlideStepReply {
  pos: [number, number]; params: [number, number, number]; error: number; grabbed: boolean; kind: 'slide' | 'turn';
  next: number | [number, number]; done: boolean; correlation: number;
  /** What to steer by from here on: as asked, or the true hole when the answer was on a decoy. */
  goal?: [number, number]; seed?: [number, number] | null;
  observation: { s: number | number[]; params: number[] };
}

/** What one look at a held widget's fill saw (`fill_tracker.py`); the first look carries only the shot's scale. */
interface FillLook { t: number; edge: number | null; k?: number }

/** An allow-list of what needs nothing: the other direction raises instead of clicking at the origin. */
export function answerNeedsElementBox(actions: ReadonlyArray<{ action?: string }>): boolean {
  return actions.some((a) => a?.action !== ActionKind.DONE);
}

/** The widget moved on under us (hCaptcha swapped rounds, GeeTest closed on accept): re-detect, do not fail. */
export function isStaleHandleError(message: string): boolean {
  return /Timeout .*exceeded|not visible|not attached|detached|bounding box of captcha element/i.test(message);
}

/** A closed target is not a stale handle: retried as one, a dead page was re-detected until the loops ran out. */
export function isClosedTargetError(message: string): boolean {
  return /Target (?:page, context or browser )?(?:has been )?closed|Session closed/i.test(message);
}

/** How often a page that has not drawn its widget yet is looked at again. */
const DETECTION_POLL_MS = 250;
/** How long a widget frame is given to draw the board inside it (`board`) before the frame itself is shot. */
const BOARD_INSIDE_WAIT_MS = 3_000;

// Frame-diff thresholds; two screens of one board differ by ~0.0056, a different board by ~0.77.
const NOT_THIS_BOARD_DIFF = 0.5;
// Tighter than staleFrameDiffThreshold (0.02), which was blind to GeeTest svg; 0.001 is the noise floor.
const MOVED_DURING_INFERENCE_DIFF = 0.002;
// hCaptcha odd-animal showed 38 screens in 4s with no repeat; past DEFAULT_MAX_KEYFRAMES a keyframe answer cannot describe the motion.
const BURST_ANIMATED_SCREENS = 6;
const NOT_THIS_BOARD_POLLS = 3;
// How long a control we hovered, pressed or typed into takes to stop repainting in reaction. A board read inside
// this window is wearing our own feedback, which is not a screen it ever showed by itself.
export const INPUT_SETTLE_MS = 400;
// While a reCAPTCHA tile reloads the hand rests on it, drifting a few pixels every second or two. Reaching for a
// different reloading tile on every 250 ms poll read as a cursor darting about the board.
export const IDLE_DRIFT_EVERY_MS: readonly [number, number] = [1200, 2800];
export const IDLE_DRIFT_PX = 3;
// How much longer than gridLoadTimeoutMs a reCAPTCHA tile that is still painting is waited on.
export const GRID_LOAD_CAP_FACTOR = 3;
// A press-and-hold is released once the widget's picture has stopped changing for this long after its fill
// moved, and at HOLD_MAX_MS whatever it shows. Press & Hold widgets ask for seconds, not tens of seconds.
export const HOLD_SETTLE_MS = 900;
export const HOLD_MAX_MS = 12_000;

/** `viewportSize()` is null on a context launched without one (camoufox), where only the window knows. */
async function viewportOf(page: Page): Promise<ViewportSize> {
  const view = page.viewportSize() ?? await page.evaluate?.(() => ({ width: window.innerWidth, height: window.innerHeight }));
  if (!view) throw new Error('the page reports no viewport size and cannot evaluate one');
  return view;
}

/**
 * Does a viewport capture speak the bounding box's coordinates? Not on a page laid out wider than the device and
 * zoomed out to fit, which is every mobile layout of a desktop page: there the box is in layout pixels and the
 * capture is not.
 */
/** Gecko answers with a number and Chromium/WebKit have no such property. Camoufox spoofs the user agent, not this. */
export const GECKO_JS = "typeof mozInnerScreenX === 'number'";

/**
 * Is this Firefox, whose clipped capture renders the rect offscreen (`drawSnapshot`) and repaints nothing?
 *
 * Chromium is the engine that flashes on a clip, and the reason every other capture is viewport-and-crop. On Firefox
 * the full viewport costs ~420ms to the clip's ~100ms; a still Yidun board took 8 of them, 2.6s of its solve.
 */
async function drawsClipsOffscreen(page: Page): Promise<boolean> {
  try {
    return (await page.evaluate?.(GECKO_JS)) === true;
  } catch {
    return false;
  }
}

async function layoutIsTheViewport(page: Page, view: ViewportSize): Promise<boolean> {
  const frame = await page.evaluate?.(() => ({
    width: window.innerWidth,
    scale: window.visualViewport ? window.visualViewport.scale : 1,
  }));
  if (!frame) throw new Error('the page cannot evaluate its own layout width');
  return Math.abs((frame.scale ?? 1) - 1) < 1e-3 && Math.abs(frame.width - view.width) <= 1;
}

const within = (r: CaptureRect, view: ViewportSize): boolean =>
  r.x >= 0 && r.y >= 0 && r.x + r.width <= view.width && r.y + r.height <= view.height;

/** A point just outside the board, past the edge nearest the pointer, that is still inside the viewport. */
function offBoardPoint(box: Box, at: readonly [number, number], view: ViewportSize): [number, number] | null {
  const [x, y] = at;
  const gap = 24 + Math.random() * 40;
  const right = box.x + box.width;
  const bottom = box.y + box.height;
  const exits: Array<[number, [number, number]]> = [
    [x - box.x, [box.x - gap, y]], [right - x, [right + gap, y]], [y - box.y, [x, box.y - gap]], [bottom - y, [x, bottom + gap]],
  ];
  return exits.sort((a, b) => a[0] - b[0]).map(([, p]) => p)
    .find(([px, py]) => px >= 0 && px < view.width && py >= 0 && py < view.height) ?? null;
}

export const SOLVE_DEFAULTS = {
  maxSolveLoops: 6,
  overallSolveTimeoutMs: 45_000,
  // A page just navigated has often not drawn its widget; solving straight after `domcontentloaded` failed 3/3 on a demo page.
  detectionTimeoutMs: 15_000,
  // 9s holds a 3-screen GeeTest svg cycle at 2.7s a screen; 6s gave up one screen short. videoBudgetMs derives from it on both ports.
  keyframeWaitTimeoutMs: 9_000,
} as const;

/** A hang detector for a burst whose screenshot never returns, sized off the ceiling. */
export function burstHangDeadlineMs(cfg: { videoBurstMaxMs?: number }): number {
  return 3 * (cfg.videoBurstMaxMs ?? 12_000) + 5_000;
}

/** The page's host alone: a path or query can carry a user's own data. */
function hostname(page: { url?: () => string }): string | null {
  try {
    return new URL(page.url?.() ?? '').hostname.toLowerCase() || null;
  } catch {
    return null;
  }
}

export class CaptchaKrakenSolver {
  private config: CaptchaKrakenConfig;
  private videoBudgetMs = 0;
  private videoBudgetGranted = false;
  private human: Humanizer;
  private sel: SelectorTable = DEFAULT_TABLE;
  /** A stylesheet that takes every verdict message out of a photograph, laid out as if it had never been shown. */
  private get feedbackHidden(): string {
    return this.sel.feedback.map((s) => `${s} { display: none !important; }`).join('\n');
  }
  private stepIndex = 0;
  private solveStartMs = 0;
  private cvWorker: ChildProcessWithoutNullStreams | null = null;
  private cvWorkerReady: Promise<boolean> | null = null;
  private cvWorkerSeq = 0;
  private cvWorkerPending: Map<number, { resolve: (v: any) => void; reject: (e: any) => void }> = new Map();
  private cvWorkerBuf = '';
  /** Answers keyed by screenshot hash; a hit means the answer already ran and changed nothing. */
  private solutionCache: Map<string, CliResponse> = new Map();
  /** The other complete plans the pointer returned for this board, best first; a refresh is last. */
  private fallbackPlans: CaptchaAction[][] = [];
  /** The screenshot those plans answered. A different board makes them the wrong answer, not an alternative. */
  private fallbackBoardHash: string | null = null;
  /** True only once THIS board refused the plan at the front. Nothing is pressed speculatively. */
  private fallbackArmed = false;
  /** The click count this board submitted itself at, once a click plan found no Verify; null until then. */
  private submitsAtClicks: number | null = null;
  /** Where our clicks still stand on a board that has not submitted, and the board as it was before the first. */
  private marks: [number, number][] = [];
  private unmarkedBoard: string | null = null;
  private exchangesAtAnswer = 0;
  /** Earlier screens of the same paged puzzle (FunCaptcha), oldest first; the CLI sends them as `--history`. */
  private pointerHistory: string[] = [];
  private repeatedAnswerSeen = false;
  /** This board was answered as a still before its film could prove it one. */
  private filmCutShort = false;
  private knownAnimated = false;
  private animatedProbeDone = false;
  /** The one recording for the animated board on screen, and its answer until the widget refuses it. */
  private animatedPlan: { burstDir: string; response: CliResponse | null } | null = null;
  private keyframeMode: KeyframeMode | null = null;
  private keyframeSteadyScreens = 0;
  private solveDeadlineAt = 0;
  private lastAnswerSig: string | null = null;
  private triedAnswers = new Set<string>();
  private refreshedBoards = new Set<string>();
  private noProgressRounds = 0;
  /** The recording `classifyByRecording` started and left running for the branch below to finish or drop. */
  private pendingBurst: ReturnType<CaptchaKrakenSolver['startKeyframeBurst']> | null = null;
  /**
   * The camera on the animated board in front of us, running across rounds until that board is gone.
   *
   * Distinct from `pendingBurst`, which is the speculative film one round starts and the same round spends.
   * This one outlives a rejected answer on purpose: it is the only thing that can give the next ask a
   * different question to answer, since the answer itself is deterministic at temperature 0.
   */
  private animatedFilm: ReturnType<CaptchaKrakenSolver['startKeyframeBurst']> | null = null;
  private lastBurstFps: number | null = null;
  private actedOnBoard = false;
  /** (page, is Firefox), asked once per page: see drawsClipsOffscreen. */
  private gecko: { page: unknown; clips: boolean } | null = null;
  private submittedOnBoard = false;
  private lastSubmitFrameHash: string | null = null;
  private solveSessionId: string | null = null;
  /** Which vendor and site this solve is for, sent to the hosted API; the site is a hostname only. */
  private solveVendor: Vendor | null = null;
  private solveSite: string | null = null;
  /** The host the widget itself was served from (its iframe's); null for an inline widget. */
  private solveWidgetHost: string | null = null;
  private legacyModelWarned = false;
  private verdicts: VerdictLog | null = null;
  /** False once a self-hosted endpoint has answered 404: it has no outcome route to report to. */
  private outcomeSupported = true;
  private cliCache: { cliRoot: string; py: string } | null = null;
  private loraNameCache: string | null = null;
  budget: PhaseBudget | null = null;
  /** The page being solved: every capture is taken of its viewport. Set by `solve`. */
  private page: Page | null = null;
  /** When our last gesture ended; the board's reaction to it is never read as the board's own motion. */
  private lastInputAt = -Infinity;

  private ph<T>(name: Phase, fn: () => Promise<T>): Promise<T> {
    return this.budget ? this.budget.phase(name, fn) : fn();
  }

  /** A pointer gesture, timed as MOUSE and remembered: see `INPUT_SETTLE_MS`. */
  private gesture<T>(fn: () => Promise<T>): Promise<T> {
    return this.ph(Phase.MOUSE, fn).finally(() => { this.lastInputAt = Date.now(); });
  }

  constructor(config: CaptchaKrakenConfig = {}) {
    this.config = config;
    if (config.customSelectors || config.selectors !== undefined) {
      this.sel = new SelectorTable(config.customSelectors, config.selectors ?? DEFAULT_CONFIG_PATH);
    }
    this.human = resolveHumanizer({ ...config, startingMousePosition: config.startingMousePosition ?? { x: 100, y: 100 } });
  }

  private get lastMousePosition(): Vector {
    return { x: this.human.at[0], y: this.human.at[1] };
  }

  private set lastMousePosition(v: Vector) {
    this.human.at = [v.x, v.y];
  }

  /**
   * Every capture the driver takes: the whole viewport, cropped here to the element.
   *
   * Never a clipped capture on Chromium. An element screenshot, or any `clip`, makes a headed Chromium repaint the
   * page at the clip's size for that frame, which the user watches as the page flashing and jumping; a viewport
   * capture repaints nothing, and measured twice as fast. Firefox is the exception: it draws a clip offscreen, and
   * there the clip is four times faster than the viewport (see drawsClipsOffscreen). `disabled` freezes CSS animation, which once sliced GeeTest svg to
   * a static clip; callers filming motion pass `allow`.
   */
  /** `scale: 'css'` is one pixel per CSS pixel: the slide loop's, since a phone's device-pixel frame is ~7x the pixels to track. */
  private async shot(el: ElementHandle, p: string, timeout = 2500, animations: 'disabled' | 'allow' = 'disabled', style?: string,
    scale: 'css' | 'device' = 'device'): Promise<void> {
    const page = this.page as Page;
    const view = await viewportOf(page);
    const rect = (await layoutIsTheViewport(page, view)) ? await this.rectInView(el, view) : null;
    // Device scale is Playwright's default, so only the slide loop's css changes the call.
    const css = scale === 'css' ? { scale } : {};
    if (!rect) {
      // Bigger than the viewport, or a zoomed-out mobile layout: no viewport capture holds it in its own
      // coordinates, so the element photographs itself.
      if (!(await this.shotUnion(el, p, timeout, animations, style, css))) await el.screenshot({ path: p, timeout, animations, style, ...css });
      return;
    }
    if (this.gecko?.page !== page) this.gecko = { page, clips: await drawsClipsOffscreen(page) };
    if (this.gecko.clips) {
      fs.writeFileSync(p, await page.screenshot({ timeout, animations, style, ...css, clip: { ...rect } }));
      return;
    }
    fs.writeFileSync(p, cropPng(await page.screenshot({ timeout, animations, style, ...css }), rect, view.width));
  }

  /**
   * A union that must photograph itself, clipped out of a full-page capture in document coordinates (what an element's
   * own screenshot does for itself); false for anything else. The element alone photographed only itself, so on a
   * phone Yidun's 请依次点击 bar was cut off its panel and the pointer, shown no order, gave the same wrong clicks
   * every round (Tier 3 mobile 0/4, mouse 4/4 on the same boards).
   */
  private async shotUnion(el: ElementHandle, p: string, timeout: number, animations: 'disabled' | 'allow', style: string | undefined,
    css: { scale?: 'css' }): Promise<boolean> {
    const own = (el as any)[UNION_OF] as ElementHandle | undefined;
    const page = this.page as Page;
    if (!own || !page.evaluate) return false;
    const a = await own.boundingBox();
    let box = await el.boundingBox();
    if (!a || !box || (box.x === a.x && box.y === a.y && box.width === a.width && box.height === a.height)) return false;
    await own.scrollIntoViewIfNeeded({ timeout });
    box = (await el.boundingBox()) ?? box;
    const [sx, sy] = await page.evaluate<number[]>('[window.scrollX, window.scrollY]');
    const clip = { x: box.x + sx, y: box.y + sy, width: box.width, height: box.height };
    fs.writeFileSync(p, await page.screenshot({ timeout, animations, style, ...css, fullPage: true, clip }));
    return true;
  }

  private async rectOf(el: ElementHandle): Promise<CaptureRect> {
    const box = await el.boundingBox();
    const rect = box ? enclosingRect(box) : null;
    if (!rect || rect.width <= 0 || rect.height <= 0) throw new Error('the element is not visible: it has no bounding box to photograph');
    return rect;
  }

  /** Where the element sits in the viewport, scrolled in when it is merely off screen; null when it cannot fit. */
  private async rectInView(el: ElementHandle, view: ViewportSize): Promise<CaptureRect | null> {
    let rect = await this.rectOf(el);
    if (rect.width > view.width || rect.height > view.height) return null;
    if (!within(rect, view)) {
      await el.scrollIntoViewIfNeeded({ timeout: 2000 });
      rect = await this.rectOf(el);
    }
    return within(rect, view) ? rect : null;
  }

  /**
   * Take the pointer off the board and let our own feedback fade before the board is judged still or animated.
   *
   * A hovered or pressed control repaints, and a board wearing our highlight read as motion: a still board was
   * filmed as animated because of the Verify button under the cursor.
   */
  private async stepOffTheBoard(page: Page, el: ElementHandle): Promise<void> {
    // Only a board we pointed at wears our feedback. One the vendor dealt under a resting pointer has nothing of
    // ours to fade, and stepping off it cost every round its own gesture and settle window.
    if (!this.actedOnBoard) return;
    const box = await el.boundingBox();
    const [x, y] = this.human.at;
    if (box && this.human.hovers && x >= box.x && x <= box.x + box.width && y >= box.y && y <= box.y + box.height) {
      const spot = offBoardPoint(box, [x, y], await viewportOf(page));
      if (spot) await this.performSmoothMove(page, ...spot);
    }
    await delay(this.lastInputAt + INPUT_SETTLE_MS - Date.now());
  }

  async solve(page: Page): Promise<SolveResult | void> {
    // One session id per solve groups its inference rounds into one billable attempt.
    this.solveSessionId = randomUUID();
    this.page = page;
    this.solveVendor = null;
    this.solveSite = hostname(page);
    this.solveWidgetHost = null;
    this.budget = new PhaseBudget();
    this.verdicts = null;
    let solvedForReport = false;
    await this.wakeLocalServer();
    try {
      const result = await this.solveImpl(page);
      if (result) result.phases = this.budget.toObject();
      solvedForReport = result?.isSolved === true;
      return result;
    } finally {
      if (timingsEnabled()) console.error(this.budget!.report());
      // The camera outlives a round by design, so it has to be ended by the thing that outlives the solve.
      await this.stopAnimatedFilm();
      this.dropPointerHistory();
      this.teardownCvWorker();
      this.cvWorkerReady = null;
      // Set by solveImpl, which the narrowing from the reset above cannot see.
      const verdicts = this.verdicts as VerdictLog | null;
      await verdicts?.close();
      // The vendor's own verdict when it was readable; the DOM's done-signal only when it was not.
      const said = verdicts?.decisive() ?? null;
      void this.reportOutcome(this.solveSessionId, said === null ? solvedForReport : said === Verdict.ACCEPTED);
      this.solveSessionId = null;
    }
  }

  /** Tell the hosted API whether the widget accepted, through the CLI. The solve never awaits it; the promise is for callers that must know it finished. */
  private reportOutcome(sessionId: string | null, solved: boolean): Promise<void> {
    // The opt-out is honoured here too: otherwise every solve spawns a process just to be told 404 by a local vLLM.
    if (!sessionId || !this.outcomeSupported || process.env.CAPTCHA_REPORT_OUTCOME === '0') return Promise.resolve();
    return new Promise<void>((resolve) => {
      try {
        const { cliRoot, py } = this.resolveCli();
        const child = spawn(py, ['-m', 'captchakraken.cli', 'report-outcome', sessionId, solved ? Outcome.SOLVED : Outcome.FAILED],
          { cwd: cliRoot, env: solveEnv(cliEnv(cliRoot, this.routingEnv()), this.apiKey), stdio: ['ignore', 'pipe', 'pipe'] });
        let stdout = '';
        child.stdout.on('data', (chunk: Buffer) => { stdout += chunk.toString(); });
        // The engine words its own warnings; a hosted refusal must be as visible here as it is from Python.
        child.stderr.on('data', (chunk: Buffer) => process.stderr.write(chunk));
        child.on('error', () => resolve());
        child.on('close', () => {
          try {
            if (JSON.parse(stdout.trim()).supported === false) this.outcomeSupported = false;
          } catch { /* nothing parseable to learn from */ }
          resolve();
        });
        // Never holds the process open: the solve's result is already decided.
        child.unref();
        [child.stdout, child.stderr].forEach((stream) => (stream as unknown as { unref?: () => void }).unref?.());
      } catch {
        resolve();   // a missing engine is loud everywhere else
      }
    });
  }

  /** Solve captchas on `page` as they appear, until `stop()`. Injects nothing into the page. */
  watch(page: Page, options: WatchOptions = {}): CaptchaWatcher {
    return watchPage(this, page, options);
  }

  /**
   * Give up only when the vendor refuses to serve us, or when every one of `maxSolveLoops` has been spent. Any other
   * failed round — a stale handle, an unusable or repeated answer, a board that would not film — counts one loop,
   * pauses, and goes again.
   */
  private async solveImpl(page: Page): Promise<SolveResult | void> {
    const cfg = this.config;
    const maxSolveLoops = cfg.maxSolveLoops ?? SOLVE_DEFAULTS.maxSolveLoops;
    const overallSolveTimeoutMs = cfg.overallSolveTimeoutMs ?? SOLVE_DEFAULTS.overallSolveTimeoutMs;
    const detectionTimeoutMs = cfg.detectionTimeoutMs ?? SOLVE_DEFAULTS.detectionTimeoutMs;
    let start = Date.now();
    const cumulativeTokenUsage: TokenUsage[] = [];
    this.stepIndex = 0;
    this.solveStartMs = start;
    await this.human.reset(page);
    await this.stopAnimatedFilm();
    this.resetSolveState();
    const verdicts = this.verdicts = new VerdictLog(page);
    const done = (): SolveResult => ({ isSolved: true, finalMousePosition: this.lastMousePosition,
      tokenUsage: aggregateTokenUsage(cumulativeTokenUsage), verdicts: [...verdicts.verdicts] });
    const blocked = (how: string) => new Error(`The vendor refused to serve this client (${how}); no further round can succeed.`);
    let lastFailure: { message: string; unsupported: boolean } | null = null;
    // Count the loop. Only a widget caught mid-transition is worth waiting out; a refused or repeated answer changed
    // nothing on the page, and pausing after it only spends the solve's budget.
    const again = async (message: string, { unsupported = false, inTransition = false } = {}) => {
      lastFailure = { message, unsupported };
      console.log(`${message}; counting this loop and going again.`);
      if (inTransition) await delay(cfg.staleElementBackoffMs ?? 900);
    };

    let pendingRetryMode: RetryMode | null = null;
    let hasInteracted = false;

    // Whether the vendor has taken an answer, and the widget still up if it has not. Asked before every round and
    // once after the last: a round that failed says nothing about the board, and the last one has no next round to read it.
    const answerTaken = async (): Promise<{ taken: boolean; widget: Widget | null }> => {
      const said = await this.vendorVerdict();
      if (said === Verdict.ACCEPTED) {
        console.log('[verdict] the vendor accepted the answer; finishing.');
        return { taken: true, widget: null };
      }
      if (said === Verdict.BLOCKED) throw blocked('its server answered 429');
      if (hasInteracted && await this.isCaptchaSolved(page)) {
        console.log('Vendor reports solved; returning without another detect pass.');
        return { taken: true, widget: null };
      }
      const widget = await this.ph(Phase.DETECT, () => this.detectCaptcha(page));
      // A widget that vanished right after the vendor refused the answer was not solved.
      if (!widget && hasInteracted && verdicts.decisive() !== Verdict.REJECTED) {
        console.log('No supported captcha found (post-interaction); considering solved.');
        return { taken: true, widget: null };
      }
      return { taken: false, widget };
    };

    for (let attempt = 1; attempt <= maxSolveLoops; attempt++) {
      const budgetMs = overallSolveTimeoutMs + this.videoBudgetMs;
      this.solveDeadlineAt = start + budgetMs;
      if (Date.now() - start > budgetMs) {
        throw new Error(`Captcha solve timed out after ${budgetMs}ms (attempt ${attempt}/${maxSolveLoops})`
          + (this.videoBudgetMs ? `, including ${this.videoBudgetMs}ms granted for recording an animated challenge` : '') + '.');
      }
      const state = await answerTaken();
      if (state.taken) return done();
      let widget = state.widget;
      if (!widget) {
        const waitedFrom = Date.now();
        widget = await this.ph(Phase.DETECT, () => this.awaitWidget(page, detectionTimeoutMs));
        // The budget is for solving; the page drawing its widget is not charged to it.
        start += Date.now() - waitedFrom;
        this.solveDeadlineAt = start + budgetMs;
        if (!widget) {
          if (await this.isCaptchaSolved(page)) {
            console.log('Captcha already satisfied; nothing to solve.');
            return done();
          }
          if (hasInteracted) throw new Error(`The vendor rejected the last answer and its widget did not come back within ${detectionTimeoutMs}ms.`);
          throw new Error(await this.noWidgetMessage(page, detectionTimeoutMs));
        }
      }

      console.log(`\n--- Captcha Solve Loop ${attempt}/${maxSolveLoops} ---`);
      const retryModeThisLoop = pendingRetryMode;
      pendingRetryMode = null;

      let didInteract: boolean;
      let tokenUsage: TokenUsage[];
      try {
        ({ didInteract, tokenUsage } = await this.solveSingle(page, widget, attempt, retryModeThisLoop));
      } catch (e: any) {
        const emsg = String((e && (e as any).message) || e);
        if (e?.unsupported) {
          // The model had nothing usable for this board. The next round re-asks, often of a board the vendor has replaced.
          await again(`Cannot solve this kind of captcha — ${emsg}`, { unsupported: true });
          continue;
        }
        if (e?.animated) {
          if (cfg.videoSolveEnabled === false) throw new Error(`Animated challenge could not be solved: ${emsg}`);
          // A widget that will not screenshot is usually one that is closing, because the answer was accepted: measured, a
          // vendor that deals several boards lost four attempts to exactly this, each after its first board came back graded solved.
          if (hasInteracted && await this.isCaptchaSolved(page)) {
            console.log('nothing left to film because the board was accepted; finishing.');
            return done();
          }
          await again(emsg, { inTransition: true });
          continue;
        }
        const closed = isClosedTargetError(emsg);
        if (!closed && !isStaleHandleError(emsg)) throw e;
        // The handle most often went stale because the answer was accepted.
        if (hasInteracted && await this.isCaptchaSolved(page).catch(() => false)) {
          console.log('Vendor reports solved; finishing.');
          return done();
        }
        if (closed) {
          throw new Error('The page, context or browser closed mid-solve' + (hasInteracted
            ? ', after the answer had been submitted but before the vendor\'s verdict could be read — the solve may in fact have succeeded.'
            : '.'));
        }
        await again(`the challenge handle went stale (${emsg.split('\n')[0]})`, { inTransition: true });
        continue;
      }
      hasInteracted = hasInteracted || didInteract;
      cumulativeTokenUsage.push(...tokenUsage);

      // One polled wait per round, not a flat sleep: the sleep observed nothing and cost 1200-1500ms a round, and
      // hCaptcha keeps its iframe visible ~2s while verifying, which read as a fresh puzzle and burned ~18s. A round that
      // performed nothing gave the page nothing to react to, so it looks once and goes on: waiting there cost every
      // refused or repeated answer the full window.
      //
      // A request the page sent after the answer began, and that nothing has answered, is the judgement still on
      // its way. The window does not close on it: the round holds until it is answered, for no longer than
      // `postSubmitChangeTimeoutMs`, and every answer gets a full window from when it lands, because the widget
      // has only now heard it: one that landed just before the window closed left the widget no time to go, and
      // the next round clicked a board already accepted. Starting the next round instead re-pressed a selection the
      // vendor was still judging, which unselects it.
      const settleMs = didInteract ? (cfg.postSolveOutcomeTimeoutMs ?? 1000) : 0;
      let deadline = Date.now() + settleMs;
      const ceiling = deadline + (cfg.postSubmitChangeTimeoutMs ?? 4000);
      let held = false;
      let replies = verdicts.replies;
      const verdictT0 = Date.now();
      let solved = false;
      let roundSaid: Verdict | null = null;
      let widgetGone = 0;
      let looked = false;
      while (!looked || held || Date.now() < deadline) {
        looked = true;
        roundSaid = (await this.vendorVerdict()) ?? roundSaid;
        if (roundSaid === Verdict.ACCEPTED || roundSaid === Verdict.BLOCKED) { solved = roundSaid === Verdict.ACCEPTED; break; }
        if (await this.isCaptchaSolved(page)) { solved = true; break; }
        widgetGone = roundSaid !== Verdict.REJECTED && !(await this.detectCaptcha(page)) ? widgetGone + 1 : 0;
        if (widgetGone >= 2) { solved = true; break; }
        if (await this.isChallengeFreshlyRendered(page)) {
          this.actedOnBoard = false;
          this.submittedOnBoard = false;
          // ONE FILM, ONE BOARD — enforced where the board actually changes. The recorded answer
          // describes the board it was cut from, so replaying it here presses that board's
          // coordinates onto this one: live, a keyframe answer from an earlier board landed on
          // hCaptcha's reference photo and then pressed Skip, six rounds running.
          await this.stopAnimatedFilm();
          this.knownAnimated = false;
          this.fallbackPlans = [];
          this.fallbackBoardHash = null;
          this.fallbackArmed = false;
          this.submitsAtClicks = null;
          this.marks = [];
          this.dropPointerHistory();
          // Its own second look, but only once IT fails: what armed it was evidence about the previous board,
          // and left set it filmed every still board after a solve's first miss.
          this.repeatedAnswerSeen = false;
          this.filmCutShort = false;
          this.animatedProbeDone = false;
          break;
        }
        await delay(cfg.postSolveOutcomePollMs ?? 75);
        // Asked again here, not only before the look: a look takes long enough for the page to send its request,
        // or to get its answer, while it runs.
        if (didInteract && verdicts.replies !== replies && Date.now() < ceiling) {
          deadline = Date.now() + settleMs;
          replies = verdicts.replies;
        }
        held = didInteract && verdicts.awaitingReply && deadline <= Date.now() && Date.now() < ceiling;
      }
      this.budget?.add(didInteract ? Phase.AWAIT_VERDICT : Phase.POST_SUBMIT_DELAY, Date.now() - verdictT0);
      if (solved) {
        console.log(`[verdict] success signal arrived after ${Date.now() - verdictT0}ms`);
        return done();
      }
      if (roundSaid === Verdict.BLOCKED) throw blocked('its server answered 429');
      if (await this.isBlocked(page)) throw blocked('it is showing its try-again-later screen');
      if (roundSaid === Verdict.REJECTED) {
        console.log(`[verdict] the vendor rejected the answer after ${Date.now() - verdictT0}ms`);
        // Only a refusal earns the server's next plan. Without it a board that merely repainted would have
        // the previous board's plan pressed onto it.
        this.fallbackArmed = true;
      }

      // Only "select all matching images" means tiles were missed; "please try again" is a wrong answer and
      // deals a new board, which is asked fresh.
      if ((await this.bannerKind(page)) === RecaptchaBanner.SELECT_MORE) {
        console.log('reCAPTCHA under-selection error; the next round asks for the missed tiles.');
        pendingRetryMode = RetryMode.MISSED_TILES;
      }

      if (roundSaid !== Verdict.REJECTED && !(await this.detectCaptcha(page))) return done();
      if (this.noProgressRounds) {
        const stuck = `No progress: the model returned the same answer ${this.noProgressRounds + 1} times running`;
        // A repeat pressed nothing, so a further round is only worth its 3-7s if it can do something else.
        if (this.noProgressRounds >= (cfg.maxNoProgressRounds ?? 2) || !this.anotherMoveLeft(pendingRetryMode)) {
          throw new Error(`${stuck}.`);
        }
        await again(stuck);
      } else if (!didInteract) {
        // An answer with nothing to execute is not proof the page is stuck; on an animated board it is what a still
        // expert returns when the board is not a still, so the next round takes a second look.
        if (cfg.videoSolveEnabled !== false) this.repeatedAnswerSeen = true;   // what arms the second look
        await again('The solver performed no interactions this round');
      } else {
        lastFailure = null;
      }
    }

    if ((await answerTaken()).taken) return done();
    const last = lastFailure as { message: string; unsupported: boolean } | null;
    const usage = ` Total usage: ${JSON.stringify(aggregateTokenUsage(cumulativeTokenUsage))}`;
    if (last?.unsupported) throw new Error(`${last.message} (after ${maxSolveLoops} solve loops).${usage}`);
    throw new Error(`Captcha still detected after ${maxSolveLoops} solve loops${last ? `; the last failed round: ${last.message}` : ''}.${usage}`);
  }

  /** What the vendor's server said since the last look: BLOCKED outranks everything, else the latest answer. */
  private async vendorVerdict(): Promise<Verdict | null> {
    const fresh = (await this.verdicts?.fresh() ?? []).map((v) => v.verdict).filter((v) => v !== Verdict.NEW_CHALLENGE);
    return fresh.includes(Verdict.BLOCKED) ? Verdict.BLOCKED : fresh[fresh.length - 1] ?? null;
  }

  /**
   * A page that has not drawn its widget yet is looked at again until `detectionTimeoutMs`. Solving straight after
   * `domcontentloaded` failed 3/3 on a demo page whose frames arrived a moment later.
   */
  private async awaitWidget(page: Page, timeoutMs: number): Promise<Widget | null> {
    const started = Date.now();
    let widget: Widget | null = null;
    while (!widget && Date.now() - started < timeoutMs && !(await this.isCaptchaSolved(page))) {
      await delay(DETECTION_POLL_MS);
      widget = await this.detectCaptcha(page);
    }
    return widget;
  }

  /** The vendor showing its refusal screen: rate-limited or flagged, with no board to answer. */
  private async isBlocked(page: Page): Promise<boolean> {
    try {
      const probes = this.sel.widgetProbes.filter((p) => p.role === FrameRole.CHALLENGE && this.sel.selectors[p.vendor].blocked);
      const scopes = await hostScopes(page, this.sel);
      const shown = await Promise.all(probes.map(async (p) => {
        const [at] = await visibleIn(scopes, [p.selector]);
        const frame = at && await frameOf(at);
        return !!frame && (await Promise.all((this.sel.selectors[p.vendor].blocked ?? []).map((sel) => this.visibleWithText(frame, sel)))).some(Boolean);
      }));
      return shown.some(Boolean);
    } catch {
      return false;
    }
  }

  /** The env the engine reads its routing headers from: session, and the vendor and site once they are known. */
  /** This solver's endpoint and key: two solvers in one process may talk to different servers. */
  private get baseUrl(): string | undefined {
    return this.config.baseUrl ?? process.env.VLLM_BASE_URL;
  }

  private get apiKey(): string | undefined {
    return this.config.apiKey ?? process.env.CAPTCHA_KRAKEN_API_KEY ?? process.env.VLLM_API_KEY;
  }

  private routingEnv(): NodeJS.ProcessEnv {
    return {
      ...(this.config.baseUrl ? { VLLM_BASE_URL: this.config.baseUrl } : {}),
      ...(this.solveSessionId ? { CAPTCHA_KRAKEN_SESSION: this.solveSessionId } : {}),
      ...(this.solveVendor ? { CAPTCHA_KRAKEN_VENDOR: this.solveVendor } : {}),
      ...(this.solveSite ? { CAPTCHA_KRAKEN_SITE: this.solveSite } : {}),
      ...(this.solveWidgetHost ? { CAPTCHA_KRAKEN_WIDGET_HOST: this.solveWidgetHost } : {}),
      // This driver warns about a legacy model name itself, once; the engine it starts per round stays quiet.
      CAPTCHA_KRAKEN_MODEL_WARNING: '0',
    };
  }

  /** Fire the optional onStep observer with a fresh screenshot; best-effort, never fails the solve. */
  private async emitStep(captchaElement: ElementHandle, stage: SolveStage, label: string,
                         puzzleSource: Vendor, frameRole: FrameRole,
                         attempt: number, meta?: Record<string, any>): Promise<void> {
    const cb = this.config.onStep;
    if (!cb) return;
    this.stepIndex++;
    let screenshotPath: string | null = tmp(`step_${this.stepIndex}`);
    try {
      await this.shot(captchaElement, screenshotPath, this.config.stepScreenshotTimeoutMs ?? 2000);
    } catch {
      screenshotPath = null;
    }
    try {
      await cb({ index: this.stepIndex, stage, label, screenshotPath, puzzleSource, frameRole, attempt,
        elapsedMs: this.solveStartMs ? Date.now() - this.solveStartMs : 0, meta });
    } catch (e: any) {
      log(`onStep callback threw (ignored): ${e?.message ?? e}`);
    }
  }

  private async solveSingle(page: Page, widget: Widget, attempt: number, retryMode: RetryMode | null = null): Promise<{ didInteract: boolean, tokenUsage: TokenUsage[] }> {
    const cfg = this.config;
    const { vendor: puzzleSource, role: frameRole } = widget;
    let captchaElement = widget.el;
    this.solveVendor = puzzleSource;
    const frame = await captchaElement.contentFrame();
    this.solveWidgetHost = frame ? hostname(frame) : null;
    let scope: Scope = frame ?? widget.at;

    if (frameRole === FrameRole.CHECKBOX) {
      this.verdicts?.beginAnswer();
      await this.clickCheckbox(page, widget, frame);
      return { didInteract: true, tokenUsage: [] };
    }

    if (frame && frameRole === FrameRole.CHALLENGE && this.sel.selectors[puzzleSource].images) {
      if (this.lastSubmitFrameHash) {
        await this.ph(Phase.AWAIT_NEXT_ROUND, () => this.waitForChangeSince(captchaElement, this.lastSubmitFrameHash as string));
        this.lastSubmitFrameHash = null;
      }
      await this.ph(Phase.BOARD_IMAGES, () => this.waitForBoardImages(frame, this.sel.selectors[puzzleSource]));
    }

    // THE TWO QUESTIONS BELOW ARE PUT TO A PAINTED BOARD. Which expert answers the round is read out of the
    // DOM and whether the board cycles is read off its motion, and a widget that has not drawn yet has no
    // text box to find and no motion but its own arrival.
    //
    // A reCAPTCHA board is asked NEITHER — it is never typed and never filmed — and it waits for its board
    // at the grid gate below, on the cells themselves. Waiting here as well put 0.8-1.8s in front of that
    // gate on every dynamic round, on the family with the tightest per-board budget.
    const painted = puzzleSource === Vendor.RECAPTCHA ? null
      : await this.ph(Phase.BOARD_PAINT, () => this.waitForBoardPainted(captchaElement));

    const framed = await this.framed(widget, frame, scope);
    captchaElement = framed.element;
    scope = (await boardFrame(captchaElement, frame)) ?? scope;
    const textMode = framed.answerBox !== null;

    // A reCAPTCHA board is read by its grid below, not filmed.
    const filmable = puzzleSource !== Vendor.RECAPTCHA && !textMode;
    if (filmable && !this.knownAnimated) await this.stepOffTheBoard(page, captchaElement);
    // What the vendor's network said about this board (verdicts.ts MOTION_SIGNALS); null films it to find out.
    const dealtMotion = filmable && this.verdicts ? await this.verdicts.boardMotion(puzzleSource) : null;
    let isAnimated = false;
    if (filmable && cfg.videoSolveEnabled === false) {
      if (dealtMotion === true
        || await this.ph(Phase.SETTLE, () => this.waitForElementSettled(captchaElement)) === SettleVerdict.ANIMATED) {
        const e: any = new Error('ANIMATED_CHALLENGE: the challenge never settles and videoSolveEnabled is off.');
        e.animated = true;
        throw e;
      }
    } else if (filmable && dealtMotion === true && !this.knownAnimated) {
      // The vendor dealt this board as a video: waiting for it to settle would only wait out a cycle.
      console.log('[animated] the vendor dealt this board as a video — filming it');
      await this.releasePendingBurst();
      isAnimated = this.knownAnimated = true;
    } else if (filmable) {
      isAnimated = await this.classifyByRecording(captchaElement) === SettleVerdict.ANIMATED;
    }
    // hCaptcha keeps its challenge iframe visible ~2s after the final submit; read as a fresh puzzle it burned ~18s.
    if (frameRole === FrameRole.CHALLENGE && await this.isCaptchaSolved(page)) {
      console.log('[captchakraken] solved while waiting for the next round; skipping inference.');
      await this.releasePendingBurst();
      return { didInteract: false, tokenUsage: [] };
    }

    // 'settled' is not proof of static: a repeated answer buys ONE recording to find out, and the clip that
    // recording brings back is what decides — `knownAnimated` is set from it below, not from here.
    let probing = false;
    if (!isAnimated && this.knownAnimated) isAnimated = true;
    else if (!isAnimated && this.shouldRetryAsAnimated(puzzleSource)) {
      console.log('[animated] a second look at a board that did not solve as a still — recording it');
      this.animatedProbeDone = true;
      isAnimated = probing = true;
    }

    let establishedGridSize: number | null = null;
    // The challenge frame only: on the anchor this wasted an 8s grid-load timeout.
    if (puzzleSource === Vendor.RECAPTCHA && frameRole === FrameRole.CHALLENGE) {
      await this.ph(Phase.GRID_LOAD, () => this.waitForGridCellsLoaded(captchaElement));
      const grid = await this.getGridBoxes(captchaElement);
      if (grid && grid.size === 3) {
        const elementBox = await captchaElement.boundingBox();
        if (elementBox) {
          await this.releasePendingBurst();
          return this.solveRecaptchaGrid(page, captchaElement, attempt, retryMode, grid, elementBox);
        }
      }
      establishedGridSize = grid?.size ?? null;
    }

    // The board a reCAPTCHA round photographs, for the rounds that do not take the grid path above.
    if (puzzleSource === Vendor.RECAPTCHA) {
      await this.ph(Phase.BOARD_PAINT, () => this.waitForBoardPainted(captchaElement));
    }

    // The classifier watched a board that had already painted, so its last frame is that board at rest —
    // unless it never painted at all, where a fresh photograph is the better chance of catching one.
    const screenshotPath = tmp('captcha');
    const settledFrame = (isAnimated || painted?.verdict !== PaintVerdict.PAINTED)
      ? null : (this.pendingBurst?.stableFrame() ?? null);
    const filmed = !!settledFrame && fs.existsSync(settledFrame);
    if (filmed) {
      fs.copyFileSync(settledFrame!, screenshotPath);
    } else {
      await this.ph(Phase.SCREENSHOT, () => this.shot(captchaElement, screenshotPath, cfg.elementScreenshotTimeoutMs ?? 8000));
    }
    const boardHash = await this.boardHash(captchaElement);
    // A refresh that brought the same picture back has replaced nothing, and every plan has been spent on it.
    if (this.refreshedBoards.has(boardHash)) throw new Error('No progress: the board came back unchanged after a refresh.');
    if (this.stepIndex === 0) {
      await this.emitStep(captchaElement, SolveStage.INITIAL, 'initial (pre-action)', puzzleSource, frameRole, attempt,
        establishedGridSize ? { gridSize: establishedGridSize } : undefined);
    }

    let performedAction = false;
    let slid = false;
    let answered = false;
    let typed = false;
    let allTokenUsage: TokenUsage[] = [];
    let burstDir: string | null = null;

    try {
      let response: CliResponse | null = null;
      let fromFallback = false;
      if (this.fallbackPlans.length) {
        if (this.fallbackArmed && this.fallbackBoardHash === boardHash) {
          response = { actions: this.fallbackPlans.shift()!, token_usage: [] };
          fromFallback = true;
        } else {
          // The board that refused the first plan is not this one, or the last round did not refuse it.
          this.fallbackPlans = [];
          this.fallbackBoardHash = null;
          this.fallbackArmed = false;
        }
      }
      const ask = (imagePath: string) => this.getSolution(imagePath, puzzleSource, retryMode, textMode);
      const askAnimated = () => this.ph(Phase.INFERENCE, () => this.withIdleWander(page, captchaElement, () => this.getAnimatedSolution(burstDir as string)));
      if (isAnimated && !response) {
        // The camera was paused while the last answer was performed; from here the board is its own again.
        this.animatedFilm?.resume();
        if (this.animatedPlan?.response) {
          burstDir = this.animatedPlan.burstDir;
          response = this.animatedPlan.response;
          console.log('[animated] reusing the recorded answer — same board, same screens');
        } else if (this.animatedPlan) {
          // Drop the ANSWER, keep the FRAMES — and the frames have grown. The camera did not stop when the
          // last answer was sent, so re-slicing now covers a round more of the board than the ask that was
          // refused. Re-asking the SAME frames would put the same question up and get the same answer back,
          // which is the loop this invariant exists to break.
          //
          // But it has to be the SAME BOARD. The wait below is what decides: it ends the moment a screen
          // from before our answer comes back — usually one frame — and otherwise runs until the board that
          // IS there has shown itself, and the slice is cut to that. Skipping it re-asked over a film that
          // held nothing of the current board at all.
          const film = this.animatedFilm;
          let grown: { dir: string; moved: boolean } | null = null;
          if (film) {
            await this.ph(Phase.BURST, () => film.settledOrCycled());
            grown = await film.snapshot();
          }
          if (grown) rmdir(this.animatedPlan.burstDir);
          burstDir = grown?.dir ?? this.animatedPlan.burstDir;
          console.log(grown
            ? '[animated] the last answer was refused — re-asking on the film as it stands now'
            : '[animated] the last answer was refused — re-asking on the frames already recorded');
          response = await askAnimated();
          this.animatedPlan = { burstDir, response };
        } else {
          const rec = this.animatedFilm ?? this.pendingBurst ?? this.startKeyframeBurst(captchaElement, true);
          this.pendingBurst = null;
          // First slice of a board waits for it to show a cycle or settle; a later one does not, because the
          // camera has been running through the whole previous round and already holds more than that.
          const first = this.animatedFilm !== rec;
          if (first) await this.ph(Phase.BURST, () => rec.settledOrCycled());
          const film = await rec.snapshot();
          if (probing) this.knownAnimated = film.moved;
          if (!probing || film.moved) {
            this.animatedFilm = rec;
            burstDir = film.dir;
            response = await askAnimated();
            this.animatedPlan = { burstDir, response };
          } else {
            // The clip answers the question the probe asked: a board that never moved is a still, and the
            // video expert can only answer a still with a frame number the widget will not take.
            console.log('[animated] the recording shows a still board; solving it as a still');
            const rested = rec.stableFrame();
            if (rested && fs.existsSync(rested)) fs.copyFileSync(rested, screenshotPath);
            rmdir(film.dir);
            if (this.animatedFilm === rec) this.animatedFilm = null;
            await rec.abandon();
            isAnimated = false;
          }
        }
      }
      if (!response && this.shouldSpeculate(puzzleSource, textMode, dealtMotion)) {
        // Ask the still and film at once. No idle wander: a moving cursor reads as new screens.
        const rec = this.pendingBurst ?? this.startKeyframeBurst(captchaElement);
        this.pendingBurst = null;
        let still: CliResponse | null = null;
        let stillError: unknown = null;
        try {
          still = await this.ph(Phase.INFERENCE, () => this.solveFrameFreshnessGuarded(captchaElement, screenshotPath, ask, { recordingInFlight: true }));
        } catch (e) {
          stillError = e;
        }
        // The film is a check beside the ask, not a step after it: a board that has not moved by now is answered
        // now, and one that moves later is filmed when the answer fails.
        // A photo that is not a frame of the film may show a screen the film never saw.
        const photoIsOld = still !== null && !filmed && rec.heldStill()
          && await this.captchaFrameChangedSince(captchaElement, screenshotPath, cfg.staleFrameDiffThreshold ?? 0.02);
        this.filmCutShort = still !== null && !photoIsOld && rec.heldStill();
        const cycling = !this.filmCutShort && await this.ph(Phase.BURST, () => rec.verdict());
        if (!cycling) {
          if (this.filmCutShort) console.log('[animated] answered beside the film; the board has not moved');
          const movedOnce = photoIsOld || rec.screensSeen() > 1;
          await rec.abandon();
          if (stillError) throw stillError;
          if (movedOnce) {
            // Moved once and settled: re-read the screen it came to rest on.
            console.log('[animated] the board changed once and settled — not a cycle; re-reading the screen it came to rest on.');
            try {
              await this.shot(captchaElement, screenshotPath, cfg.elementScreenshotTimeoutMs ?? 8000);
              still = await this.ph(Phase.INFERENCE, () => this.solveFrameFreshnessGuarded(captchaElement, screenshotPath, ask));
            } catch { /* keep the answer in hand */ }
          }
          response = still as CliResponse;
        } else {
          console.log('[animated] the widget moved while the model was reading it — dropping the still answer and finishing the recording.');
          isAnimated = this.knownAnimated = true;
          burstDir = (await this.ph(Phase.BURST, () => rec.finish())).dir;
          response = await askAnimated();
          this.animatedPlan = { burstDir, response };
        }
      } else if (!response) {
        response = await this.ph(Phase.INFERENCE, () => this.solveFrameFreshnessGuarded(captchaElement, screenshotPath,
          (imagePath) => this.withIdleWander(page, captchaElement, () => ask(imagePath))));
      }
      if (!fromFallback) {
        this.fallbackPlans = response.fallbacks ?? [];
        this.holdFallbacksToSubmitCount();
        this.fallbackBoardHash = this.fallbackPlans.length ? boardHash : null;
        this.fallbackArmed = false;
      }
      const actionList = Array.isArray(response.actions) ? response.actions : [response.actions];
      allTokenUsage = response.token_usage;

      // A `done` answer carries no coordinates, and several vendors close the widget the moment they accept.
      const elementBox = await captchaElement.boundingBox();
      if (!elementBox && answerNeedsElementBox(actionList)) throw new Error('Could not get bounding box of captcha element');
      const requireBox = () => {
        if (!elementBox) throw new Error('Could not get bounding box of captcha element');
        return elementBox;
      };

      // Tier 3 grades this line with Tier 2's grader to split driver bugs from model misses (see TRIBAL_KNOWLEDGE.md).
      console.log('[answer] ' + JSON.stringify({ actions: actionList }));
      // A repeated answer is not re-performed: the widget already refused it, and every extra press is
      // behaviour a vendor scores. Re-asking, or asking a recording, is the round's only move.
      // `noteAnswer` drops the refused animated answer on its way through, so the next round re-asks.
      // An animated board's screens are SUPPOSED to change; keying a repeat on them would never fire. The
      // board hash is for the still path only, where a paged puzzle's same next-arrow is a new page.
      if (this.noteAnswer(actionList, retryMode, isAnimated ? null : boardHash)) return { didInteract: false, tokenUsage: allTokenUsage };
      // FunCaptcha pages one option at a time and the model reads the earlier screens as history. Without
      // them it has nothing to compare against and keeps answering "next arrow", including on the match.
      if (!isAnimated && puzzleSource === Vendor.FUNCAPTCHA
          && actionList.length && actionList.every((a: any) => a?.action === ActionKind.CLICK)) {
        try {
          if (fs.existsSync(screenshotPath)) {
            const saved = tmp('pghist');
            fs.copyFileSync(screenshotPath, saved);
            this.pointerHistory.push(saved);
            while (this.pointerHistory.length > 8) unlink(this.pointerHistory.shift());
          }
        } catch { /* a screen we could not keep simply is not history */ }
      }
      const newActions = this.withoutStandingMarks(actionList);
      console.log(`Executing ${newActions.length} actions.`);
      // Stop filming before we touch it. Everything from here to the vendor's verdict is our own answer
      // landing, and a frame of the board wearing our clicks is not a screen the board ever showed.
      this.animatedFilm?.pause();
      this.verdicts?.beginAnswer();

      for (const action of newActions) {
        if (action.action === ActionKind.CLICK) {
          const c = action as ClickAction;
          const bboxes = c.target_bounding_boxes ?? (c.target_bounding_box ? [c.target_bounding_box] : []);
          if (!bboxes.length && !c.target_coordinates) {
            console.warn('Click action has no bboxes or coordinates', c);
            continue;
          }
          if (bboxes.length) {
            // A click timed to an animation frame keeps the model's order: that order is the order of the frames.
            for (const bbox of c.await_keyframe ? bboxes : this.pressOrder(bboxes, requireBox(), puzzleSource)) {
              const one = { ...c, target_bounding_box: bbox } as ClickAction;
              if (c.await_keyframe) await this.clickWhenFrameMatches(page, captchaElement, one, requireBox(), c.await_keyframe);
              else await this.executeClick(page, captchaElement, one, requireBox());
              await this.human.pause(PauseKind.BETWEEN);
            }
          } else {
            await this.executeClick(page, captchaElement, c, requireBox());
          }
          performedAction = answered = true;
          await this.emitStep(captchaElement, SolveStage.CLICK, `clicked ${bboxes.length || 1} target(s)`, puzzleSource, frameRole, attempt, { bboxes });
        } else if (action.action === ActionKind.SLIDE || (action.action === ActionKind.DRAG && !(action as DragAction).source_bounding_box)) {
          if (await this.executeSlide(page, captchaElement, scope, action as DragAction | SlideAction, requireBox(), puzzleSource)) {
            performedAction = slid = true;
            await this.emitStep(captchaElement, SolveStage.DRAG, 'slid the piece into the slot', puzzleSource, frameRole, attempt, { action });
          }
        } else if (action.action === ActionKind.DRAG) {
          const d = action as DragAction;
          if (d.await_keyframe && d.source_bounding_box) await this.waitForKeyframe(captchaElement, d.await_keyframe, ...bboxCenter(d.source_bounding_box));
          await this.executeDrag(page, captchaElement, action as any, requireBox());
          performedAction = answered = true;
          await this.emitStep(captchaElement, SolveStage.DRAG, 'drag', puzzleSource, frameRole, attempt, { action });
        } else if (action.action === ActionKind.HOLD) {
          // The widget submits itself when the hold completes, like a slide on release.
          const completed = await this.executeHold(page, captchaElement, action as HoldAction, requireBox(),
            this.sel.selectors[widget.vendor].holdCompletes ?? false);
          performedAction = slid = true;
          await this.emitStep(captchaElement, SolveStage.HOLD, completed ? 'held until the widget completed' : 'released the hold at the cap', puzzleSource, frameRole, attempt, { action });
        } else if (action.action === ActionKind.TYPE && !(await this.answerTooShort(scope, action as TypeAction, widget.at))) {
          if (await this.executeType(page, scope, action as TypeAction, widget.at)) {
            performedAction = answered = typed = true;
            await this.emitStep(captchaElement, SolveStage.TYPE, 'typed the code', puzzleSource, frameRole, attempt, { action });
          }
        } else if (action.action === ActionKind.REFRESH || action.action === ActionKind.TYPE) {
          // Nothing after a refresh, Verify included, belongs to the board it replaces.
          const refreshed = await this.executeRefresh(page, captchaElement, scope, { ...action, action: ActionKind.REFRESH } as RefreshAction, elementBox);
          if (refreshed) await this.emitStep(captchaElement, SolveStage.REFRESH, 'asked for a new puzzle', puzzleSource, frameRole, attempt, { action });
          return { didInteract: refreshed, tokenUsage: allTokenUsage };
        } else if (action.action === ActionKind.WAIT && (action as any).duration_ms > 0) {
          await delay((action as any).duration_ms);
          performedAction = true;
          await this.emitStep(captchaElement, SolveStage.WAIT, `waited ${(action as any).duration_ms}ms`, puzzleSource, frameRole, attempt, { action });
        }
      }

      // A slide submits itself on release, and any Verify found afterwards belongs to the host page and would
      // submit the guarded form mid-verdict, unless this board has already taken a Verify from us: then that button
      // is the widget's, and a slide on it submits nothing by itself. An empty or `done` plan still presses
      // Verify/Skip. FunCaptcha is the exception: its answer is the click itself — an arrow pages, Submit (which the
      // model clicks on the match) submits — so the generic fallback submits page one right after an arrow turned it.
      const submits = slid ? this.submittedOnBoard : answered || !performedAction;
      const verifyButton = submits && puzzleSource !== Vendor.FUNCAPTCHA
        ? await this.getVerifyButton(scope, typed ? widget.at : null) : null;
      if (verifyButton) {
        console.log(`Clicking Verify to submit (${puzzleSource}).`);
        await this.moveAndClick(page, verifyButton);
        performedAction = this.submittedOnBoard = true;
        await this.emitStep(captchaElement, SolveStage.SUBMIT, 'submitted (Verify/Next)', puzzleSource, frameRole, attempt);
        this.lastSubmitFrameHash = await this.elementFrameHash(captchaElement);
      } else if (answered && puzzleSource !== Vendor.FUNCAPTCHA) {
        this.keepPlansOfThisManyClicks(actionList);
        if (!isAnimated) this.rememberMarks(newActions, boardHash);
      }
    } finally {
      await this.releasePendingBurst();
      unlink(screenshotPath);
      if (burstDir && this.animatedPlan?.burstDir !== burstDir) rmdir(burstDir);
    }

    return { didInteract: performedAction, tokenUsage: allTokenUsage };
  }

  /**
   * Tick the box and wait for what it opens. A checkbox is not a board: it is never polled, filmed or asked about.
   *
   * Treated as a board it cost 70 screenshots and three model calls in one measured solve, two of them answering the
   * checkbox picture with a drag.
   */
  private async clickCheckbox(page: Page, widget: Widget, frame: Frame | null): Promise<void> {
    const box = frame ? await this.checkboxBox(frame, widget.vendor) : (this.sel.selectors[widget.vendor].box?.length ? widget.el : null);
    if (box) await this.move(page, box);
    else {
      const at = await this.findCheckboxOnScreen(page, widget.el);
      if (!at) return;
      await this.performSmoothMove(page, ...at);
    }
    await this.human.pause(PauseKind.BETWEEN);
    // Asked with the pointer already there: a widget that starts itself can do so while the hand is on its way.
    if (!(await this.checkboxBusy(page, widget.vendor))) await this.gesture(() => this.human.click(page, this.human.at));
    await this.awaitWhatTheCheckboxOpened(page, widget.vendor);
  }

  /** The checkbox is working by itself (ALTCHA's proof of work) or has just passed; a click now would reset it. */
  private async checkboxBusy(page: Page, vendor: Vendor): Promise<boolean> {
    const busy = this.sel.selectors[vendor].busy;
    if (!busy?.length) return false;
    return (await visibleIn(await hostScopes(page, this.sel), busy)).length > 0 || this.isCaptchaSolved(page);
  }

  /**
   * The box in a checkbox frame once the frame has drawn it; null when the DOM cannot reach it. Turnstile's box is in
   * a closed shadow root, and a frame can refuse access; both are found on screen instead.
   */
  private async checkboxBox(frame: Frame | null, vendor: Vendor): Promise<ElementHandle | null> {
    const box = this.sel.selectors[vendor].box;
    if (!frame || !box?.length) return null;
    try {
      return await frame.waitForSelector(box.join(', '), { state: 'visible', timeout: this.config.detectionTimeoutMs ?? SOLVE_DEFAULTS.detectionTimeoutMs });
    } catch (e) {
      console.log(`[checkbox] the box is out of the DOM's reach (${String((e as Error)?.message ?? e).split('\n')[0]}); finding it on screen`);
      return null;
    }
  }

  /**
   * A point inside the tick box, in page coordinates, or null when the widget passed without drawing one. Turnstile
   * shows "Verifying…" before its box, so an empty capture is looked at again until `detectionTimeoutMs`.
   */
  private async findCheckboxOnScreen(page: Page, el: ElementHandle): Promise<[number, number] | null> {
    const deadline = Date.now() + (this.config.detectionTimeoutMs ?? SOLVE_DEFAULTS.detectionTimeoutMs);
    for (;;) {
      const at = await this.checkboxOnScreen(el);
      if (at) return at;
      if (await this.isCaptchaSolved(page)) return null;
      if (Date.now() >= deadline) {
        const e: any = new Error('UNSUPPORTED_CAPTCHA: the checkbox widget shows no tick box to click');
        e.unsupported = true;
        throw e;
      }
      await delay(DETECTION_POLL_MS);
    }
  }

  /** One capture and plain pixel arithmetic, no model: a point inside the tick box, or null when none is drawn. */
  private async checkboxOnScreen(el: ElementHandle): Promise<[number, number] | null> {
    const box = await el.boundingBox();
    if (!box) throw new Error('Could not get bounding box of captcha element');
    const shot = tmp('checkbox');
    let found: [number, number, number, number] | null;
    let scale: number;
    try {
      await this.ph(Phase.SCREENSHOT, () => this.shot(el, shot, this.config.elementScreenshotTimeoutMs ?? 8000));
      found = await this.runCvTool('find-checkbox', { image: shot }, ['find-checkbox', shot]);
      scale = this.shotScale(shot, box.width);
    } finally {
      unlink(shot);
    }
    if (!found) return null;
    const [x, y, w, h] = found.map((v) => v / scale);
    return [box.x + x + w * (0.3 + Math.random() * 0.4), box.y + y + h * (0.3 + Math.random() * 0.4)];
  }

  /**
   * A clicked checkbox passes or opens a challenge, and both show in the DOM.
   * Without this wait the next round found the same checkbox still up and clicked it again. A busy one is waited out
   * for as long as the solve has left: how long a proof of work takes is up to the site and this machine.
   */
  private async awaitWhatTheCheckboxOpened(page: Page, vendor: Vendor): Promise<void> {
    const deadline = Date.now() + (this.config.postSubmitChangeTimeoutMs ?? 4000);
    await this.ph(Phase.AWAIT_NEXT_ROUND, async () => {
      while ((Date.now() < deadline || (Date.now() < this.solveDeadlineAt && await this.checkboxBusy(page, vendor)))
        && !(await this.isCaptchaSolved(page))) {
        const widget = await this.detectCaptcha(page);
        if (widget?.role !== FrameRole.CHECKBOX) return;
        await delay(this.config.postSolveOutcomePollMs ?? 75);
      }
    });
  }

  /**
   * The widget's Verify, else, after a typed answer, the vendor-named submit beside its text box. BotDetect's Validate
   * sits in the widget's fieldset, outside the 280x50 `.BDC_CaptchaDiv`, like `#captchaCode` (see `answerBox`):
   * without it the code was typed and never sent (live 0/9, 2026-11-13). Only vendor-named selectors widen, so a
   * login form's own Submit is never pressed.
   */
  private async getVerifyButton(scope: Scope, typedAt?: Locator | null): Promise<ElementHandle | null> {
    const inside = await this.findControl(scope, this.sel.submit);
    if (inside !== null || !typedAt) return inside;
    const around = await Promise.all(['ancestor::fieldset[1]', 'ancestor::form[1]'].map((axis) => this.findControl(typedAt.locator(`xpath=${axis}`), this.sel.submitVendor)));
    return around.find((h) => h !== null) ?? null;
  }

  /** Any element at `selector` carrying a non-blank value; response fields are hidden, so no visibility filter. */
  private async hasValue(scopes: readonly Scope[], selector: string): Promise<boolean> {
    const fields = await handles((await Promise.all(scopes.map((scope) => scope.locator(selector).all().catch(() => [])))).flat());
    return (await Promise.all(fields.map((f) => f.inputValue().catch(() => '')))).some((v) => v.trim().length > 0);
  }

  /** A visible match carrying text; an empty banner or prompt is a placeholder, not a signal. */
  private async visibleWithText(scope: Scope, selector: string): Promise<boolean> {
    return (await Promise.all((await handles(await visible(scope, [selector]))).map(hasText))).some(Boolean);
  }

  private async checkedIn(checkbox: Locator, checked: string): Promise<boolean> {
    const frame = await frameOf(checkbox);
    return !!frame && (await visible(frame, [checked])).length > 0;
  }

  /** Which verdict banner the open challenge shows; `dynamic-more` is the dynamic board's normal flow, not an error. */
  private async bannerKind(page: Page): Promise<RecaptchaBanner | null> {
    const probes = this.sel.widgetProbes.filter((p) => p.role === FrameRole.CHALLENGE && this.sel.selectors[p.vendor].banners);
    const scopes = await hostScopes(page, this.sel);
    const kinds = await Promise.all(probes.map(async (p) => {
      const [at] = await visibleIn(scopes, [p.selector]);
      const frame = at && await frameOf(at);
      if (!frame) return null;
      const shown = await Promise.all((this.sel.selectors[p.vendor].banners ?? []).map(async ([sel, kind]) => (await this.visibleWithText(frame, sel)) ? kind : null));
      return shown.find((k) => k !== null) ?? null;
    }));
    return kinds.find((k) => k !== null) ?? null;
  }

  /** The vendor's own done signal: a response token, a painted success state, or a checked box. */
  private async isCaptchaSolved(page: Page): Promise<boolean> {
    try {
      const checkboxes = this.sel.widgetProbes.filter((p) => p.role === FrameRole.CHECKBOX && this.sel.selectors[p.vendor].checked);
      // A vendor that draws its whole challenge in one frame (DataDome) paints its pass in there, then reloads the
      // page about a second later: unread, the next round filmed the closing frame.
      const challenges = this.sel.widgetProbes.filter((p) => p.role === FrameRole.CHALLENGE && this.sel.selectors[p.vendor].accepted);
      const scopes = await hostScopes(page, this.sel);
      const signals = await Promise.all([
        ...this.sel.response.map((s) => this.hasValue(scopes, s)),
        visibleIn(scopes, this.sel.accepted).then((found) => found.length > 0),
        ...checkboxes.map(async (p) => {
          const [at] = await visibleIn(scopes, [p.selector]);
          return !!at && this.checkedIn(at, this.sel.selectors[p.vendor].checked as string);
        }),
        ...challenges.map(async (p) => {
          const [at] = await visibleIn(scopes, [p.selector]);
          const frame = at && await frameOf(at);
          return !!frame && (await visible(frame, [this.sel.selectors[p.vendor].accepted as string])).length > 0;
        }),
      ]);
      return signals.some(Boolean);
    } catch {
      return false;
    }
  }

  /** A next round has painted, as opposed to the answered frame animating closed. */
  private async isChallengeFreshlyRendered(page: Page): Promise<boolean> {
    try {
      const probes = this.sel.widgetProbes.filter((p) => p.role === FrameRole.CHALLENGE && this.sel.selectors[p.vendor].fresh);
      const scopes = await hostScopes(page, this.sel);
      const fresh = await Promise.all(probes.map(async (p) => {
        const [at] = await visibleIn(scopes, [p.selector]);
        const el = at && await handleOf(at);
        if (!el || (this.lastSubmitFrameHash && (await this.elementFrameHash(el)) === this.lastSubmitFrameHash)) return false;
        const frame = await el.contentFrame();
        return !!frame && this.visibleWithText(frame, this.sel.selectors[p.vendor].fresh as string);
      }));
      return fresh.some(Boolean);
    } catch {
      return false;
    }
  }

  /**
   * Best-effort: hold until the board's pictures have painted. Nothing to wait for is ready, and so is no prompt: waiting
   * on the prompt as a selector rejects when absent and paid the whole timeout per board.
   */
  private async waitForBoardImages(frame: Frame, s: VendorSelectors): Promise<void> {
    try {
      await frame.waitForFunction(({ prompt, images }: { prompt: string; images: string }) => {
        const vis = (el: Element | null) => !!el && el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden';
        const p = prompt && document.querySelector(prompt);
        if (p && !vis(p)) return false;
        return Array.from(document.querySelectorAll(images)).every((el) => {
          if (el instanceof HTMLImageElement) return el.complete && el.naturalWidth > 0;
          const bg = getComputedStyle(el).backgroundImage;
          return !!bg && bg !== 'none' && !/url\(["']?["']?\)/.test(bg);
        });
      }, { prompt: s.fresh ?? '', images: (s.images ?? []).join(',') }, { timeout: this.config.boardImagesTimeoutMs ?? this.config.hcaptchaImagesTimeoutMs ?? 3000 });
    } catch { /* timed out or detached mid-load; screenshot anyway */ }
  }

  /** Which vendors' code the page loaded, from resource timing and linked URLs. A tripwire, not a detector. */
  public async vendorsOnTheWire(page: Page): Promise<Vendor[]> {
    let names: string[] = [];
    try {
      const html = await handleOf(page.locator('html'));
      names = html ? await html.evaluate(() => {
        const out: string[] = [];
        try { for (const e of performance.getEntriesByType('resource')) out.push(e.name); } catch (err) { /* buffer unavailable */ }
        for (const el of Array.from(document.querySelectorAll('script[src],iframe[src],link[href],img[src]'))) {
          out.push(el.getAttribute('src') || el.getAttribute('href') || '');
        }
        return out;
      }) : [];
    } catch {
      return [];
    }
    const blob = names.join(' ');
    return this.sel.vendors.filter(([, s]) => s.hosts.some((h) => blob.includes(h))).map(([vendor]) => vendor);
  }

  /** Vendors showing a frame no selector names. Only asked once detection has found nothing, and a passive frame (an invisible badge, an enclave) is not a widget, so what is left is markup the table no longer matches. */
  private async unmatchedVendorFrames(page: Page): Promise<Vendor[]> {
    const scopes = await hostScopes(page, this.sel);
    const counts = await Promise.all(this.sel.vendors.map(async ([vendor, s]) => {
      if (!s.hosts.length) return null;
      const [frames, passive] = await Promise.all([visibleIn(scopes, s.hosts.map((h) => `iframe[src*="${h}"]`)), visibleIn(scopes, s.passive ?? [])]);
      return frames.length > passive.length ? vendor : null;
    }));
    return counts.filter((v): v is Vendor => v !== null);
  }

  private async noWidgetMessage(page: Page, waitedMs: number): Promise<string> {
    const base = `No interactive captcha widget detected within ${waitedMs}ms`;
    const loaded = await this.vendorsOnTheWire(page);
    if (!loaded.length) {
      return `${base} (no vendor captcha code loaded on this page). If the page shows a captcha, it is a custom one the solver does not know: describe it as in 'A captcha the solver does not know' in docs/usage.md. If it shows none, there is nothing to solve, or the captcha only appears after an action such as submitting the form.`;
    }
    const odd = await this.oddSizedCheckboxes(page);
    if (odd.length) {
      return `${base}, BUT the page shows a frame that is not the size of a checkbox (${odd.join(', ')}). It is most likely a badge or a notice; if it is the checkbox, its size belongs in \`checkbox_sizes\` in captchakraken.config.json.`;
    }
    const framed = await this.unmatchedVendorFrames(page);
    if (framed.length) {
      return `${base}, BUT ${framed.join('/')} is showing a frame that matches nothing in SELECTORS. The vendor's markup has changed — the table needs re-measuring against the vendor's current markup, in both solver ports.`;
    }
    return `${base}; ${loaded.join('/')} code is loaded but drew no widget — the challenge may be invisible or not triggered yet, or an in-page widget's markup has changed.`;
  }

  /**
   * Is a widget in the DOM at all, rendered or not? Invisible reCAPTCHA is excluded by its selector. The inline vendors
   * count: without them this port failed fast in under a second on every GeeTest/Yidun page and disagreed with Python in Tier 3.
   */
  public async hasInteractiveWidgetInDom(page: Page): Promise<boolean> {
    return (await Promise.all(this.sel.widgetProbes.map((p) => page.locator(p.selector).count().catch(() => 0)))).some((n) => n > 0);
  }

  /** Open challenges first, then unsolved checkboxes, then the inline vendors; every probe is queried at once. */
  public async detectCaptcha(page: Page): Promise<Widget | null> {
    const scopes = await hostScopes(page, this.sel);
    const found = await Promise.all(this.sel.widgetProbes.map(async (p) => {
      const at = await this.firstRightSize(await visibleIn(scopes, [p.selector]), p);
      return at && !(await this.alreadyAccepted(scopes, at, p)) ? { ...p, at } : null;
    }));
    const hit = found.find((h) => h !== null) ?? await this.listedWidget(page, scopes);
    const el = hit && await handleOf(hit.at);
    return hit && el ? { el, at: hit.at, vendor: hit.vendor, role: hit.role } : null;
  }

  /** The first widget among the frames the browser lists, in table order: what no selector could reach. */
  private async listedWidget(page: Page, scopes: readonly Scope[]): Promise<(WidgetProbe & { at: Locator }) | null> {
    const listed = await listedFrames(page, this.sel);
    if (!listed.length) return null;
    for (const p of this.sel.widgetProbes) {
      for (const at of listed) {
        if (await answersTo(at, p.selector) && await this.rightSize(at, p) && !(await this.alreadyAccepted(scopes, at, p))) return { ...p, at };
      }
    }
    return null;
  }

  private async firstRightSize(ats: readonly Locator[], probe: WidgetProbe): Promise<Locator | null> {
    for (const at of ats) if (await this.rightSize(at, probe)) return at;
    return null;
  }

  /**
   * A checkbox frame is one of the sizes its vendor draws. A URL names whose frame it is, not what it is: an invisible
   * reCAPTCHA's badge and Cloudflare's own dialogs come from the same host as the checkbox.
   */
  private async rightSize(at: Locator, { role, vendor }: WidgetProbe): Promise<boolean> {
    const sizes = this.sel.selectors[vendor].checkboxSizes;
    const size = sizes && role === FrameRole.CHECKBOX ? await frameSize(at) : null;
    if (!sizes || !size) return true;
    const within = (n: number, low: number | null, high: number | null): boolean => (low === null || low <= n) && (high === null || n <= high);
    return sizes.some(([w0, w1, h0, h1]) => within(size[0], w0, w1) && within(size[1], h0, h1));
  }

  /** Frames a checkbox selector names, passed over for their size. */
  private async oddSizedCheckboxes(page: Page): Promise<string[]> {
    const probes = this.sel.widgetProbes.filter((p) => p.role === FrameRole.CHECKBOX);
    const ats = [...await visibleIn(await hostScopes(page, this.sel), probes.map((p) => p.selector)), ...await listedFrames(page, this.sel)];
    const odd = new Set<string>();
    for (const at of ats) {
      const size = await frameSize(at);
      if (!size) continue;
      for (const p of probes) {
        if (await answersTo(at, p.selector) && !(await this.rightSize(at, p))) odd.add(`${p.vendor} ${size[0]}x${size[1]}`);
      }
    }
    return [...odd].sort();
  }

  /** A checkbox the vendor has already accepted is not a captcha to solve. */
  private async alreadyAccepted(scopes: readonly Scope[], at: Locator, { role, vendor }: WidgetProbe): Promise<boolean> {
    const { response, checked } = this.sel.selectors[vendor];
    if (role !== FrameRole.CHECKBOX) return false;
    const [token, box] = await Promise.all([!!response && this.hasValue(scopes, response), !!checked && this.checkedIn(at, checked)]);
    return token || box;
  }

  private loraName(cliRoot: string): string {
    if (this.loraNameCache === null) this.loraNameCache = resolveLoraName({ cliRoot, baseUrl: this.baseUrl });
    return this.loraNameCache;
  }

  /** The `--model` argv, or nothing: without a base URL the CLI can see a credentials file this process cannot. */
  private modelName(cliRoot: string): string | undefined {
    const explicit = this.config.model ?? process.env.CAPTCHA_LORA_NAME;
    const name = explicit || (this.baseUrl ? this.loraName(cliRoot) : undefined);
    if (name && !this.legacyModelWarned && isHostedEndpoint(this.baseUrl)
        && isLegacyHostedName(name, cliRoot)) {
      this.legacyModelWarned = true;
      console.error(`[captchakraken] ${LEGACY_MODEL_WARNING.replace('{model}', name)}`);
    }
    return name;
  }

  private resolveCli(): { cliRoot: string; py: string } {
    if (this.cliCache) return this.cliCache;
    const { repoPath, pythonCommand } = this.config;
    const cliRoot = repoPath ?? getBundledCliRoot();
    if (!fs.existsSync(cliRoot)) {
      throw new Error(`CaptchaKraken CLI folder not found at ${cliRoot}. If you installed from npm, ensure the package ships 'python/'.`);
    }
    const py = resolvePythonCommand({ configured: pythonCommand, venvPython: getVenvPython(cliRoot), exists: commandExists });
    this.cliCache = { cliRoot, py };
    return this.cliCache;
  }

  /** What is LEFT of the solve, as a bound on one ask.
   *
   * The CLI is a child process and the solve deadline is only read between steps, so nothing stops an
   * ask already in flight — measured against the hosted endpoint, one hung for ~124s inside a 45s
   * budget and the attempt ran 143s. Never below the floor: a keyframe ask carries six images, and a
   * timeout shorter than the work turns a busy endpoint into a guaranteed failure. */
  private askTimeoutMs(): number {
    const ceiling = CLI_ASK_TIMEOUT_MS;
    if (!this.solveDeadlineAt) return ceiling;
    return Math.max(CLI_ASK_MIN_TIMEOUT_MS, Math.min(ceiling, this.solveDeadlineAt - Date.now()));
  }

  /** One-shot CLI tool call; `{}` on any failure so polling callers keep going. */
  private async runCliTool(args: string[]): Promise<any> {
    try {
      const { cliRoot, py } = this.resolveCli();
      const { stdout } = await execFileAsync(py, ['-m', 'captchakraken.cli', ...args], { cwd: cliRoot, env: cliEnv(cliRoot), maxBuffer: 10 * 1024 * 1024 });
      return JSON.parse(stdout.trim());
    } catch {
      return {};
    }
  }

  /** Loading a model takes as long as the whole solve budget, so a cold server must not spend it. A stopped one says so on the first request. */
  private async wakeLocalServer(): Promise<void> {
    const stateDir = process.env.CAPTCHA_KRAKEN_STATE_DIR || path.join(os.homedir(), '.captchakraken');
    if (fs.existsSync(path.join(stateDir, 'selfhost.json'))) await this.runCliTool(['server', 'ensure']);
  }

  /** Start the persistent CV worker once; false when it cannot start, so callers fall back to one-shot spawns. */
  private ensureCvWorker(): Promise<boolean> {
    if (this.cvWorkerReady) return this.cvWorkerReady;
    this.cvWorkerReady = new Promise<boolean>((resolve) => {
      try {
        const { cliRoot, py } = this.resolveCli();
        const proc = spawn(py, ['-m', 'captchakraken.cli', 'serve'], { cwd: cliRoot, env: cliEnv(cliRoot) });
        this.cvWorker = proc;
        let settled = false;
        const fail = () => {
          if (!settled) { settled = true; resolve(false); }
          this.teardownCvWorker();
        };
        proc.stdout.on('data', (chunk: Buffer) => {
          this.cvWorkerBuf += chunk.toString();
          let nl: number;
          while ((nl = this.cvWorkerBuf.indexOf('\n')) >= 0) {
            const line = this.cvWorkerBuf.slice(0, nl).trim();
            this.cvWorkerBuf = this.cvWorkerBuf.slice(nl + 1);
            if (!line) continue;
            let msg: any;
            try { msg = JSON.parse(line); } catch { continue; }
            if (!settled && msg.ready === true) { settled = true; resolve(true); continue; }
            const p = typeof msg.id === 'number' ? this.cvWorkerPending.get(msg.id) : undefined;
            if (p) {
              this.cvWorkerPending.delete(msg.id);
              if (msg.ok) p.resolve(msg.result);
              else p.reject(new Error(msg.error || 'cv worker error'));
            }
          }
        });
        proc.on('error', fail);
        proc.on('exit', () => {
          for (const [, p] of this.cvWorkerPending) p.reject(new Error('cv worker exited'));
          this.cvWorkerPending.clear();
          fail();
        });
        setTimeout(() => { if (!settled) { settled = true; resolve(false); } }, 8000);
      } catch {
        resolve(false);
      }
    });
    return this.cvWorkerReady;
  }

  private cvWorkerRequest(payload: Record<string, any>, timeoutMs = 10000): Promise<any> {
    const proc = this.cvWorker;
    if (!proc || proc.exitCode !== null) return Promise.reject(new Error('cv worker not running'));
    const id = ++this.cvWorkerSeq;
    return new Promise<any>((resolve, reject) => {
      const timer = setTimeout(() => { if (this.cvWorkerPending.delete(id)) reject(new Error('cv worker request timeout')); }, timeoutMs);
      this.cvWorkerPending.set(id, {
        resolve: (v) => { clearTimeout(timer); resolve(v); },
        reject: (e) => { clearTimeout(timer); reject(e); },
      });
      try {
        proc.stdin.write(JSON.stringify({ id, ...payload }) + '\n');
      } catch (e) {
        this.cvWorkerPending.delete(id);
        clearTimeout(timer);
        reject(e);
      }
    });
  }

  private teardownCvWorker(): void {
    const proc = this.cvWorker;
    this.cvWorker = null;
    if (proc) { try { proc.kill(); } catch { /* best-effort */ } }
  }

  /** A CV tool through the worker when it is up, else a one-shot subprocess. Never throws. */
  private async runCvTool(cmd: string, payload: Record<string, any>, fallbackArgs: string[]): Promise<any> {
    try {
      if (await this.ensureCvWorker()) return await this.cvWorkerRequest({ cmd, ...payload });
    } catch { /* fall through to one-shot */ }
    return this.runCliTool(fallbackArgs);
  }

  /** Whether the panel in this picture carries a puzzle. */
  private async paintOf(image: string, floor: number | undefined = this.config.boardPaintFloor): Promise<PaintVerdict> {
    const res = await this.runCvTool('board-painted', floor === undefined ? { image } : { image, floor },
      floor === undefined ? ['board-painted', image] : ['board-painted', image, String(floor)]);
    return res?.painted === true ? PaintVerdict.PAINTED : res?.painted === false ? PaintVerdict.BLANK : PaintVerdict.UNKNOWN;
  }

  /** A still board is not a loaded board: hold until the panel's centre carries structure. Returns how long it waited. */
  private async waitForBoardPainted(el: ElementHandle, opts?: { pollMs?: number; timeoutMs?: number; floor?: number }): Promise<{ verdict: PaintVerdict; waitedMs: number }> {
    const pollMs = opts?.pollMs ?? this.config.boardPaintPollMs ?? 180;
    const timeout = opts?.timeoutMs ?? this.config.boardPaintTimeoutMs ?? 2500;
    const floor = opts?.floor ?? this.config.boardPaintFloor;
    const start = Date.now();
    let saw: PaintVerdict = PaintVerdict.UNKNOWN;
    for (;;) {
      const f = tmp('paint');
      let got = false;
      try {
        await this.shot(el, f);
        got = true;
        saw = await this.paintOf(f, floor);
      } catch { /* a failed grab is a skipped poll, not a verdict */ }
      unlink(f);
      if (got && saw !== PaintVerdict.BLANK) break;
      if (Date.now() - start >= timeout) {
        if (saw === PaintVerdict.BLANK) console.log(`[board] the widget never painted a puzzle in ${timeout}ms — photographing the panel as it is`);
        break;
      }
      await delay(pollMs);
    }
    const waitedMs = Date.now() - start;
    if (saw === PaintVerdict.PAINTED && waitedMs >= pollMs) console.log(`[board] waited ${waitedMs}ms for the widget to paint its puzzle`);
    return { verdict: saw, waitedMs };
  }

  /**
   * Screenshot `el` every `intervalMs` until `judge(lastTwoFrames)` answers, or the time is up.
   * A screenshot that fails ends the poll: the widget is gone or going.
   */
  private async pollFrames<T>(el: ElementHandle, timeoutMs: number, intervalMs: number,
                              judge: (frames: string[]) => Promise<T | undefined>, before?: () => Promise<void>): Promise<T | undefined> {
    const start = Date.now();
    const frames: string[] = [];
    try {
      while (Date.now() - start < timeoutMs) {
        const t0 = Date.now();
        if (before) await before();
        const f = tmp('poll');
        try {
          await this.shot(el, f, Math.max(500, Math.min(2500, timeoutMs - (Date.now() - start))));
        } catch {
          return undefined;
        }
        frames.push(f);
        const verdict = await judge(frames);
        if (verdict !== undefined) return verdict;
        if (frames.length > 1) unlink(frames.shift());
        await delay(Math.max(0, intervalMs - (Date.now() - t0)));
      }
      return undefined;
    } finally {
      for (const f of frames) unlink(f);
    }
  }

  /**
   * Hold the next ask until every tile has painted: a model asked about a half-loaded board answers it.
   *
   * Past the timeout a blank tile that has stopped changing is taken as painted (a pale photo, or a tile whose
   * image never came), and a board with no grid to read is let through. A tile still painting is waited on until
   * GRID_LOAD_CAP_FACTOR times that, or the solve's deadline.
   */
  private async waitForGridCellsLoaded(captchaElement: ElementHandle, opts?: { intervalMs?: number; timeoutMs?: number }): Promise<boolean> {
    const interval = opts?.intervalMs ?? this.config.gridLoadPollIntervalMs ?? 250;
    const timeout = opts?.timeoutMs ?? this.config.gridLoadTimeoutMs ?? 8000;
    const start = Date.now();
    const verdict = await this.pollFrames(captchaElement, timeout * GRID_LOAD_CAP_FACTOR, interval, async (frames) => {
      if (frames.length < 2) return undefined;
      const late = Date.now() - start >= timeout;
      const boxes = await this.domGrid(captchaElement, frames[1]);
      if (!boxes) return late ? false : undefined;
      const res = await this.runCvTool('grid-cell-states-fixed', { a: frames[0], b: frames[1], grid_boxes: boxes },
        ['grid-cell-states-fixed', frames[0], frames[1], JSON.stringify(boxes)]);
      if (!res) return late ? false : undefined;
      if (!Array.isArray(res.loaded) || !res.loaded.length || !Array.isArray(res.changing) || res.changing.length) return undefined;
      return !Array.isArray(res.empty) || !res.empty.length || late ? true : undefined;
    });
    if (verdict !== true) console.log('[captchakraken] [recaptcha-grid] the board never finished loading; asking about it as it stands');
    return verdict === true;
  }

  /**
   * The board's tiles as [x0, y0, x1, y1] pixels of `shotPath`, a screenshot of `captchaElement`, in reading order.
   *
   * Read from the vendor's own markup, not the picture: a tile is where the challenge frame placed it. Tile and
   * iframe boxes are both in page pixels, so a tile less the iframe's corner, scaled, lands on the screenshot.
   * Null when the vendor names no tiles or the frame shows fewer than four.
   */
  private async domGrid(captchaElement: ElementHandle, shotPath: string): Promise<number[][] | null> {
    const tiles = this.sel.selectors[Vendor.RECAPTCHA].tiles ?? [];
    const dims = readPngDimensions(shotPath);
    if (!tiles.length || !dims) return null;
    try {
      const frame = await captchaElement.contentFrame();
      const box = await captchaElement.boundingBox();
      if (!frame || !box || box.width <= 0 || box.height <= 0) return null;
      const sx = dims.width / box.width;
      const sy = dims.height / box.height;
      const boxes: number[][] = [];
      for (const tile of await frame.locator(tiles.join(',')).all()) {
        const r = await (await tile.elementHandle({ timeout: 1000 }))?.boundingBox();
        if (!r || r.width <= 0 || r.height <= 0) continue;
        const x0 = r.x - box.x;
        const y0 = r.y - box.y;
        boxes.push([Math.round(x0 * sx), Math.round(y0 * sy), Math.round((x0 + r.width) * sx), Math.round((y0 + r.height) * sy)]);
      }
      return boxes.length >= 4 ? boxes : null;
    } catch {
      return null;
    }
  }

  private async getGridBoxes(captchaElement: ElementHandle): Promise<{ boxes: number[][]; size: 3 | 4; screenshotW: number; screenshotH: number } | null> {
    const f = tmp('findgrid');
    try {
      await this.shot(captchaElement, f);
      const res = await this.domGrid(captchaElement, f);
      const dims = readPngDimensions(f);
      if (!Array.isArray(res) || (res.length !== 9 && res.length !== 16) || !dims) return null;
      return { boxes: res as number[][], size: res.length === 16 ? 4 : 3, screenshotW: dims.width, screenshotH: dims.height };
    } catch {
      return null;
    } finally {
      unlink(f);
    }
  }

  private bboxToCell(bbox: [number, number, number, number], gridBoxes: number[][], screenshotW: number, screenshotH: number): number | null {
    const cx = ((bbox[0] + bbox[2]) / 2) * screenshotW;
    const cy = ((bbox[1] + bbox[3]) / 2) * screenshotH;
    const i = gridBoxes.findIndex(([x1, y1, x2, y2]) => cx >= x1 && cx <= x2 && cy >= y1 && cy <= y2);
    return i < 0 ? null : i + 1;
  }

  private cellCenterPage(cell: number, session: GridSession): { x: number; y: number } {
    const [x1, y1, x2, y2] = session.gridBoxes[cell - 1];
    return { x: session.elementBox.x + (x1 + x2) / 2 * session.scaleX, y: session.elementBox.y + (y1 + y2) / 2 * session.scaleY };
  }

  /** Rest the hand on a tile: reach it once, then drift a few pixels inside it. */
  private async hoverCell(page: Page, session: GridSession, cell: number): Promise<void> {
    if (!this.human.hovers) return;
    const [x1, y1, x2, y2] = session.gridBoxes[cell - 1];
    const left = session.elementBox.x + x1 * session.scaleX, top = session.elementBox.y + y1 * session.scaleY;
    const right = session.elementBox.x + x2 * session.scaleX, bottom = session.elementBox.y + y2 * session.scaleY;
    let [x, y] = this.human.at;
    if (x >= left && x <= right && y >= top && y <= bottom) {
      x += gauss(IDLE_DRIFT_PX);
      y += gauss(IDLE_DRIFT_PX);
    } else {
      const center = this.cellCenterPage(cell, session);
      x = center.x + (Math.random() - 0.5) * (right - left) * 0.4;
      y = center.y + (Math.random() - 0.5) * (bottom - top) * 0.4;
    }
    const inset = Math.min(4, (right - left) / 4, (bottom - top) / 4);
    await this.performSmoothMove(page,
      Math.min(Math.max(x, left + inset), right - inset),
      Math.min(Math.max(y, top + inset), bottom - inset));
  }

  /** Per-cell state with the session's cached boxes: a blank mid-refresh frame has no lattice to detect. */
  private async gridCellStates(session: GridSession, frameA: string, frameB: string): Promise<GridCellStates | null> {
    const res = await this.runCvTool('grid-cell-states-fixed', { a: frameA, b: frameB, grid_boxes: session.gridBoxes },
      ['grid-cell-states-fixed', frameA, frameB, JSON.stringify(session.gridBoxes)]);
    if (!res || !Array.isArray(res.empty)) return null;
    return { empty: res.empty ?? [], changing: res.changing ?? [], loaded: res.loaded ?? [], selected: res.selected ?? [] };
  }

  private orderByPriority(loading: number[], priority: number[]): number[] {
    const set = new Set(loading);
    const ordered = priority.filter((c) => set.delete(c));
    return [...ordered, ...set];
  }

  private hoverLoop(page: Page, session: GridSession, cells: number[]): (() => Promise<void>) | undefined {
    if (!cells.length) return undefined;
    let due = 0;
    return async () => {
      if (Date.now() < due) return;
      due = Date.now() + IDLE_DRIFT_EVERY_MS[0] + Math.random() * (IDLE_DRIFT_EVERY_MS[1] - IDLE_DRIFT_EVERY_MS[0]);
      await this.hoverCell(page, session, cells[0]).catch(() => {});
    };
  }

  /**
   * `chipped`: the photos were kept, press Verify. `loading`: those tiles are being swapped, read the board again.
   * Chip is tested first: a chip zooms the photo, which reads as `changing` on the very frame that shows it.
   */
  private async watchClickedTiles(page: Page, captchaElement: ElementHandle, session: GridSession, priority: number[] = []): Promise<{ loading: number[]; chipped: boolean }> {
    const grace = this.config.recaptchaFadeOnsetGraceMs ?? 4000;
    const interval = this.config.recaptchaDynamicFadePollMs ?? 250;
    const watch = priority.length ? new Set(priority) : null;
    const verdict = await this.pollFrames(captchaElement, grace, interval, async (frames) => {
      if (frames.length < 2) return undefined;
      const st = await this.gridCellStates(session, frames[0], frames[1]);
      if (priority.length && priority.every((c) => (st?.selected ?? []).includes(c))) return { loading: [] as number[], chipped: true };
      const loading = [...new Set([...(st?.empty ?? []), ...(st?.changing ?? [])].filter((c) => !watch || watch.has(c)))];
      return loading.length ? { loading: this.orderByPriority(loading, priority), chipped: false } : undefined;
    }, this.hoverLoop(page, session, priority));
    return verdict ?? { loading: [], chipped: false };
  }

  private async waitForAnyClickedTileLoaded(page: Page, captchaElement: ElementHandle, session: GridSession, fadingCells: number[]): Promise<boolean> {
    if (!fadingCells.length) return true;
    const hover = (this.config.recaptchaTileHoverEnabled ?? true) ? this.hoverLoop(page, session, fadingCells) : undefined;
    return (await this.pollFrames(captchaElement, this.config.recaptchaDynamicFadeWaitMs ?? 6000, this.config.recaptchaDynamicFadePollMs ?? 250,
      async (frames) => {
        if (frames.length < 2) return undefined;
        const st = await this.gridCellStates(session, frames[0], frames[1]);
        return st && fadingCells.some((c) => st.loaded.includes(c)) ? true : undefined;
      }, hover)) === true;
  }

  /** Click, watch the clicked tiles, re-solve while they swap, submit on `done` or a chipped board. */
  private async solveRecaptchaGrid(page: Page, captchaElement: ElementHandle, attempt: number, retryMode: RetryMode | null,
                                   grid: { boxes: number[][]; size: 3 | 4; screenshotW: number; screenshotH: number },
                                   elementBox: Box): Promise<{ didInteract: boolean; tokenUsage: TokenUsage[] }> {
    const maxRounds = this.config.recaptchaMaxDynamicRounds ?? DEFAULT_RECAPTCHA_MAX_DYNAMIC_ROUNDS;
    const session: GridSession = { gridBoxes: grid.boxes, elementBox, scaleX: elementBox.width / grid.screenshotW,
      scaleY: elementBox.height / grid.screenshotH, screenshotW: grid.screenshotW, screenshotH: grid.screenshotH };
    const clickedOrder: number[] = [];
    let performedAction = false;
    let shouldSubmit = false;
    const allTokenUsage: TokenUsage[] = [];
    let pendingRetry = retryMode;

    for (let round = 1; round <= maxRounds; round++) {
      if (round > 1) await this.ph(Phase.GRID_LOAD, () => this.waitForGridCellsLoaded(captchaElement));
      const shotA = tmp('recap');
      try {
        await this.ph(Phase.SCREENSHOT, () => this.shot(captchaElement, shotA));
      } catch {
        break;
      }
      await this.emitStep(captchaElement, round === 1 ? SolveStage.INITIAL : SolveStage.ROUND, `round-${round}:pre-solve`, Vendor.RECAPTCHA, FrameRole.CHALLENGE, attempt, { round });

      let action: CaptchaAction | null = null;
      try {
        const retryForThisRound = pendingRetry;
        pendingRetry = null;
        const response = await this.ph(Phase.INFERENCE, () => this.solveFrameFreshnessGuarded(captchaElement, shotA,
          (imagePath) => this.getSolution(imagePath, Vendor.RECAPTCHA, retryForThisRound)));
        allTokenUsage.push(...response.token_usage);
        action = (Array.isArray(response.actions) ? response.actions : [response.actions])[0] ?? null;
      } finally {
        unlink(shotA);
      }

      if (!action || action.action === ActionKind.DONE) {
        console.log(`[recaptcha-grid] round ${round}: done; submitting.`);
        shouldSubmit = true;
        break;
      }
      if (action.action === ActionKind.WAIT) {
        await this.ph(Phase.FADE_WAIT, async () => {
          const { loading } = await this.watchClickedTiles(page, captchaElement, session, clickedOrder);
          await this.waitForAnyClickedTileLoaded(page, captchaElement, session, loading);
        });
        continue;
      }
      if (action.action === ActionKind.REFRESH) {
        // A new board replaces this one: nothing clicked on it is submitted, and the next loop reads the new one.
        const frame = await captchaElement.contentFrame();
        const refreshed = !!frame && await this.executeRefresh(page, captchaElement, frame, action as RefreshAction, elementBox);
        return { didInteract: refreshed || performedAction, tokenUsage: allTokenUsage };
      }
      if (action.action !== ActionKind.CLICK) {
        console.warn(`[recaptcha-grid] round ${round}: unexpected action '${(action as any).action}'; re-solving.`);
        continue;
      }
      const c = action as ClickAction;
      const bboxes = c.target_bounding_boxes ?? (c.target_bounding_box ? [c.target_bounding_box] : []);
      if (!bboxes.length) {
        await delay(500);
        continue;
      }
      const clickedThisRound: number[] = [];
      this.verdicts?.beginAnswer();
      for (const bbox of this.pressOrder(bboxes, elementBox, Vendor.RECAPTCHA)) {
        const cell = this.bboxToCell(bbox, session.gridBoxes, session.screenshotW, session.screenshotH);
        if (cell != null && clickedThisRound.includes(cell)) {
          // Two points in one tile: a second press deselects what the first selected.
          console.log(`[recaptcha-grid] round ${round}: cell ${cell} is already clicked; not pressing it again.`);
          continue;
        }
        await this.executeClick(page, captchaElement, { action: ActionKind.CLICK, target_bounding_box: bbox } as ClickAction, elementBox);
        if (cell != null) { clickedOrder.push(cell); clickedThisRound.push(cell); }
        await this.human.pause(PauseKind.BETWEEN);
      }
      performedAction = true;
      console.log(`[recaptcha-grid] round ${round}: clicked ${bboxes.length} tile(s) -> cells ${JSON.stringify(clickedThisRound)}.`);
      await this.emitStep(captchaElement, SolveStage.CLICK, `round-${round}:clicked ${bboxes.length} tile(s)`, Vendor.RECAPTCHA, FrameRole.CHALLENGE, attempt, { round, clickedThisRound, bboxes });

      const { loading, chipped } = await this.ph(Phase.FADE_WAIT, () => this.watchClickedTiles(page, captchaElement, session, clickedThisRound));
      if (chipped || !loading.length) {
        console.log(`[recaptcha-grid] round ${round}: ${chipped ? 'tiles chipped' : 'no tiles loading'} after click; submitting.`);
        shouldSubmit = true;
        break;
      }
      await this.ph(Phase.FADE_WAIT, () => this.waitForAnyClickedTileLoaded(page, captchaElement, session, loading));
    }

    if (shouldSubmit) {
      const frame = await captchaElement.contentFrame();
      const verifyButton = frame && await this.getVerifyButton(frame);
      if (verifyButton) {
        console.log('[recaptcha-grid] clicking Verify to submit.');
        await this.moveAndClick(page, verifyButton);
        performedAction = true;
        await this.emitStep(captchaElement, SolveStage.SUBMIT, 'submitted (Verify)', Vendor.RECAPTCHA, FrameRole.CHALLENGE, attempt);
        this.lastSubmitFrameHash = await this.elementFrameHash(captchaElement).catch(() => null);
      }
    }
    return { didInteract: performedAction, tokenUsage: allTokenUsage };
  }

  /**
   * Start filming now and decide later what it was for: the classifier, the speculative film, or the
   * recording an animated answer is sliced from. Every window is wall-clock. A cycle is a screen that
   * comes back; a board that shows nothing new for a floor window has settled. There is deliberately no
   * "enough screens, stop" exit: measured on number_with_highest_value_video it failed every seed either way.
   *
   * `continuous` keeps the camera rolling past the first answer, for the whole solve. A one-shot burst can
   * only ever show the model the screens that happened to fall inside its window — measured, a 4s burst
   * against a 5.3s cycle showed two screens of three, and when the answer lived on the third there was no
   * second chance, because the reused answer is identical by construction. Filming on means every later
   * round slices a STRICTLY LONGER film: more repetitions for `_detect_cycle` to confirm against, and, on a
   * board that never repeats, six evenly-spread picks across the whole solve instead of across four seconds.
   *
   * Longer, but never of TWO boards. A vendor that deals a fresh puzzle on a miss has replaced everything
   * filmed so far, and keyframes cut across both states describe neither. `resume` cuts the film where our
   * answer landed; a screen from before the cut coming back is what un-cuts it. See `snapshot`.
   */
  private startKeyframeBurst(captchaElement: ElementHandle, continuous = false): {
    moved: () => boolean;
    /** One screen, and nothing else, so far. */
    heldStill: () => boolean;
    screensSeen: () => number;
    stableFrame: () => string | null;
    ready: () => Promise<SettleVerdict>;
    verdict: () => Promise<boolean>;
    settledOrCycled: () => Promise<void>;
    pause: () => void;
    resume: () => void;
    snapshot: () => Promise<{ dir: string; moved: boolean }>;
    abandon: () => Promise<void>;
    finish: () => Promise<{ dir: string; moved: boolean }>;
  } {
    const cfg = this.config;
    const fps = Math.max(1, cfg.videoBurstFps ?? 10);
    const floorMs = cfg.videoBurstDurationMs ?? 4000;
    // A continuous film ends with the solve, not on its own clock. The ceiling stays as a safety net so a
    // widget that never stops changing cannot fill a disk; it is not the working limit.
    const ceilingMs = continuous
      ? Math.max(floorMs, cfg.videoFilmMaxMs ?? 120_000)
      : Math.max(floorMs, cfg.videoBurstMaxMs ?? 12_000);
    const intervalMs = 1000 / fps;
    const t0 = Date.now();
    let nextAt = t0;
    const elapsed = () => Date.now() - t0;
    const hangDeadline = Date.now() + burstHangDeadlineMs(cfg);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ck_burst_'));
    const order: string[] = [];
    let captured = 0;
    let lastDigest: string | null = null;
    let lastNewAt = t0;
    let lastNewMs = 0;
    let lastChangeMs = 0;
    // WHERE THE BOARD ON SCREEN STARTED. A film can only describe ONE board, and a vendor that refuses an
    // answer sometimes deals a fresh puzzle rather than the same one again. The boundary is where OUR ANSWER
    // LANDED — `pause` — because that is the moment a board can be replaced; `sawPreCut` is the proof it was
    // not, a screen from before that boundary coming back. `filmStart` is the committed one: once a film has
    // been cut, the footage before the cut is gone for good and a later repeat cannot resurrect it.
    let filmStart = 0;
    let filmT0 = t0;
    let cutAt = 0;
    let cutT0 = t0;
    let sawPreCut = false;
    // A cycle closed among screens first seen SINCE the cut: the board on screen now repeats, and it is not
    // repeating anything the film already held. That, and only that, is evidence of a replacement — a board
    // that never repeats a screen at all cannot produce the proof either way, and is not a new board.
    let segCycled = false;
    const firstSeen = new Map<string, number>();
    let lastFrame: string | null = null;
    let cycleClosed = false;
    // GeeTest's board blanks for a frame now and then. That is motion, but no screen: counted as one, "board, blank,
    // board" closed a cycle and ended the film before the board had shown all it has.
    const blanks = new Set<string>();
    const looked = new Set<string>();
    const shown: string[] = [];
    let flashed = false;
    let stopped = false;
    let runToEnd = false;
    let paused = false;
    let hangAt = hangDeadline;
    // Names are contiguous across a pause and across a dropped frame, because the slicer sorts by name and
    // spaces what it finds evenly. A gap in the numbering would tell it the board held a screen it never held.
    let seq = 0;

    const loop = (async () => {
      for (let i = 0; elapsed() < ceilingMs && !stopped; i++) {
        if (paused) {
          // The camera stays alive but films nothing: the next frames would be OUR answer landing, and a
          // board carrying our own clicks is not a screen the board ever showed on its own.
          await delay(intervalMs);
          nextAt = Date.now();
          hangAt = Date.now() + burstHangDeadlineMs(cfg);
          continue;
        }
        if (Date.now() > hangAt) {
          console.warn(`[animated] the recording stalled: ${captured} frames in ${burstHangDeadlineMs(cfg)}ms — the widget is not screenshotting`);
          break;
        }
        const frame = path.join(dir, `frame_${String(seq).padStart(4, '0')}.png`); // zero-padded: the slicer sorts by name
        // A frame taken while the board still wears our last gesture is not a screen it showed by itself.
        if (Date.now() - this.lastInputAt >= INPUT_SETTLE_MS) try {
          await this.shot(captchaElement, frame, cfg.elementScreenshotTimeoutMs ?? 8000, 'allow');
          captured++;
          seq++;
          lastFrame = frame;
          try {
            const d = sha1(frame);
            if (d !== lastDigest) {
              lastChangeMs = elapsed();
              const seen = firstSeen.get(d);
              // Looked at only when a screen comes back, so a board that never repeats one never waits for it.
              if (seen !== undefined) for (const x of order.filter((o) => !looked.has(o))) {
                looked.add(x);
                const shot = path.join(dir, `frame_${String(firstSeen.get(x)).padStart(4, '0')}.png`);
                if ((await this.paintOf(shot)) === PaintVerdict.BLANK) { blanks.add(x); order.splice(order.indexOf(x), 1); }
              }
              if (seen === undefined) { firstSeen.set(d, seq - 1); order.push(d); lastNewAt = Date.now(); lastNewMs = elapsed(); }
              else if (blanks.has(d)) { lastNewAt = Date.now(); lastNewMs = elapsed(); }
              else {
                if (shown.filter((x) => !blanks.has(x)).pop() === d) flashed = true;
                else {
                  if (order.length >= 2) cycleClosed = true;
                  if (seen >= cutAt) segCycled = true;
                }
                if (seen < cutAt && seen >= filmStart) sawPreCut = true;
              }
              shown.push(d);
              lastDigest = d;
            }
          } catch { /* no digest, no early stop */ }
        } catch { /* a dropped frame costs a sample, not the recording */ }
        // A continuous film reaches these same conditions and keeps rolling: they are what makes a SNAPSHOT
        // ready to slice, not what makes the recording over. `settledOrCycled()` reads them without stopping.
        const elapsedMs = elapsed();
        if (!continuous && runToEnd && elapsedMs >= floorMs && Date.now() - lastNewAt >= floorMs) {
          console.log(`[animated] no new screen for ${(floorMs / 1000).toFixed(1)}s (${order.length} seen) — the board has settled; stopping the burst`);
          break;
        }
        if (!continuous && runToEnd && cycleClosed && elapsedMs >= floorMs) {
          console.log(`[animated] cycle closed after ${(elapsedMs / 1000).toFixed(1)}s (${order.length} screens); stopping the burst`);
          break;
        }
        // Sleep to a fixed grid, not `interval - work`: per-frame overshoot would otherwise accumulate and a
        // loaded runner films fewer frames than the floor window holds. A stalled frame skips, not bunches.
        // End on the frame that would land past the ceiling rather than declining to sleep for it: declining
        // left the loop spinning at whatever rate the screenshots came back, filming junk into the tail of
        // the clip (measured on the python twin: 2487 frames in a 150ms window).
        nextAt = Math.max(nextAt + intervalMs, Date.now());
        if (nextAt - t0 >= ceilingMs) break;
        const wait = nextAt - Date.now();
        if (wait > 0) await delay(wait);
      }
    })();
    let ended = false;
    let endedAtMs = 0;
    loop.then(() => { ended = true; endedAtMs = elapsed(); }, () => { ended = true; endedAtMs = elapsed(); });

    return {
      moved: () => cycleClosed || flashed,
      heldStill: () => order.length === 1 && !flashed && !blanks.size,
      screensSeen: () => order.length,
      stableFrame: () => lastFrame,

      /** Static once the picture has held for the settle window; animated once a screen came back or enough arrived. */
      ready: async () => {
        const settleWindowMs = Math.max(2 * intervalMs, (cfg.settleFrames ?? 2) * (cfg.settlePollMs ?? 220));
        const earlyScreens = Math.max(2, cfg.animatedMotionStreak ?? 5);
        for (;;) {
          if (cycleClosed || flashed) { console.log('[animated] a screen came back — recording it'); return SettleVerdict.ANIMATED; }
          if (order.length >= earlyScreens) {
            console.log(`[animated] ${order.length} screens in ${(elapsed() / 1000).toFixed(1)}s and still arriving — recording it`);
            return SettleVerdict.ANIMATED;
          }
          if (elapsed() >= settleWindowMs && elapsed() - lastChangeMs >= settleWindowMs) return SettleVerdict.SETTLED;
          if (ended || stopped) return order.length > 1 ? SettleVerdict.ANIMATED : SettleVerdict.SETTLED;
          await delay(intervalMs);
        }
      },

      /** Wait until the recording can answer "is it cycling": a closed cycle, a settled board, or endless new screens. */
      verdict: async () => {
        let animating = false;
        let why = 'a screen came back';
        while (!cycleClosed && !flashed && !ended && !stopped) {
          const elapsedMs = elapsed();
          if (elapsedMs >= floorMs) {
            if (Date.now() - lastNewAt >= floorMs) { why = 'no new screen for a full floor window — it moved once and settled'; break; }
            if (order.length > BURST_ANIMATED_SCREENS) { animating = true; why = `${order.length} screens and still arriving — animating continuously`; break; }
          }
          await delay(intervalMs);
        }
        // A RECORDING THAT HAS ENDED STILL ANSWERS THE QUESTION, by the same rule and off its own clock
        // rather than the wall's. The loop above only reads a film that is still rolling, so an ask that
        // outlived the recording turned every finished film into "still" — and a board that cycles, filmed
        // for its whole window, was then answered from one screen, clicked, and refused.
        if (!cycleClosed && !animating && ended && order.length > BURST_ANIMATED_SCREENS
            && endedAtMs - lastNewMs < floorMs) {
          animating = true;
          why = `${order.length} screens and still arriving when the recording ended`;
        }
        const moved = cycleClosed || flashed || animating;
        if (!moved && (ended || stopped)) why = ended ? 'the recording ended' : 'abandoned';
        console.log(`[animated] burst verdict after ${(elapsed() / 1000).toFixed(1)}s: ${moved ? 'ANIMATED' : 'still'} (${order.length} screens; ${why})`);
        return moved;
      },

      /**
       * Resolve once the film holds something worth slicing: a closed cycle, or a board that has shown
       * nothing new for a floor window. The same two conditions `finish()` stops on — read, not acted on,
       * so a continuous film can be sliced repeatedly without ever being ended.
       */
      settledOrCycled: async () => {
        runToEnd = true;
        // HOW LONG TO WAIT BEFORE SLICING, which is NOT how long the camera may run. Those are different
        // quantities and conflating them cost a board 121.9s against a 20s gate ceiling: a film that never
        // cycles and never settles held the first slice until the CAMERA's ceiling. The wait keeps the
        // burst ceiling it always had; the camera keeps running afterwards regardless.
        const waitUntil = Math.max(floorMs, cfg.videoBurstMaxMs ?? 12_000);
        // Nothing has been answered on this board yet, so there is a cycle to go and find.
        const firstSlice = cutAt === filmStart;
        while (!ended && !stopped) {
          // A screen from before our answer came back: the board was NOT replaced, so the film already in
          // hand describes the board that is on screen and there is nothing left to wait for. This is the
          // common case and it costs a frame, not a window.
          if (sawPreCut) return;
          const segMs = Date.now() - cutT0;
          if (segMs >= floorMs) {
            if (segCycled) return;
            if (Date.now() - lastNewAt >= floorMs) return;
            // A board that never repeated a screen BEFORE our answer will not start now: there is no cycle
            // to wait for and no replacement it could prove, so the film in hand is everything there is to
            // know and waiting out the ceiling every round is pure cost. Measured: one such board took
            // 110.3s that way, against a 49s gate ceiling.
            if (!firstSlice && !cycleClosed) return;
          }
          if (segMs >= waitUntil) {
            console.log(`[animated] no cycle and no settle in ${(segMs / 1000).toFixed(1)}s — slicing what the film holds`);
            return;
          }
          await delay(intervalMs);
        }
      },

      /**
       * Our answer is about to land, so this frame is the boundary: everything after it is whatever board
       * the vendor leaves behind, which may not be the one filmed up to here. Only a screen from before the
       * boundary coming back proves it is still the same board — see `snapshot`.
       */
      pause: () => {
        paused = true;
        cutAt = seq;
        sawPreCut = false;
        segCycled = false;
      },

      resume: () => {
        paused = false;
        nextAt = Date.now();
        cutT0 = Date.now();
        lastNewAt = Date.now();
        hangAt = Date.now() + burstHangDeadlineMs(cfg);
      },

      /**
       * A stable copy of everything filmed so far, WITHOUT ending the recording.
       *
       * Hardlinked rather than copied: the slicer wants a directory it can sort by name and read to the end,
       * and handing it the live one would have it read a directory being written underneath it — a frame
       * half-flushed reads as a corrupt PNG, and a frame arriving mid-sort shifts every index after it.
       * Links are near-free on the same filesystem, which is why this can be afforded once a round.
       */
      snapshot: async () => {
        if (cfg.videoSolveEnabled !== false && !this.videoBudgetGranted) {
          this.videoBudgetGranted = true;
          this.videoBudgetMs = (cfg.videoBurstMaxMs ?? 12_000) + (cfg.keyframeWaitTimeoutMs ?? SOLVE_DEFAULTS.keyframeWaitTimeoutMs) + (cfg.videoExtraInferenceMs ?? 8000);
        }
        const names = fs.readdirSync(dir).filter((f) => f.endsWith('.png')).sort();
        if (!names.length) {
          const e: any = new Error('ANIMATED_CHALLENGE: could not record the animated challenge (no frame screenshotted).');
          e.animated = true;
          // Not a verdict about the board — a still photographs fine. A widget that would not screenshot for a
          // whole window is usually closing because the answer was accepted, so the loop asks before it counts
          // the round. A board proven animated keeps that verdict, and is filmed again rather than read as a still.
          throw e;
        }
        const out = fs.mkdtempSync(path.join(os.tmpdir(), 'ck_slice_'));
        // ONE FILM, ONE BOARD. Frames from a board the vendor has already replaced name screens that no
        // longer exist: the model answers with one, the widget never shows it, and the click waits out
        // `keyframeWaitTimeoutMs` for a picture that is gone. So a film whose board was replaced is read
        // from the cut; one whose screens kept coming back is read whole, which is the point of filming on.
        // The LAST name can be the frame currently being written. Dropping it costs one sample and removes
        // the only torn read this can have.
        // Cut ONLY on proof of a replacement: this board repeats, and nothing it repeats was in the film.
        // Defaulting the other way threw away the whole film on every board that never repeats a screen —
        // exactly the boards a film running the whole solve exists to accumulate.
        let from = (!sawPreCut && segCycled) ? cutAt : filmStart;
        if (names.length - 1 - from < 1) from = filmStart;
        // Committed: a board that was replaced stays replaced, so a repeat two rounds later cannot pull its
        // screens back into the film.
        if (from !== filmStart) { filmStart = from; filmT0 = cutT0; }
        for (const n of names.slice(from, -1)) {
          try { fs.linkSync(path.join(dir, n), path.join(out, n)); } catch { fs.copyFileSync(path.join(dir, n), path.join(out, n)); }
        }
        const burstMs = Math.max(1, Date.now() - filmT0);
        this.lastBurstFps = (names.length - 1 - from) / (burstMs / 1000);
        const animating = order.length > BURST_ANIMATED_SCREENS && Date.now() - lastNewAt < floorMs;
        console.log(`[animated] sliced ${names.length - 1 - from} of ${captured} frames filmed over ${(burstMs / 1000).toFixed(1)}s (${order.length} screens)${from ? ' since the board was replaced' : ''} -> ${out}`);
        return { dir: out, moved: cycleClosed || sawPreCut || animating };
      },

      abandon: async () => {
        stopped = true;
        try { await loop; } catch { /* the recording never fails a solve */ }
        rmdir(dir);
      },

      /** Run to the end of the cycle; the escalation buys its own budget once per solve. */
      finish: async () => {
        runToEnd = true;
        if (cfg.videoSolveEnabled !== false && !this.videoBudgetGranted) {
          this.videoBudgetGranted = true;
          this.videoBudgetMs = (cfg.videoBurstMaxMs ?? 12_000) + (cfg.keyframeWaitTimeoutMs ?? SOLVE_DEFAULTS.keyframeWaitTimeoutMs) + (cfg.videoExtraInferenceMs ?? 8000);
        }
        try { await loop; } catch { /* fall through to the captured-count check */ }
        if (!captured) {
          rmdir(dir);
          const e: any = new Error('ANIMATED_CHALLENGE: could not record the animated challenge (no frame screenshotted).');
          e.animated = true;
          // Not a verdict about the board — a still photographs fine. A widget that would not screenshot for a
          // whole window is usually closing because the answer was accepted, so the loop asks before it counts
          // the round. A board proven animated keeps that verdict, and is filmed again rather than read as a still.
          throw e;
        }
        const burstMs = Math.max(1, elapsed());
        this.lastBurstFps = captured / (burstMs / 1000);
        const animating = order.length > BURST_ANIMATED_SCREENS && Date.now() - lastNewAt < floorMs;
        console.log(`[animated] recorded ${captured} frames in ${(burstMs / 1000).toFixed(1)}s (${this.lastBurstFps.toFixed(1)}fps) -> ${dir}`);
        return { dir, moved: cycleClosed || flashed || animating };
      },
    };
  }

  /** Slice a burst into keyframes and solve them in one model request. The frame number is the guard. */
  private async getAnimatedSolution(framesDir: string): Promise<CliResponse> {
    const { cliRoot, py } = this.resolveCli();
    const { apiKey } = this;
    const m = this.modelName(cliRoot);
    const args = ['-m', 'captchakraken.cli', 'solve-animated', '--frames-dir', framesDir,
      '--fps', String(this.lastBurstFps ?? this.config.videoBurstFps ?? 10), ...(m ? ['--model', m] : [])];
    try {
      const { stdout, stderr } = await execFileAsync(py, args, { cwd: cliRoot, env: this.solveEnvironment(cliRoot, apiKey), maxBuffer: 10 * 1024 * 1024, timeout: this.askTimeoutMs(), killSignal: 'SIGKILL' });
      if (stderr) console.error('CaptchaKraken CLI stderr:', stderr);
      const parsed = JSON.parse(stdout.trim());
      if (parsed.keyframe_mode != null && !isOneOf(KeyframeMode, parsed.keyframe_mode)) throw new Error(`engine reported an unknown keyframe_mode '${parsed.keyframe_mode}'`);
      this.keyframeMode = parsed.keyframe_mode ?? null;
      this.keyframeSteadyScreens = parsed.steady_screens ?? 0;
      console.log(`[animated] ${parsed.source_frames} frames -> ${(parsed.keyframes ?? []).length} keyframe(s) (mode=${parsed.keyframe_mode})`);
      return { actions: parsed.actions ?? [], token_usage: parsed.token_usage ?? [] };
    } catch (error: any) {
      throw this.cliError(error, 'Cannot solve this animated captcha', 'Failed to execute the animated captcha solver');
    }
  }

  /** The routing values and the credential travel in the environment, never in argv. */
  private solveEnvironment(cliRoot: string, apiKey: string | undefined): NodeJS.ProcessEnv {
    return solveEnv(cliEnv(cliRoot, this.routingEnv()), apiKey);
  }

  /** Exit 2 is an unsupported puzzle, exit 3 the hosted API's own refusal; both are relayed, not reworded. */
  private cliError(error: any, unsupportedMessage: string, failMessage: string): Error {
    const stderr: string = error.stderr ?? '';
    if (/"unsupported"\s*:\s*true/.test(stderr)) {
      const e = new Error(`UNSUPPORTED_CAPTCHA: ${unsupportedMessage}`);
      (e as any).unsupported = true;
      return e;
    }
    const apiError = parseApiError(stderr);
    if (apiError) return apiError;
    console.error(`${failMessage}:`, error);
    if (error.stdout) console.log('CLI stdout on error:', error.stdout);
    if (error.stderr) console.error('CLI stderr on error:', error.stderr);
    return new Error(`${failMessage}: ${error.message}`);
  }

  /** Does the chosen keyframe's answer area appear in a sibling keyframe of the same clip? */
  private async answerRegionRecurs(keyframePath: string, cx: number, cy: number): Promise<boolean> {
    let siblings: string[] = [];
    try {
      const dir = path.dirname(keyframePath);
      const base = path.basename(keyframePath);
      const prefix = base.replace(/_\d+\.png$/i, '_');
      if (prefix === base) return false;
      siblings = fs.readdirSync(dir).filter((f) => f.startsWith(prefix) && f.toLowerCase().endsWith('.png')).map((f) => path.join(dir, f)).filter((f) => f !== keyframePath);
    } catch {
      return false;
    }
    for (const other of siblings) {
      const r = await this.runCvTool('match-region', { ref: keyframePath, live: other, cx, cy }, ['match-region', keyframePath, other, String(cx), String(cy)]);
      if (r && r.match === true) return true;
    }
    return false;
  }

  /** Hold until the widget looks like the keyframe around the action point, or the wait is spent. */
  private async waitForKeyframe(captchaElement: ElementHandle, keyframePath: string, cx: number, cy: number): Promise<boolean> {
    const steady = this.keyframeSteadyScreens >= 2;
    if (!steady && !(await this.answerRegionRecurs(keyframePath, cx, cy))) {
      console.log(`[animated] clip sits on ${this.keyframeSteadyScreens} steady screen(s) and the answer area is unique to the chosen frame; acting on it without waiting`);
      return false;
    }
    const fullTimeout = this.config.keyframeWaitTimeoutMs ?? SOLVE_DEFAULTS.keyframeWaitTimeoutMs;
    const timeout = steady ? fullTimeout : Math.min(fullTimeout, this.config.videoBurstDurationMs ?? 4000);
    const interval = this.config.keyframeWaitPollMs ?? 120;
    const deadline = Math.min(Date.now() + timeout, this.solveDeadlineAt || Number.MAX_SAFE_INTEGER);
    const probe = tmp('ck_kfwait');
    let polls = 0;
    let best = 1;
    try {
      while (Date.now() < deadline) {
        try {
          await this.shot(captchaElement, probe, this.config.elementScreenshotTimeoutMs ?? 8000, 'allow');
          const r = await this.runCvTool('match-region', { ref: keyframePath, live: probe, cx, cy }, ['match-region', keyframePath, probe, String(cx), String(cy)]);
          if (typeof r?.diff === 'number') best = Math.min(best, r.diff);
          if (r?.match) {
            console.log(`[animated] widget matched the chosen keyframe (diff=${r.diff.toFixed(4)})`);
            return true;
          }
          polls++;
          if (polls >= NOT_THIS_BOARD_POLLS && best > NOT_THIS_BOARD_DIFF) {
            console.log(`[animated] the widget no longer resembles the recorded board (best diff=${best.toFixed(4)} over ${polls} polls); not waiting out the budget`);
            this.discardAnimatedPlan();
            await this.stopAnimatedFilm();
            return false;
          }
        } catch { /* a failed probe is one lost poll */ }
        await delay(interval);
      }
    } finally {
      unlink(probe);
    }
    this.discardAnimatedPlan();
    await this.stopAnimatedFilm();
    console.log(`[animated] widget never matched the chosen keyframe within ${timeout}ms (closest diff=${best.toFixed(4)}); clicking on the model's coordinates anyway, and recording afresh next round`);
    return false;
  }

  private dropPointerHistory(): void {
    for (const screen of this.pointerHistory) unlink(screen);
    this.pointerHistory = [];
  }

  /** A click board with no Verify submits itself at a count, so a plan of any other count leaves its tiles ticked
   *  and never submits, and the next plan's clicks untick them. */
  private keepPlansOfThisManyClicks(plan: any[]): void {
    const count = clickCount(plan);
    if (count === null) return;
    this.submitsAtClicks = count;
    this.holdFallbacksToSubmitCount();
  }

  /**
   * The count is the board's, not one answer's: every plan queued for the board is held to it, the ones a later
   * answer brings included. Applied once, a re-ask's fresh queue had a one-click plan pressed onto a board that
   * submits at two; its mark stayed, the next plan's first press completed the pair, and its second press was
   * refused (Tier 3, Yidun 点击两下, both ports, 2026-11-15).
   */
  private holdFallbacksToSubmitCount(): void {
    const count = this.submitsAtClicks;
    if (count === null) return;
    this.fallbackPlans = this.fallbackPlans.filter((other) => [null, count].includes(clickCount(other)));
  }

  private resetSolveState(): void {
    this.solutionCache.clear();
    this.fallbackPlans = [];
    this.fallbackBoardHash = null;
    this.fallbackArmed = false;
    this.submitsAtClicks = null;
    this.marks = [];
    this.dropPointerHistory();
    this.repeatedAnswerSeen = false;
    this.filmCutShort = false;
    this.knownAnimated = false;
    this.animatedProbeDone = false;
    this.discardAnimatedPlan();
    this.lastSubmitFrameHash = null;
    this.submittedOnBoard = false;
    this.keyframeMode = null;
    this.keyframeSteadyScreens = 0;
    this.solveDeadlineAt = 0;
    this.lastAnswerSig = null;
    this.triedAnswers.clear();
    this.refreshedBoards.clear();
    this.noProgressRounds = 0;
    this.videoBudgetMs = 0;
    this.videoBudgetGranted = false;
  }

  /**
   * Keyed on the BOARD and the retry mode, not the answer alone. A paged puzzle's next arrow sits at the
   * same point on every page, so a signature over the actions alone would call a correct page turn a
   * repeated answer and stop pressing it.
   */
  private static answerSignature(actions: any[], retryMode: RetryMode | null, boardHash: string | null): string | null {
    const round3 = (v: any): any => typeof v === 'number' ? Math.round(v * 1000) / 1000 : Array.isArray(v) ? v.map(round3) : v ?? null;
    try {
      return JSON.stringify([boardHash, retryMode ?? null, actions.map((a: any) => [a?.action ?? null, round3(a?.target_bounding_boxes),
        round3(a?.target_bounding_box), round3(a?.target_coordinates), round3(a?.source_bounding_box), a?.text ?? null])]);
    } catch {
      return null;
    }
  }

  /** The recording still stands; dropping only the refused answer makes the retry an inference, not a burst. */
  private invalidateAnimatedAnswer(): void {
    const plan = this.animatedPlan;
    if (plan?.response) this.animatedPlan = { burstDir: plan.burstDir, response: null };
  }

  /** True when this answer already ran and changed nothing: re-ask, and let the recording path have a go. */
  private noteAnswer(actions: any[], retryMode: RetryMode | null, boardHash: string | null = null): boolean {
    if (!this.boardStayedSilent() || boardHash === null || boardHash === this.unmarkedBoard) this.marks = [];
    const sig = CaptchaKrakenSolver.answerSignature(actions, retryMode, boardHash);
    // A refresh asks for a different board, so the same refresh twice is two boards, not a refused answer. An
    // answer that could not be signed could not be read either, and is not looked into.
    if (sig !== null && actions.some((a) => a?.action === ActionKind.REFRESH)) {
      this.noProgressRounds = 0;
      this.lastAnswerSig = null;
      this.marks = [];
      if (boardHash !== null) this.refreshedBoards.add(boardHash);
      return false;
    }
    // A vendor can deal the same picture again, which clears the plans but not what was pressed on it. A paged
    // puzzle is exempt: coming back to a page after the others is a new question, because the history differs.
    const tried = sig !== null && boardHash !== null && !this.pointerHistory.length && this.triedAnswers.has(sig);
    if (sig !== null && (sig === this.lastAnswerSig || tried || this.isAllMarked(actions))) {
      this.noProgressRounds++;
      console.log(`[no-progress] the model returned the same answer again (${this.noProgressRounds} in a row) — the previous one already ran and changed nothing`);
      // A re-ask never reaches the wire while the cached animated answer stands in front of it.
      this.invalidateAnimatedAnswer();
      this.repeatedAnswerSeen = true;
      // The plan at the front of the queue ran and changed nothing. A board that said nothing to its server has
      // refused nothing, though, and another plan is one more press.
      this.fallbackArmed = !this.boardStayedSilent();
      return true;
    }
    this.noProgressRounds = 0;
    this.lastAnswerSig = sig;
    if (sig !== null) this.triedAnswers.add(sig);
    this.exchangesAtAnswer = this.verdicts?.exchanges ?? 0;
    return false;
  }

  private isMarked([x, y]: [number, number]): boolean {
    return this.marks.some(([mx, my]) => Math.abs(x - mx) <= SAME_MARK && Math.abs(y - my) <= SAME_MARK);
  }

  private isAllMarked(actions: any[]): boolean {
    return this.marks.length > 0 && actions.length > 0
      && actions.map(clickPoints).every((points) => points.length > 0 && points.every((at) => this.isMarked(at)));
  }

  /** The answer without the clicks that already stand on the board: pressing one again takes it off. */
  private withoutStandingMarks(actions: any[]): any[] {
    return actions.filter((a) => !this.isAllMarked([a])).map((a) => (clickPoints(a).length && a.target_bounding_boxes?.length
      ? { ...a, target_bounding_boxes: a.target_bounding_boxes.filter((b: Corners) => !this.isMarked(bboxCenter(b))) } : a));
  }

  private rememberMarks(actions: any[], boardHash: string): void {
    if (!this.marks.length) this.unmarkedBoard = boardHash;
    this.marks.push(...actions.flatMap(clickPoints));
  }

  /** Whether the round after a repeat can differ. At temperature 0 the same question gets the same answer, so it
   *  takes a different question (a retry mode, a film) or one of the model's other plans. */
  private anotherMoveLeft(retryMode: RetryMode | null): boolean {
    return !!retryMode || this.knownAnimated
      || (this.config.videoSolveEnabled !== false && this.repeatedAnswerSeen && !this.animatedProbeDone)
      || (this.fallbackArmed && this.fallbackPlans.length > 0);
  }

  private boardStayedSilent(): boolean {
    const log = this.verdicts;
    return !!log?.listening && log.exchanges === this.exchangesAtAnswer;
  }

  /**
   * The board's identity, from a photograph of its own: a filmed frame of an unchanged board differs in bytes, and so
   * does one wearing the vendor's verdict message, a toast that comes and goes over the same board (see
   * TRIBAL_KNOWLEDGE.md). The message is left out of the picture, not waited out.
   */
  private async boardHash(element: any): Promise<string> {
    const plain = tmp('board');
    try {
      await this.shot(element, plain, this.config.elementScreenshotTimeoutMs ?? 8000, 'disabled', this.feedbackHidden);
      return sha1(plain);
    } finally {
      fs.rmSync(plain, { force: true });
    }
  }

  /** A cache hit costs no inference, and means the answer already ran: the board cycles. */
  private async answerFor(cacheKey: string, ask: () => Promise<CliResponse>): Promise<CliResponse> {
    const cached = this.solutionCache.get(cacheKey);
    if (cached) {
      console.log('[dedup] this exact picture was already answered and the answer already ran — the challenge is cycling, not still; re-solving it as animated.');
      this.repeatedAnswerSeen = true;
      return { ...cached, token_usage: [] };
    }
    const fresh = await ask();
    this.solutionCache.set(cacheKey, fresh);
    return fresh;
  }

  /**
   * Drop the ANSWER, keep the camera.
   *
   * The two are deliberately separable. An answer the widget refused is spent — reusing it just presses the
   * same wrong thing until the no-progress fence trips, three rounds in, with half the budget unspent. The
   * film is the opposite: every second it keeps running makes the next slice a better question. So a
   * refusal discards this and leaves `animatedFilm` alone; only a board that is GONE stops the camera.
   */
  private discardAnimatedPlan(): void {
    const dir = this.animatedPlan?.burstDir;
    this.animatedPlan = null;
    if (dir && fs.existsSync(dir)) rmdir(dir);
  }

  /** The board is gone: its film can never describe the next one, so end it and free the frames. */
  private async stopAnimatedFilm(): Promise<void> {
    const film = this.animatedFilm;
    this.animatedFilm = null;
    // The plan's slice goes too. This runs from the solve's `finally`, so on a thrown solve it is the only
    // thing that will, and a slice directory left behind is frames on what is a tmpfs on plenty of boxes.
    this.discardAnimatedPlan();
    if (film) await film.abandon();
  }

  /** Static or animated, decided by filming once. The film stays running for the branch that uses it. */
  private async classifyByRecording(el: ElementHandle): Promise<SettleVerdict> {
    // Only on an untouched board: after a click the film cannot tell the board's own motion from our feedback.
    if (this.actedOnBoard) return SettleVerdict.SETTLED;
    await this.releasePendingBurst();
    const rec = this.startKeyframeBurst(el);
    const kind = await this.ph(Phase.SETTLE, () => rec.ready());
    this.pendingBurst = rec;
    return kind;
  }

  private async releasePendingBurst(): Promise<void> {
    const rec = this.pendingBurst;
    this.pendingBurst = null;
    if (rec) await rec.abandon();
  }

  private shouldSpeculate(puzzleSource: Vendor, textMode: boolean, dealtMotion: boolean | null = null): boolean {
    if (this.config.videoSolveEnabled === false) return false;
    if (this.config.speculativeBurstEnabled === false) return false;
    if (this.actedOnBoard) return false;
    // reCAPTCHA's dynamic 3x3 replaces tiles in place: a burst there films a fade and calls it a cycle.
    if (puzzleSource === Vendor.RECAPTCHA) return false;
    if (textMode) return false;
    // A vendor whose boards are all stills is asked at once: filming it cost every slider and hold 4s of a 15s
    // budget (measured on the 5.0 Tier 3 run), and a still answer that fails earns the film next round.
    if (this.sel.selectors[puzzleSource]?.stillsOnly) return false;
    // So is a board its vendor dealt as a still file; the burst stays for every board no network has described.
    if (dealtMotion === false) return false;
    return true;
  }

  /** One second look per solve: a repeated answer arms it, and the recording it takes spends it. */
  private shouldRetryAsAnimated(puzzleSource: Vendor): boolean {
    return (this.repeatedAnswerSeen || this.filmCutShort) && !this.animatedProbeDone
      && puzzleSource !== Vendor.RECAPTCHA && this.config.videoSolveEnabled !== false;
  }

  private async getSolution(imagePath: string, puzzleSource: Vendor = Vendor.UNKNOWN, retryMode: RetryMode | null = null, textMode = false): Promise<CliResponse> {
    let cacheKey: string | null = null;
    try {
      cacheKey = `${sha1(imagePath)}|${puzzleSource}|${retryMode ?? ''}|${textMode ? 'text' : ''}`;
    } catch {
      cacheKey = null;
    }
    const ask = () => this.askModel(imagePath, puzzleSource, retryMode, textMode).catch((e: any) => {
      // No answer is an empty plan, which presses Skip for a new board. An empty text box is a wrong answer.
      if (!e?.unsupported || textMode) throw e;
      return { actions: [], token_usage: [] };
    });
    return cacheKey ? this.answerFor(cacheKey, ask) : ask();
  }

  /** One inference through the CLI. */
  private async askModel(imagePath: string, puzzleSource: Vendor = Vendor.UNKNOWN, retryMode: RetryMode | null = null, textMode = false): Promise<CliResponse> {
    const { cliRoot, py } = this.resolveCli();
    const { apiKey } = this;
    const args = buildSolveArgs({ imagePath, model: this.modelName(cliRoot), puzzleSource, retryMode, textMode,
      expert: this.config.expert, history: this.pointerHistory });
    console.log(`Executing CaptchaKraken CLI: ${redactCommand([py, ...args].join(' '), apiKey)}`);
    try {
      const { stdout, stderr } = await execFileAsync(py, args, { cwd: cliRoot, env: this.solveEnvironment(cliRoot, apiKey), maxBuffer: 10 * 1024 * 1024, timeout: this.askTimeoutMs(), killSignal: 'SIGKILL' });
      console.log('CaptchaKraken CLI stdout:', stdout);
      if (stderr) console.error('CaptchaKraken CLI stderr:', stderr);
      if (!stdout.trim()) throw new Error(`CLI returned empty output. Stderr: ${stderr}`);
      return parseSolveOutput(stdout);
    } catch (error: any) {
      throw this.cliError(error, 'Cannot solve this kind of captcha', 'Failed to execute captcha solver CLI');
    }
  }

  /** Re-solve when the frame changed during inference; twice means the board cycles. */
  private async solveFrameFreshnessGuarded(captchaElement: ElementHandle, initialShot: string,
                                           runQuery: (imagePath: string) => Promise<CliResponse>,
                                           opts: { recordingInFlight?: boolean } = {}): Promise<CliResponse> {
    const enabled = this.config.staleFrameReSolveEnabled !== false;
    const threshold = this.config.staleFrameDiffThreshold ?? 0.02;
    const maxReSolves = this.config.maxStaleFrameReSolves ?? 2;
    const ownedFrames: string[] = [];
    const mergedUsage: TokenUsage[] = [];
    // The movement question is asked against a live anchor: the model's shot was taken with animations frozen.
    const liveAnchor = tmp('ck_move');
    try {
      let currentPath = initialShot;
      let haveAnchor = false;
      try {
        await this.shot(captchaElement, liveAnchor, 2500, 'allow');
        haveAnchor = true;
      } catch { /* no anchor, no movement check */ }
      // The idle wander hovers the board while the model reads it, and a board reacting to our pointer has not moved
      // by itself: once we have touched it since the anchor, a change is no evidence that it cycles.
      const anchoredAt = Date.now();
      const untouched = () => this.lastInputAt < anchoredAt;

      let response = await runQuery(currentPath);
      mergedUsage.push(...response.token_usage);
      if (!enabled) return response;

      if (!this.actedOnBoard && !this.repeatedAnswerSeen && haveAnchor && untouched()
          && await this.captchaFrameChangedSince(captchaElement, liveAnchor, MOVED_DURING_INFERENCE_DIFF, 'allow')) {
        this.repeatedAnswerSeen = true;
        console.log('[freshness] the widget moved while the model was reading it, with nothing clicked — recording it rather than answering another still.');
      }
      // While a speculative burst is filming, the film is the better answer to "the screen changed".
      if (opts.recordingInFlight) return { ...response, token_usage: mergedUsage };

      let changedDuringInference = 0;
      for (let i = 0; i < maxReSolves; i++) {
        if (!(await this.captchaFrameChangedSince(captchaElement, currentPath, threshold))) break;
        if (++changedDuringInference >= 2 && !this.actedOnBoard && untouched()) {
          this.repeatedAnswerSeen = true;
          console.log('[freshness] the frame changed twice during inference with nothing clicked — this board cycles; recording it rather than re-solving a screen that has gone.');
          return { ...response, token_usage: mergedUsage };
        }
        await this.waitForBoardPainted(captchaElement);
        const fresh = tmp(`freshsolve_${Date.now()}`);
        try {
          await this.shot(captchaElement, fresh);
        } catch {
          break;
        }
        ownedFrames.push(fresh);
        console.log(`[freshness] captcha frame changed during inference (re-solve ${i + 1}/${maxReSolves}); re-querying on the developed frame.`);
        currentPath = fresh;
        response = await runQuery(currentPath);
        mergedUsage.push(...response.token_usage);
      }
      return { ...response, token_usage: mergedUsage };
    } finally {
      unlink(liveAnchor);
      for (const f of ownedFrames) unlink(f);
    }
  }

  private async captchaFrameChangedSince(captchaElement: ElementHandle, priorPath: string, threshold: number, _animations: 'allow' | 'disabled' = 'disabled'): Promise<boolean> {
    const probe = tmp('freshcheck');
    try {
      await this.shot(captchaElement, probe);
      const res = await this.runCvTool('check-movement', { a: priorPath, b: probe, threshold }, ['check-movement', priorPath, probe, String(threshold)]);
      return !!(res && res.has_movement);
    } catch {
      return false;
    } finally {
      unlink(probe);
    }
  }

  private async elementFrameHash(el: ElementHandle): Promise<string | null> {
    const f = tmp('fh');
    try {
      await this.shot(el, f);
      return sha1(f);
    } catch {
      return null;
    } finally {
      unlink(f);
    }
  }

  /** Poll until the pixels stop changing. `motionStreak` exits early: rotating_obj_video changes every 133-171ms and once spent 4.5s proving it. */
  private async waitForElementSettled(el: ElementHandle, opts?: { pollMs?: number; settleFrames?: number; maxMs?: number; animatedAfterMs?: number; motionStreak?: number; threshold?: number }): Promise<SettleVerdict> {
    const cfg = this.config;
    const pollMs = opts?.pollMs ?? cfg.settlePollMs ?? 220;
    const settleFrames = opts?.settleFrames ?? cfg.settleFrames ?? 2;
    const maxMs = opts?.maxMs ?? cfg.settleTimeoutMs ?? 9000;
    const animatedAfterMs = opts?.animatedAfterMs ?? cfg.animatedChallengeAfterMs ?? 4500;
    const motionStreak = opts?.motionStreak ?? cfg.animatedMotionStreak ?? 5;
    const threshold = opts?.threshold ?? cfg.settleDiffThreshold ?? 0.01;
    const start = Date.now();
    let prev: string | null = null;
    let stillStreak = 0;
    let movedStreak = 0;
    const frames: string[] = [];
    try {
      while (Date.now() - start < maxMs) {
        const f = tmp('settle');
        try { await this.shot(el, f); } catch { await delay(pollMs); continue; }
        frames.push(f);
        if (prev) {
          const res = await this.runCvTool('check-movement', { a: prev, b: f, threshold }, ['check-movement', prev, f, String(threshold)]);
          const moved = !!(res && res.has_movement);
          stillStreak = moved ? 0 : stillStreak + 1;
          movedStreak = moved ? movedStreak + 1 : 0;
          unlink(frames.shift());
          if (stillStreak >= settleFrames) return SettleVerdict.SETTLED;
          if (moved && (Date.now() - start) >= animatedAfterMs) return SettleVerdict.ANIMATED;
          if (motionStreak && movedStreak >= motionStreak) return SettleVerdict.ANIMATED;
        }
        prev = frames[frames.length - 1];
        await delay(pollMs);
      }
      return SettleVerdict.TIMEOUT;
    } finally {
      for (const f of frames) unlink(f);
    }
  }

  private async waitForChangeSince(el: ElementHandle, sinceHash: string, opts?: { pollMs?: number; maxMs?: number }): Promise<boolean> {
    const pollMs = opts?.pollMs ?? this.config.settlePollMs ?? 220;
    const maxMs = opts?.maxMs ?? this.config.postSubmitChangeTimeoutMs ?? 4000;
    const start = Date.now();
    while (Date.now() - start < maxMs) {
      const h = await this.elementFrameHash(el);
      if (h && h !== sinceHash) return true;
      await delay(pollMs);
    }
    return false;
  }

  /** Drift the cursor over the widget while `fn` (the model call) runs; cancelled the instant it resolves. */
  private async withIdleWander<T>(page: Page, element: ElementHandle, fn: () => Promise<T>): Promise<T> {
    if (this.config.idleMouseWander === false || !this.human.hovers) return fn();
    let box: Box | null = null;
    try { box = await element.boundingBox(); } catch { box = null; }
    if (!box || box.width < 20 || box.height < 20) return fn();
    const b = box;
    let stop = false;
    const waker: { fn: (() => void) | null } = { fn: null };
    const nap = (ms: number) => new Promise<void>((resolve) => {
      const timer = setTimeout(() => { waker.fn = null; resolve(); }, ms);
      waker.fn = () => { clearTimeout(timer); waker.fn = null; resolve(); };
    });
    const pad = 0.18;
    const wander = (async () => {
      await nap(120 + Math.random() * 180);
      while (!stop) {
        try {
          await this.performSmoothMove(page, b.x + b.width * (pad + Math.random() * (1 - 2 * pad)), b.y + b.height * (pad + Math.random() * (1 - 2 * pad)));
        } catch {
          break;
        }
        if (stop) break;
        await nap(180 + Math.random() * 360);
      }
    })();
    try {
      return await fn();
    } finally {
      stop = true;
      waker.fn?.();
      await wander.catch(() => {});
    }
  }

  async move(page: Page, selectorOrElement: string | ElementHandle, options: { paddingPercentage?: number } = {}): Promise<void> {
    const elem = typeof selectorOrElement === 'string'
      ? await page.waitForSelector(selectorOrElement, { state: 'visible', timeout: 10000 })
      : selectorOrElement;
    if (!elem) throw new Error(`Element not found: ${selectorOrElement}`);
    // Bounded: Playwright's default 30s stability wait hangs on an animating frame.
    try { await elem.scrollIntoViewIfNeeded({ timeout: 2000 }); } catch { /* still where boundingBox says it is */ }
    const box = await elem.boundingBox();
    if (!box) throw new Error(`Element has no bounding box: ${selectorOrElement}`);
    const padding = (options.paddingPercentage || 25) / 100;
    await this.performSmoothMove(page,
      box.x + box.width * (padding + Math.random() * (1 - 2 * padding)),
      box.y + box.height * (padding + Math.random() * (1 - 2 * padding)));
  }

  async moveAndClick(page: Page, element: ElementHandle) {
    await this.move(page, element);
    await this.gesture(() => this.human.click(page, this.human.at));
  }

  private async performSmoothMove(page: Page, x: number, y: number) {
    await this.gesture(() => this.human.move(page, [x, y]));
  }

  /**
   * The order to press a click's targets in: nearest the pointer first, unless this vendor's click puzzles can ask for
   * an order, which the model's own order then is. A vendor with no table entry keeps the model's order too.
   */
  private pressOrder<B extends readonly number[]>(bboxes: readonly B[], elementBox: Box, vendor: Vendor): B[] {
    const entry = this.sel.selectors[vendor];
    if (!entry || entry.orderedClicks) return [...bboxes];
    const centres = bboxes.map((b): [number, number] => [elementBox.x + (b[0] + b[2]) / 2 * elementBox.width, elementBox.y + (b[1] + b[3]) / 2 * elementBox.height]);
    return visitOrder(centres, this.human.at).map((i) => bboxes[i]);
  }

  /** Element-relative click point: a random spot inside the box, inset 10% off its border. */
  private clickPointFor(action: ClickAction, elementBox: Box): [number, number] | null {
    if (action.target_bounding_box) {
      const [minX, minY, maxX, maxY] = action.target_bounding_box;
      const w = (maxX - minX) * elementBox.width;
      const h = (maxY - minY) * elementBox.height;
      return [minX * elementBox.width + w * 0.1 + Math.random() * w * 0.8, minY * elementBox.height + h * 0.1 + Math.random() * h * 0.8];
    }
    if (action.target_coordinates) return [action.target_coordinates[0] * elementBox.width, action.target_coordinates[1] * elementBox.height];
    return null;
  }

  /**
   * The press point of a hold: the model's own point, the middle of its box. A hold can be on a bar narrower than that
   * box, and a random spot in it lands off the bar, or close enough to its edge that the hand's drift lets go: the
   * widget then never fills, and the same answer fails the same way.
   */
  private holdPointFor(action: HoldAction, elementBox: Box): [number, number] | null {
    if (!action.target_bounding_box) return null;
    const [minX, minY, maxX, maxY] = action.target_bounding_box;
    return [(minX + maxX) / 2 * elementBox.width, (minY + maxY) / 2 * elementBox.height];
  }

  /** Park on the target first, so only a mouse-down separates the right screen from the click. */
  private async clickWhenFrameMatches(page: Page, element: ElementHandle, action: ClickAction, elementBox: Box, awaitKeyframe: string): Promise<void> {
    const rel = this.clickPointFor(action, elementBox);
    if (!rel) {
      console.warn('Click action received without coordinates or bounding box', action);
      return;
    }
    const at: [number, number] = [elementBox.x + rel[0], elementBox.y + rel[1]];
    await this.gesture(() => this.human.move(page, at));
    await this.waitForKeyframe(element, awaitKeyframe, rel[0] / elementBox.width, rel[1] / elementBox.height);
    this.actedOnBoard = true;
    await this.gesture(() => this.human.click(page, at));
  }

  private async executeClick(page: Page, _element: ElementHandle, action: ClickAction, elementBox: Box) {
    this.actedOnBoard = true;
    const rel = this.clickPointFor(action, elementBox);
    if (!rel) {
      console.warn('Click action received without coordinates or bounding box', action);
      return;
    }
    await this.gesture(() => this.human.click(page, [elementBox.x + rel[0], elementBox.y + rel[1]]));
  }

  /**
   * Press-and-hold until the widget completes: true when it did, false when the cap ran out. Complete is the vendor's
   * done signal, the widget closing, or its picture having changed (the fill) and then sat still for HOLD_SETTLE_MS.
   * When the answer names the fill's line, the fill reaching its end is complete too: see `fillReached`. Except on a
   * widget that `completesItself` (HUMAN's button): it verifies only once it has shown its done state, and letting go
   * AT full resets it, so only its own signals end the hold.
   */
  private async executeHold(page: Page, element: ElementHandle, action: HoldAction, elementBox: Box,
                            completesItself = false): Promise<boolean> {
    this.actedOnBoard = true;
    const rel = this.holdPointFor(action, elementBox);
    if (!rel) return false;
    const first = await this.elementFrameHash(element);
    const seen = { hash: first, since: Date.now(), changed: false };
    const shots: [string, string] | null =
      action.fill_from_bounding_box && action.fill_to_bounding_box && !completesItself ? [tmp('hold_0'), tmp('hold_1')] : null;
    const looks: FillLook[] = [];
    const done = async (): Promise<boolean> => {
      if (await this.isCaptchaSolved(page)) return true;
      if (!(await element.boundingBox().catch(() => null))) return true;
      const n = looks.length;
      if (shots && (await this.fillReached(element, action, elementBox, shots, looks))) return true;
      // A look that just shot the widget is its frame too: a second screenshot per look slowed the looks enough for
      // a fast fill to pass the mark unseen between two.
      const fresh = shots && looks.length > n ? shots[n === 0 ? 0 : 1] : null;
      const h = fresh ? sha1(fresh) : await this.elementFrameHash(element);
      if (h !== seen.hash) {
        Object.assign(seen, { hash: h, since: Date.now(), changed: seen.changed || h !== first });
        return false;
      }
      return seen.changed && Date.now() - seen.since >= HOLD_SETTLE_MS;
    };
    try {
      return await this.gesture(() => hold(this.human, page, [elementBox.x + rel[0], elementBox.y + rel[1]], done, HOLD_MAX_MS));
    } finally {
      for (const f of shots ?? []) unlink(f);
    }
  }

  /**
   * One look at a held widget's fill (`fill_tracker.py` behind the CV worker): true once it reaches the answer's `to`,
   * after waiting out the tracker's `release_in` when the fill arrives between looks.
   * The first look only shoots the reference, after the press, so the button's own pressed look is not read as fill;
   * `looks` carries what each later look saw. A look that cannot be shot or read is not a release: the widget's own
   * signals still end the hold.
   */
  private async fillReached(element: ElementHandle, action: HoldAction, elementBox: Box, shots: [string, string], looks: FillLook[]): Promise<boolean> {
    const [first, current] = shots;
    const { width: w, height: h } = elementBox;
    const timeout = this.config.elementScreenshotTimeoutMs ?? 8000;
    try {
      if (!looks.length) {
        const before = performance.now() / 1000;
        await this.shot(element, first, timeout);
        looks.push({ t: (before + performance.now() / 1000) / 2, edge: null, k: this.shotScale(first, w) });
        return false;
      }
      // The shot was taken somewhere inside the call; its middle is the best guess, and the release is timed from it.
      const before = performance.now() / 1000;
      await this.shot(element, current, timeout);
      const shotAt = (before + performance.now() / 1000) / 2;
      const k = looks[0].k!;
      const history = looks.slice(1).map(({ t, edge }) => ({ t, edge }));
      const at = (b: [number, number, number, number]): number[] => [((b[0] + b[2]) / 2) * w * k, ((b[1] + b[3]) / 2) * h * k];
      const gaps = history.slice(1).map((o, i) => o.t - history[i].t);
      const request = {
        first, current, start: at(action.fill_from_bounding_box!), end: at(action.fill_to_bounding_box!), t: shotAt,
        history, first_t: looks[0].t, poll_s: gaps.length ? gaps.reduce((x, y) => x + y, 0) / gaps.length : 0.25, tol: SLIDE_TOLERANCE_PX * k,
      };
      const res = await this.runCvTool('fill-step', request, ['fill-step', JSON.stringify(request)]);
      if (!res?.observation) return false;
      looks.push(res.observation);
      if (res.release) {
        console.log(`[hold] the fill reaches its mark ${(res.release_in ?? 0).toFixed(2)}s after a look ${((res.length - res.edge) / k).toFixed(1)}px short of it`);
        const wait = (shotAt + (res.release_in ?? 0)) * 1000 - performance.now();
        if (wait > 0) await new Promise((r) => setTimeout(r, wait));
      }
      return Boolean(res.release);
    } catch {
      return false;
    }
  }

  /** Deal a new puzzle: the vendor's own control, else the model's point on one. False when there is neither. */
  private async executeRefresh(page: Page, element: ElementHandle, scope: Scope, action: RefreshAction, elementBox: Box | null): Promise<boolean> {
    const control = await this.findControl(scope, this.sel.refresh);
    if (control) {
      this.actedOnBoard = true;
      await this.moveAndClick(page, control);
    } else if (action.target_bounding_box && elementBox) {
      await this.executeClick(page, element, { action: ActionKind.CLICK, target_bounding_box: action.target_bounding_box }, elementBox);
    } else {
      console.log('The model asked for a new puzzle, and there is no control to deal one; ending the round.');
      return false;
    }
    console.log('Asked for a new puzzle instead of solving this one.');
    return true;
  }

  private async executeDrag(page: Page, _element: ElementHandle,
                            action: { source_bounding_box: [number, number, number, number]; target_bounding_box: [number, number, number, number] },
                            elementBox: Box) {
    this.actedOnBoard = true;
    const center = (bbox: [number, number, number, number]): [number, number] =>
      [elementBox.x + ((bbox[0] + bbox[2]) / 2) * elementBox.width, elementBox.y + ((bbox[1] + bbox[3]) / 2) * elementBox.height];
    await this.gesture(() => this.human.drag(page, center(action.source_bounding_box), center(action.target_bounding_box)));
  }

  /**
   * The answer's handle point, unless it sits inside its target box and on no named handle while its source sits on
   * one. A slide-to-end slider (DataDome) moves its handle and nothing else, so the handle is also the source. A model
   * never shown DataDome answered with the handle on the target and the source on the handle: the press grabbed empty
   * track and nothing moved (fixture 0/4 on 2026-11-14, client 2383fbf). The page names the handle that moves, so a
   * press goes there when the model's own point is its target. A handle away from the target is left alone: Yidun
   * names its jigsaw piece as a handle too, and pressing the piece is not a slide.
   */
  private async pressPoint(scope: Scope, elementBox: Box, handle: [number, number], seed: [number, number],
    target: [number, number, number, number]): Promise<[number, number]> {
    if (!(target[0] <= handle[0] && handle[0] <= target[2] && target[1] <= handle[1] && handle[1] <= target[3])) return handle;
    let boxes: Box[];
    try {
      const named = await handles(await visible(scope, this.sel.sliderHandle));
      boxes = (await Promise.all(named.map((el) => el.boundingBox().catch(() => null)))).filter((b): b is Box => !!b);
    } catch {
      return handle;
    }
    const on = (p: [number, number]): boolean => {
      const [x, y] = [elementBox.x + p[0], elementBox.y + p[1]];
      return boxes.some((b) => b.x <= x && x <= b.x + b.width && b.y <= y && y <= b.y + b.height);
    };
    if (on(handle) || !on(seed)) return handle;
    console.log("Slider: the answer's handle is its target, and its source is on the handle the page names; pressing that.");
    return seed;
  }

  private async findControl(scope: Scope, selectors: readonly string[]): Promise<ElementHandle | null> {
    const [first] = await visible(scope, selectors);
    return first ? handleOf(first) : null;
  }

  /**
   * The vendor's own `bar`, else the track of its first slider handle, visible with its centre outside the widget
   * element's box. The bar is what Yidun's click modes need: `.yidun_control` holds the 请依次点击 prompt that names the
   * marks and their order, and on the bare `.yidun_panel` the pointer was shown neither (live 0/6 on 2026-11-13). The
   * handle's track covers vendors that name only a handle. Either is looked for in the widget, then in its parent and grandparent: Yidun's `.yidun_slider` is in
   * `.yidun_control`, a sibling of the `.yidun_panel` the widget resolves to. A match inside the widget is passed over,
   * not taken as the answer: Yidun lists its piece (`.yidun_jigsaw`, in the panel) as a handle too. The track (the
   * handle's parent) is returned rather than the handle, whose box moves as it slides and would resize the frame.
   */
  /**
   * The element whose screenshot the model is shown for `widget`, and the text box when it is typed. This is the whole
   * of what the client PHOTOGRAPHS, kept in one place so the capture gate can check it without solving: the widget,
   * else the board its frame pads (Proton), widened by a text box beside it (BotDetect) or by the vendor's bar or
   * slider track outside it (Yidun).
   */
  private async framed(widget: Widget, frame: Frame | null, scope: Scope): Promise<{ element: ElementHandle, answerBox: ElementHandle | null }> {
    const puzzleSource = widget.vendor;
    let element: ElementHandle = widget.el;
    // A widget frame that pads its board (Proton) is photographed by the board inside it.
    const board = await this.boardInside(frame, puzzleSource);
    if (board) {
      console.log('The widget frame pads its board; photographing the board itself.');
      element = board;
    }
    // Only the DOM can tell a typed captcha from a click puzzle; hCaptcha and reCAPTCHA never type.
    const answerBox = VENDORS_WITH_BESPOKE_HANDLING.has(puzzleSource) ? null : await this.answerBox(scope, widget.at);
    if (answerBox) {
      console.log('Widget has a text box; solving as a distorted-text captcha.');
      element = withAnswerBox(element, answerBox);
    } else if (!VENDORS_WITH_BESPOKE_HANDLING.has(puzzleSource)) {
      const track = await this.trackOutside(scope, puzzleSource, element, widget.at);
      if (track) {
        console.log('The vendor bar or slider track sits outside the widget; photographing the two as one.');
        element = withAnswerBox(element, track as ElementHandle, SLIDER_TRACK_MAX_GROWTH);
      }
    }
    return { element, answerBox };
  }

  /**
   * The widget on `page` and the element the solver would photograph for it, without solving anything. For release
   * gates: whether the client finds a vendor's widget, by its selectors and URL markers, and frames the whole board,
   * is checkable on a live page at no inference cost. A checkbox widget is returned with its own element.
   */
  async capture(page: Page): Promise<{ widget: Widget, element: ElementHandle } | null> {
    const widget = await this.detectCaptcha(page);
    if (!widget) return null;
    if (widget.role === FrameRole.CHECKBOX) return { widget, element: widget.el };
    const frame = await widget.el.contentFrame();
    if (widget.vendor !== Vendor.RECAPTCHA) await this.waitForBoardPainted(widget.el);
    const { element } = await this.framed(widget, frame, frame ?? widget.at);
    return { widget, element };
  }

  /**
   * The vendor's own `board`, found in the widget's frame or a frame nested in it, or null. Proton's widget frame is
   * 682x600 with its 370x534 `.protonCaptchaContainer` centred two frames down; the pointer trained on that container,
   * and shown the padded frame it repeated one answer until the solve gave up (live 0/2 on 2026-11-13). The board is
   * drawn a moment after the frame, so it is waited for briefly.
   */
  private async boardInside(frame: Frame | null, vendor: Vendor): Promise<ElementHandle | null> {
    const own = this.sel.selectors[vendor]?.board;
    if (!own?.length || !frame) return null;
    const deadline = Date.now() + BOARD_INSIDE_WAIT_MS;
    for (;;) {
      try {
        const frames: Frame[] = [frame];
        while (frames.length) {
          const where = frames.shift()!;
          for (const found of await visible(where, own)) {
            const handle = await handleOf(found);
            if (handle && (await handle.boundingBox())) return handle;
          }
          frames.push(...(where.childFrames?.() ?? []));
        }
      } catch {
        return null;
      }
      if (Date.now() >= deadline) return null;
      await delay(DETECTION_POLL_MS);
    }
  }

  private async trackOutside(scope: Scope, vendor: Vendor, el: ElementHandle, at?: Locator | null): Promise<ElementHandle | null> {
    const mine = this.sel.selectors[vendor];
    const kinds = ([[mine?.bar, true], [mine?.sliderHandle, false]] as const).filter(([s]) => s?.length);
    if (!kinds.length) return null;
    // Widening the shot is a nicety: a scope that cannot be searched (a detached frame) leaves the shot as it was.
    try {
      const a = await el.boundingBox();
      if (!a) return null;
      for (const [own, isBar] of kinds) {
        for (const where of [scope, ...(at ? [1, 2].map((k) => at.locator(`xpath=ancestor::*[${k}]`)) : [])]) {
          for (const found of await visible(where, own!)) {
            const b = await (await handleOf(found))?.boundingBox();
            if (!b) continue;
            const cx = b.x + b.width / 2, cy = b.y + b.height / 2;
            if (cx >= a.x && cx <= a.x + a.width && cy >= a.y && cy <= a.y + a.height) continue;
            if (isBar) return handleOf(found);
            return (await handleOf(found.locator('xpath=..'))) ?? handleOf(found);
          }
        }
      }
    } catch {
      return null;
    }
    return null;
  }

  /**
   * The text box inside the widget, else a vendor-named one in its enclosing fieldset/form, never the page: the generic
   * tail outside the widget is how a captcha's answer lands in a login form's username box. The widening exists for
   * BotDetect, whose 280x50 `.BDC_CaptchaDiv` holds only the image while `#captchaCode` sits in a sibling div.
   */
  private async answerBox(scope: Scope, at?: Locator | null): Promise<ElementHandle | null> {
    const inside = await this.findControl(scope, this.sel.textInput);
    if (inside !== null || !at) return inside;
    const around = await Promise.all(['ancestor::fieldset[1]', 'ancestor::form[1]'].map((axis) => this.findControl(at.locator(`xpath=${axis}`), this.sel.textInputVendor)));
    return around.find((h) => h !== null) ?? null;
  }

  /**
   * The text box takes no answer this short, so the browser would refuse to send it and the same picture would be
   * asked about again until the solve gave up (five paid asks, ALTCHA). A new picture is dealt instead.
   */
  private async answerTooShort(scope: Scope, action: TypeAction, at?: Locator | null): Promise<boolean> {
    const field = await this.answerBox(scope, at);
    return !!field && await field.evaluate((el) => (el as HTMLInputElement).minLength) > (action.text ?? '').length;
  }

  private async executeType(page: Page, scope: Scope, action: TypeAction, at?: Locator | null): Promise<boolean> {
    this.actedOnBoard = true;
    const text = action.text ?? '';
    const field = text ? await this.answerBox(scope, at) : null;
    if (!field) {
      console.warn('Type action, but no text box in the widget; skipping.');
      return false;
    }
    await this.moveAndClick(page, field);
    const typed = await this.human.typeText(page, field, text);
    this.lastInputAt = Date.now();
    if (!typed) return false;
    console.log(`Typed ${text.length} character(s) into the captcha field.`);
    return true;
  }

  /** One look of the slide loop (`slide_tracker.py` behind the CV worker); null when the part cannot be followed. */
  private async slideStep(request: SlideStepRequest): Promise<SlideStepReply | null> {
    const res = await this.runCvTool('slide-step', request, ['slide-step', JSON.stringify(request)]);
    // A reply's `error` is the distance still to go; a failure is `{error: why}` with no position.
    if (!res?.pos) {
      console.warn(`[slide] ${res?.error ?? 'the tracker gave no answer'}; released where the handle is`);
      return null;
    }
    return res as SlideStepReply;
  }

  /** The vendor's `band` strips inside the widget, in table order; none for a vendor that names none. */
  private async bandsOf(scope: Scope, vendor: Vendor): Promise<ElementHandle[]> {
    const own = this.sel.selectors[vendor]?.band;
    return own?.length ? handles(await visible(scope, own)).catch(() => []) : [];
  }

  /** Where each band's picture sits now (`BandRead`), in page CSS px. */
  private async readBands(bands: readonly ElementHandle[]): Promise<BandRead[]> {
    return Promise.all(bands.map(async (band) => {
      const box = await band.boundingBox().catch(() => null);
      const [x, period] = await band.evaluate((el: Element) => {
        const cs = getComputedStyle(el);
        const px = (v: string) => (/^-?[\d.]+px/.test(v.trim()) ? parseFloat(v) : 0);
        return [px(cs.backgroundPositionX), px(cs.backgroundSize.split(/[\s,]/)[0] ?? '')];
      }).catch(() => [0, 0]);
      return { x: x + (box?.x ?? 0), top: box?.y ?? 0, bottom: (box?.y ?? 0) + (box?.height ?? 0), period: period || (box?.width ?? 0) };
    }));
  }

  /** Which band the probe rolled and how far it must roll in all (`bandRoll`); a zero is read again before it is believed. */
  private async bandRolling(bands: readonly ElementHandle[], rest: readonly BandRead[], seed: [number, number],
    goal: [number, number]): Promise<{ band: number; roll: number } | null> {
    let rolling = bandRoll(rest, await this.readBands(bands), seed, goal);
    if (!rolling) {
      await this.human.pause(PauseKind.PROBE);
      rolling = bandRoll(rest, await this.readBands(bands), seed, goal);
    }
    if (rolling) console.log(`[slide] band ${rolling.band + 1} of ${bands.length} rolls; it must roll ${rolling.roll.toFixed(1)}px`);
    else console.warn('[slide] no band rolled with the handle; steering by pixels');
    return rolling;
  }

  /**
   * One look of the slide loop for a band, in the tracker's terms (shot pixels): how far the rolling band has gone
   * against how far it must, and the travel that closes the gap at the roll per handle pixel seen so far.
   */
  private async bandStep(bands: readonly ElementHandle[], rest: readonly BandRead[], rolling: { band: number; roll: number },
    s: number, rolled: [number, number][], k: number, ask: { seed: number[]; bounds: number[]; tol: number }): Promise<SlideStepReply> {
    const d = ((await this.readBands(bands))[rolling.band].x - rest[rolling.band].x) * k;
    rolled.push([s, d]);
    const ss = rolled.reduce((a, [t]) => a + t * t, 0);
    const slope = ss > 0 ? rolled.reduce((a, [t, m]) => a + t * m, 0) / ss : 0;
    const gap = rolling.roll * k - d;
    const next = slope ? Math.min(Math.max(s + gap / slope, ask.bounds[0]), ask.bounds[1]) : s;
    return {
      pos: [ask.seed[0] + d, ask.seed[1]], params: [0, d, 0], error: Math.abs(gap), grabbed: false, kind: 'slide', next,
      done: Math.abs(gap) <= ask.tol, correlation: 1, observation: { s, params: [0, d, 0] },
    };
  }

  private shotScale(shot: string, cssWidth: number): number {
    const dims = readPngDimensions(shot);
    return dims && cssWidth > 0 ? dims.width / cssWidth : 1;
  }

  /**
   * Press the handle, nudge it to see what it moves, then steer that part's point onto its target. Release is the submit.
   * A generation-3 answer names all three points, so nothing is read from the page but pixels. A generation-2 answer
   * names only the target: its handle comes from the selector table and the part it moves is whatever moved most.
   * That path goes when the last generation-2 model does.
   *
   * A vendor that names `band`s (DingXiang's restore) is steered by the DOM instead: the handle rolls one of two
   * picture strips, which one and how far per handle pixel are dealt per board, and the answer's point sits on one
   * strip and its target on the other, so there is no single moving part for pixels to follow. The strips'
   * background offsets say exactly how far the one that rolls has gone.
   */
  private async executeSlide(page: Page, element: ElementHandle, scope: Scope, action: DragAction | SlideAction, elementBox: Box,
    vendor?: Vendor): Promise<boolean> {
    this.actedOnBoard = true;
    const { width: w, height: h } = elementBox;
    const at = (b: [number, number, number, number]): [number, number] => [((b[0] + b[2]) / 2) * w, ((b[1] + b[3]) / 2) * h];
    const goal = at(action.target_bounding_box);
    let handle: [number, number];
    let seed: [number, number] | null;
    if (action.action === ActionKind.SLIDE) {
      handle = at(action.handle_bounding_box);
      seed = at(action.source_bounding_box);
      const t = action.target_bounding_box;
      handle = await this.pressPoint(scope, elementBox, handle, seed, [t[0] * w, t[1] * h, t[2] * w, t[3] * h]);
    } else {
      const slider = await this.findControl(scope, this.sel.sliderHandle);
      const piece = slider ? null : await this.findControl(scope, this.sel.piece);
      const box = await (slider ?? piece)?.boundingBox().catch(() => null);
      if (!box) {
        console.warn('Slide action, but the widget has neither a slider nor a draggable piece.');
        return false;
      }
      handle = [box.x + box.width / 2 - elementBox.x, box.y + box.height / 2 - elementBox.y];
      // A piece with no track is the handle itself, and what it moves is it.
      seed = piece ? handle : null;
    }

    const press: [number, number] = [elementBox.x + handle[0], elementBox.y + handle[1]];
    const probe = goal[0] >= (seed ?? handle)[0] ? SLIDE_PROBE_PX : -SLIDE_PROBE_PX;
    const timeout = this.config.elementScreenshotTimeoutMs ?? 8000;
    const [first, probed, current] = [tmp('slide_0'), tmp('slide_1'), tmp('slide_2')];
    const bands = seed && vendor ? await this.bandsOf(scope, vendor) : [];
    try {
      await this.performSmoothMove(page, ...press);
      await this.human.press(page);
      await this.human.pause(PauseKind.GRAB);
      const rest = bands.length ? await this.readBands(bands) : null;
      await this.shot(element, first, timeout, 'disabled', undefined, 'css');
      const k = this.shotScale(first, w);
      this.human.room = seed && seed[0] === handle[0] && seed[1] === handle[1] ? undefined : slideRoom(w, handle[0], probe, 1);
      await this.performSmoothMove(page, press[0] + probe, press[1]);
      await this.human.pause(PauseKind.PROBE);
      await this.shot(element, probed, timeout, 'disabled', undefined, 'css');
      const ask = {
        first, probe: probed, probe_s: probe * k, goal: [goal[0] * k, goal[1] * k], seed: seed && [seed[0] * k, seed[1] * k],
        handle: [handle[0] * k, handle[1] * k], bounds: [-handle[0] * k, (w - handle[0]) * k], tol: SLIDE_TOLERANCE_PX * k,
      };
      let decoys = !!(vendor && this.sel.selectors[vendor]?.decoyHoles);
      const page_ = (p: [number, number]): [number, number] => [elementBox.x + p[0], elementBox.y + p[1]];
      const rolling = rest && seed ? await this.bandRolling(bands, rest, page_(seed), page_(goal)) : null;
      let look = probed;
      let s: number | [number, number] = probe * k;
      const history: SlideStepReply['observation'][] = [];
      const rolled: [number, number][] = [];
      let last: [number | [number, number], [number, number]] | null = null;
      for (let moves = 0; ; moves++) {
        const reply: SlideStepReply | null = rolling
          ? await this.bandStep(bands, rest!, rolling, s as number, rolled, k, { ...ask, seed: ask.seed! })
          : await this.slideStep({ ...ask, current: look, s, history, ...(decoys && { decoys }) });
        if (!reply) break;
        if (decoys && reply.goal) {
          // Checked once, on the first look; every later one steers for the hole that look settled on.
          if (Math.hypot(reply.goal[0] - ask.goal[0], reply.goal[1] - ask.goal[1]) > ask.tol) {
            console.warn(`[slide] the piece's picture is in the hole at (${(reply.goal[0] / k).toFixed(0)}, ${(reply.goal[1] / k).toFixed(0)}), not where the answer put it`);
          }
          ask.goal = reply.goal;
          ask.seed = reply.seed ?? ask.seed;
        }
        decoys = false;
        if (look !== probed) history.push(reply.observation);
        const pos: [number, number] = [reply.pos[0], reply.pos[1]];
        if (last && slideStalled(last, [s, pos], k)) {
          console.warn('[slide] the part stopped following the handle; releasing at the end of its track');
          const [bx, by] = slideOffset(last[0]);
          this.human.room = 0;
          await this.performSmoothMove(page, press[0] + bx / k, press[1] + by / k);
          break;
        }
        last = [s, pos];
        if (reply.done || moves >= SLIDE_MAX_CORRECTIONS) {
          if (reply.error > ask.tol) console.warn(`[slide] releasing ${(reply.error / k).toFixed(1)}px off target`);
          break;
        }
        s = reply.next;
        const [dx, dy] = slideOffset(s);
        this.human.room = slideRoom(w, handle[0], s, k);
        await this.performSmoothMove(page, press[0] + dx / k, press[1] + dy / k);
        await this.human.pause(PauseKind.PROBE);
        if (rolling) continue;
        await this.shot(element, current, timeout, 'disabled', undefined, 'css');
        look = current;
      }
      await this.human.pause(PauseKind.SETTLE);
    } finally {
      this.human.room = undefined;
      try { await this.human.release(page); } catch { /* the page may have navigated */ }
      for (const f of [first, probed, current]) unlink(f);
    }
    return true;
  }
}
