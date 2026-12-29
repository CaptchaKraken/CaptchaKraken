"""How the driver moves: one pluggable object per input device. Mirrors js/src/humanize.ts.

Humanisation is an interface, not a dial: composing ours with camoufox's own juggler measured
82.1s against 13.4s on one GeeTest v4 slider, and a mousemove at a touch widget is the wrong
event type, not weak mimicry. The pointer position lives here, not in the solver, because a
touch mode that dispatches no motion between taps still has to say where the next gesture starts.
"""

from __future__ import annotations

import copy
import dataclasses
import math
import os
import random
import time
from typing import Any, Callable, Dict, List, Mapping, Optional, Sequence, Tuple

from myuri import Vector, generate_random_seed, make_rng, plan_move, plan_type, profile_from_seed

from .kinds import HumanizationMode, PauseKind, Speed

Point = Tuple[float, float]

# Each device supplies its own table. An unknown kind yields no wait rather than raising, so adding
# a pause site cannot break a custom humanizer written against an older release.
PAUSE_KINDS = tuple(PauseKind)
# How often a held press looks at the widget, in ms: a frame hash per look, so not every frame.
HOLD_POLL_MS = (180.0, 320.0)

# What each speed changes. `settings` is laid under the caller's `humanize_settings` (theirs win, key by key);
# `pauses` scales every wait between gestures. FAST is a person who has done this captcha a hundred times: the
# reach is myuri's recorded human path played 2.5x faster, which is still a path and still one event per mouse
# report. On a three-icon Yidun board it took the mouse from 1.9-3.3s to 1.0-1.2s.
SPEEDS: Dict[Speed, Dict[str, Any]] = {
    Speed.HUMAN: {"settings": {}, "pauses": 1.0},
    Speed.FAST: {"settings": {"mouse": {"speed_factor": 2.5}, "typing": {"wpm": 110}}, "pauses": 0.5},
}


def _delay(ms: float) -> None:
    if ms > 0:
        time.sleep(ms / 1000.0)


def _log(message: str) -> None:
    print(f"[captchakraken] {message}", flush=True)


def _same_point(a: Point, b: Point) -> bool:
    """`click` travels then clicks at the landing point; without this every click dispatched one redundant move."""
    return abs(float(a[0]) - float(b[0])) < 1e-6 and abs(float(a[1]) - float(b[1])) < 1e-6


# What one mouse event may cover. myuri plays one sample per recorded report, but a recording's reports can be 70 ms
# and 230 px apart, which the page sees as a cursor that vanishes and reappears: a teleport. A real mouse reports
# every 8 ms (125 Hz).
MAX_EVENT_GAP_MS = 8
MAX_EVENT_STEP_PX = 16
# How far a reach may swing off the straight line between its endpoints: a fraction of its length, at least a few
# pixels. cursory (under myuri) morphs a long recorded movement onto any pair of points, so a 5 px move swung 61 px
# wide and a 140 px one 300 px.
MAX_DEVIATION = 0.15
MIN_DEVIATION_PX = 3.0


# How often the next press is the nearest target left; otherwise the second nearest, so the path is not a perfect
# greedy walk either.
NEAREST_FIRST_P = 0.8


def visit_order(points: Sequence[Point], start: Point, rng: Optional[Callable[[], float]] = None) -> List[int]:
    """The order to press `points` in, as indexes: from `start`, usually the nearest one left. The model lists
    targets in reading order, and the same top-left-first sweep on every board is a pattern a vendor can learn.
    Only for targets whose order is not the answer."""
    rng = rng or random.random
    left = list(range(len(points)))
    order: List[int] = []
    at = start
    while left:
        left.sort(key=lambda i: math.hypot(points[i][0] - at[0], points[i][1] - at[1]))
        i = left.pop(1 if len(left) > 1 and rng() >= NEAREST_FIRST_P else 0)
        order.append(i)
        at = points[i]
    return order


def _nearest_on_segment(p: Point, a: Point, b: Point) -> Point:
    dx, dy = b[0] - a[0], b[1] - a[1]
    length2 = dx * dx + dy * dy
    if length2 == 0.0:
        return a
    k = max(0.0, min(1.0, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / length2))
    return a[0] + k * dx, a[1] + k * dy


def _tame(points: List[Point], start: Point, end: Point) -> List[Point]:
    """Shrink the path's swing off the segment, shape kept, until it stays within MAX_DEVIATION of it."""
    limit = max(MIN_DEVIATION_PX, MAX_DEVIATION * ((end[0] - start[0]) ** 2 + (end[1] - start[1]) ** 2) ** 0.5)
    near = [_nearest_on_segment(p, start, end) for p in points]
    worst = max((((p[0] - q[0]) ** 2 + (p[1] - q[1]) ** 2) ** 0.5 for p, q in zip(points, near)), default=0.0)
    if worst <= limit:
        return points
    k = limit / worst
    return [(q[0] + (p[0] - q[0]) * k, q[1] + (p[1] - q[1]) * k) for p, q in zip(points, near)]


def _densify(points: List[Point], timings: List[float]) -> Tuple[List[Point], List[float]]:
    """Fill every gap wider than one mouse report with evenly timed samples along it."""
    out_p, out_t = points[:1], timings[:1]
    for j in range(1, len(points)):
        (ax, ay), (bx, by), ta, tb = points[j - 1], points[j], timings[j - 1], timings[j]
        n = max(1, math.ceil((tb - ta) / MAX_EVENT_GAP_MS), math.ceil(math.hypot(bx - ax, by - ay) / MAX_EVENT_STEP_PX))
        for i in range(1, n + 1):
            f = i / n
            out_p.append((ax + (bx - ax) * f, ay + (by - ay) * f))
            out_t.append(ta + (tb - ta) * f)
    return out_p, out_t


def _merge(under: Mapping[str, Any], over: Mapping[str, Any]) -> Dict[str, Any]:
    out = copy.deepcopy(dict(under))
    for key, value in over.items():
        out[key] = _merge(out[key], value) if isinstance(value, Mapping) and isinstance(out.get(key), Mapping) else value
    return out


class Motion:
    """One person's hand: myuri's profile for a seed, and the random stream every path and keystroke draws from.

    The seed draws the person (each speed within myuri's `variation` of the value set), so one solver moves like
    one person throughout. An unknown settings key raises here, at construction, not mid-solve.
    """

    def __init__(self, settings: Optional[Mapping[str, Any]] = None, seed: Optional[int] = None,
                 speed: Speed = Speed.HUMAN) -> None:
        if settings is not None and not isinstance(settings, Mapping):
            raise ValueError(f"humanize_settings must be a dict of myuri settings, not {type(settings).__name__}")
        self.speed = Speed(speed)
        self.seed = int(seed) if seed is not None else int(generate_random_seed())
        merged = _merge(SPEEDS[self.speed]["settings"], settings or {})
        try:
            profile = profile_from_seed(self.seed, merged)
        except (KeyError, TypeError, ValueError) as exc:
            raise ValueError(f"humanize_settings: {exc.args[0] if exc.args else exc}. See "
                             "https://github.com/JWriter20/Myuri#settings for every key") from None
        self.profile = profile
        self.settings: Dict[str, Any] = dataclasses.asdict(profile)
        self.pause_scale = float(SPEEDS[self.speed]["pauses"])
        self.rng = make_rng(self.seed)


def _within(points: List[Point], start: Point, end: Point, room: float) -> List[Point]:
    """The path with its overshoot scaled so the furthest sample is at most `room` past `end`; the swing to the side is kept."""
    dx, dy = end[0] - start[0], end[1] - start[1]
    length = math.hypot(dx, dy)
    past = [max(0.0, ((p[0] - end[0]) * dx + (p[1] - end[1]) * dy) / length) for p in points]
    if max(past) <= room:
        return points
    cut = (1.0 - max(0.0, room) / max(past)) / length
    return [(p[0] - k * cut * dx, p[1] - k * cut * dy) for p, k in zip(points, past)]


def trajectory(start: Point, end: Point, motion: Optional[Motion] = None,
               room: Optional[float] = None) -> Tuple[List[Point], List[float]]:
    """myuri's human movement from `start` to `end`, held near the line between them and sampled at least once per
    mouse report; timings are ms from the start of the move. A path overshoots `end` now and then, as a hand does;
    `room` is the most it may, in px, and None leaves it as drawn."""
    motion = motion or Motion()
    start, end = (float(start[0]), float(start[1])), (float(end[0]), float(end[1]))
    if _same_point(start, end):
        return [end], [0.0]
    planned = plan_move(Vector(*start), Vector(*end), motion.rng, settings=motion.settings)
    points = _tame([start] + [(float(p.x), float(p.y)) for p in planned], start, end)
    if room is not None:
        points = _within(points, start, end, room)
    points[-1] = end
    return _densify(points, [0.0] + [float(p.t) for p in planned])


def resolve_speed(config: Any = None) -> Speed:
    """`config.speed`, else CAPTCHA_SPEED, else human."""
    raw = str(getattr(config, "speed", None) or os.getenv("CAPTCHA_SPEED") or Speed.HUMAN).strip().lower()
    try:
        return Speed(raw)
    except ValueError:
        raise ValueError(f"unknown speed {raw!r}; expected one of {', '.join(s.value for s in Speed)}") from None


class Humanizer:
    """The gesture vocabulary the driver speaks. Subclass or duck-type."""

    name = "custom"
    hovers = False
    PAUSES: Dict[PauseKind, Tuple[float, float]] = {}
    # How far past its target a move may swing, in px; None is as far as the hand would. Set by a slide, whose track ends.
    room: Optional[float] = None

    def __init__(self, start: Point = (0.0, 0.0), *, motion: Optional[Motion] = None) -> None:
        self.at: Point = (float(start[0]), float(start[1]))
        self.motion = motion or Motion()

    def reset(self, page: Any) -> None:
        pass

    def move(self, page: Any, to: Point) -> None:
        raise NotImplementedError

    def drift(self, page: Any, to: Point) -> None:
        """A held hand's pixel of wander. `move` is a reach, and a reach overshoots: on a 1px move it wandered up to
        34px, off a thin bar, which the widget takes for a release."""
        self.move(page, to)

    def press(self, page: Any) -> None:
        raise NotImplementedError

    def release(self, page: Any) -> None:
        raise NotImplementedError

    def type_text(self, page: Any, field: Any, text: str) -> bool:
        raise NotImplementedError

    def _pause_ms(self, kind: PauseKind) -> float:
        lo, hi = self.PAUSES.get(kind, (0.0, 0.0))
        motion = getattr(self, "motion", None)
        return random.uniform(lo, hi) * (motion.pause_scale if motion is not None else 1.0)

    def pause(self, kind: PauseKind) -> None:
        _delay(self._pause_ms(kind))

    def click(self, page: Any, to: Point) -> None:
        self.move(page, to)
        self.press(page)
        self.pause(PauseKind.TAP)
        self.release(page)

    def drag(self, page: Any, src: Point, dst: Point) -> None:
        self.move(page, src)
        self.press(page)
        self.pause(PauseKind.GRAB)
        self.move(page, dst)
        self.pause(PauseKind.DROP)
        self.release(page)


def hold(human: "Humanizer", page: Any, to: Point, done: Callable[[], bool], max_ms: float) -> bool:
    """Press at `to` until `done()` says the widget completed, or `max_ms` passes; True when it completed.

    Built on move/press/release so any humanizer can hold. The hand drifts a pixel or so meanwhile, because a
    press that does not move for seconds is a synthetic one, and the button is released whatever `done` raises.
    """
    human.move(page, to)
    anchor = human.at
    human.press(page)
    t0 = time.monotonic()
    try:
        while True:
            _delay(random.uniform(*HOLD_POLL_MS))
            try:
                getattr(human, "drift", human.move)(page, (anchor[0] + random.gauss(0.0, 0.8),
                                                         anchor[1] + random.gauss(0.0, 0.8)))
            except Exception:
                pass
            if done():
                return True
            if (time.monotonic() - t0) * 1000.0 >= max_ms:
                return False
    finally:
        human.release(page)


# How much longer than the bare round trip a step takes when the browser re-draws it as a path of its own.
BROWSER_PATH_MS = 100.0


class MouseHumanizer(Humanizer):
    name = HumanizationMode.MOUSE
    hovers = True
    PAUSES = {PauseKind.TAP: (20.0, 50.0), PauseKind.BETWEEN: (80.0, 160.0), PauseKind.GRAB: (50.0, 100.0),
              PauseKind.DROP: (50.0, 100.0), PauseKind.PROBE: (40.0, 80.0), PauseKind.SETTLE: (90.0, 210.0),
              PauseKind.KEY: (45.0, 135.0)}

    def __init__(self, start: Point = (0.0, 0.0), frequency: Optional[int] = None, *,
                 motion: Optional[Motion] = None) -> None:
        # `frequency` is accepted and ignored since 5.2.0: myuri samples at the recording's own report rate.
        super().__init__(start, motion=motion)
        self._viewport_cache: Optional[Dict[str, float]] = None
        self._down = False
        self._cursor_seeded = False
        self._browser_draws_path: Optional[bool] = None

    def reset(self, page: Any) -> None:
        self._viewport_cache = None
        self._cursor_seeded = False
        self._down = False
        self._browser_draws_path = None

    def _viewport(self, page: Any) -> Optional[Dict[str, float]]:
        """The window to keep the cursor inside; None under camoufox, which reports no viewport."""
        if self._viewport_cache is None:
            for read in (lambda: page.viewport_size() if callable(page.viewport_size) else page.viewport_size,
                         lambda: page.evaluate("() => ({width: window.innerWidth, height: window.innerHeight})")):
                try:
                    vp = read()
                    if vp and vp.get("width") and vp.get("height"):
                        self._viewport_cache = {"width": float(vp["width"]), "height": float(vp["height"])}
                        break
                except Exception:
                    continue
        return self._viewport_cache

    def _seed_cursor(self, page: Any) -> None:
        """One plain move off the (0, 0) origin per solve: a trajectory from the corner wedges camoufox."""
        if self._cursor_seeded:
            return
        self._cursor_seeded = True
        if self.at != (0.0, 0.0):
            cx, cy = self.at
        else:
            vp = self._viewport(page)
            cx, cy = (vp["width"] / 2, vp["height"] / 2) if vp else (200.0, 200.0)
        try:
            page.mouse.move(cx, cy)
            self.at = (cx, cy)
        except Exception:
            pass

    def _clamp(self, page: Any, point: Point) -> Point:
        # Clamp only when the viewport is known: a guessed edge coordinate deadlocks camoufox's juggler.
        x, y = float(point[0]), float(point[1])
        viewport = self._viewport(page)
        if viewport is None:
            return x, y
        return max(1.0, min(x, viewport["width"] - 1.0)), max(1.0, min(y, viewport["height"] - 1.0))

    def _measure_browser_path(self, page: Any, to: Point) -> bool:
        """Whether the browser draws its own path for every mouse.move(), as camoufox's humanize does.

        Ours on top has every sample re-drawn: a 1px step took 190ms there against 1ms, and one GeeTest slider 82s
        against 13s. One short step towards `to`, timed against a zero-length move (the bare round trip, so a remote
        browser is not mistaken for one), tells them apart with no movement the page could single out.
        """
        x0, y0 = self._clamp(page, self.at)
        d = math.hypot(to[0] - x0, to[1] - y0)
        step = self._clamp(page, to if d <= 3 else (x0 + 3 * (to[0] - x0) / d, y0 + 3 * (to[1] - y0) / d))
        try:
            page.mouse.move(x0, y0)
            t = time.monotonic()
            page.mouse.move(x0, y0)
            round_trip = time.monotonic() - t
            t = time.monotonic()
            page.mouse.move(*step)
        except Exception as exc:
            if "Target closed" in str(exc) or "Session closed" in str(exc):
                _log("could not move mouse; page or session closed")
            return False
        self.at = step
        drawn = (time.monotonic() - t - round_trip) * 1000.0 > BROWSER_PATH_MS
        if drawn:
            _log("the browser draws its own pointer paths (camoufox humanize); handing it one move per gesture")
        return drawn

    def move(self, page: Any, to: Point) -> None:
        self._seed_cursor(page)
        if _same_point(self.at, to):
            return
        if self._browser_draws_path is None:
            self._browser_draws_path = self._measure_browser_path(page, to)
        if self._browser_draws_path:
            self._trace(page, [to], [0.0])
            return
        points, timings = trajectory(self.at, to, self.motion, room=self.room)
        self._trace(page, points, timings)

    def drift(self, page: Any, to: Point) -> None:
        self._trace(page, [to], [0.0])

    def _trace(self, page: Any, points: Sequence[Point], timings: Sequence[float]) -> None:
        start = time.monotonic() * 1000.0
        for i, (point, t) in enumerate(zip(points, timings)):
            # A browser slower than the path would stretch it: leave out a point when the next one is due by now
            # and within one mouse step.
            if i + 1 < len(points) and start + timings[i + 1] <= time.monotonic() * 1000.0:
                nx, ny = points[i + 1]
                if math.hypot(nx - self.at[0], ny - self.at[1]) <= MAX_EVENT_STEP_PX:
                    continue
            x, y = self._clamp(page, point)
            try:
                page.mouse.move(x, y)
            except Exception as exc:
                if "Target closed" in str(exc) or "Session closed" in str(exc):
                    _log("could not move mouse; page or session closed")
                    return
                continue
            self.at = (x, y)
            _delay(start + t - time.monotonic() * 1000.0)

    def press(self, page: Any) -> None:
        page.mouse.down()
        self._down = True

    def release(self, page: Any) -> None:
        page.mouse.up()
        self._down = False

    def type_text(self, page: Any, field: Any, text: str) -> bool:
        # Clear first: a retry round arrives with the previous attempt still in the box, and typing would append.
        try:
            page.keyboard.press("Control+A")
        except Exception:
            pass
        # myuri's keystrokes, not `type(text, delay=…)`: a constant inter-key delay is itself a signal these vendors
        # score. Each key is pressed and released at its planned time, rollover and the odd corrected typo included.
        typing = self.motion.profile.typing
        steps = plan_type(text, self.motion.rng, wpm=typing.wpm, mistake_multiplier=typing.mistake_multiplier,
                          pauses=typing.pauses)
        start = time.monotonic() * 1000.0
        keyboard = page.keyboard
        for t, kind, key in steps:
            _delay(start + t - time.monotonic() * 1000.0)
            try:
                if kind == "insert":
                    keyboard.insert_text(key)
                else:
                    getattr(keyboard, kind)(key)
            except Exception as exc:
                _log(f"could not type into the captcha field: {exc}")
                return False
        return True


class TouchBackend:
    """Where touch events go. `move` takes a whole leg of `(x, y, dt_ms)` samples."""

    name = "touch"

    def down(self, x: float, y: float) -> None:
        raise NotImplementedError

    def move(self, path: Sequence[Tuple[float, float, float]]) -> None:
        raise NotImplementedError

    def up(self, x: float, y: float) -> None:
        raise NotImplementedError


class CdpTouchBackend(TouchBackend):
    """`Input.dispatchTouchEvent` over CDP; Chromium-family pages launched with has_touch=True.

    Checked at construction, not per gesture: WebKit and Firefox expose no touch dispatch, and emitting mouse
    events at a touch widget instead is worse than not running (the report reads as a model that cannot solve mobile).
    """

    name = "cdp"

    def __init__(self, page: Any) -> None:
        try:
            context = page.context() if callable(page.context) else page.context
            self._session = context.new_cdp_session(page)
        except Exception as exc:
            raise RuntimeError(
                f"mobile humanisation needs touch dispatch, and this page offers none ({exc}). Use a "
                "Chromium-family Playwright browser launched with has_touch=True, or pass an Appium "
                "driver as PageSolverConfig.touch_driver.") from exc

    def _send(self, kind: str, points: Sequence[Tuple[float, float]]) -> None:
        # radius and force are what a real digitizer reports; a synthetic tap reports zero.
        self._session.send("Input.dispatchTouchEvent", {"type": kind, "touchPoints": [
            {"x": float(x), "y": float(y), "radiusX": random.uniform(8.0, 14.0),
             "radiusY": random.uniform(8.0, 14.0), "force": random.uniform(0.35, 0.75), "id": 1}
            for x, y in points]})

    def down(self, x: float, y: float) -> None:
        self._send("touchStart", [(x, y)])

    def move(self, path: Sequence[Tuple[float, float, float]]) -> None:
        for x, y, dt_ms in path:
            _delay(dt_ms)
            self._send("touchMove", [(x, y)])

    def up(self, x: float, y: float) -> None:
        self._send("touchEnd", [])


class AppiumTouchBackend(TouchBackend):
    """W3C touch pointer actions for Appium and Selenium, paced by the device from one chain per leg.

    Press and release are separate `perform` calls on purpose: W3C input state is per session, which is what
    lets the slider press, screenshot, steer, screenshot and only then release. Raw protocol payload, so no client import.
    """

    name = "appium"

    def __init__(self, driver: Any, scale: Optional[float] = None, origin: Optional[Point] = None,
                 page: Any = None) -> None:
        self._driver = driver
        self._scale_given = scale is not None
        self._scale = 1.0 if scale is None else float(scale)
        self._origin = (0.0, 0.0) if origin is None else (float(origin[0]), float(origin[1]))
        self._page = page
        self._checked = False

    def _check_scale(self) -> None:
        """Refuse an unset scale on a device whose pixel ratio is not 1: the finger would land elsewhere, silently.

        Read once, not per gesture (a solve makes hundreds); an unreadable ratio is absent evidence, so identity.
        """
        self._checked = True
        if self._scale_given or self._page is None or not hasattr(self._page, "evaluate"):
            return
        try:
            dpr = float(self._page.evaluate("() => window.devicePixelRatio"))
        except Exception:
            return
        if abs(dpr - 1.0) < 1e-6:
            return
        raise RuntimeError(
            f"the touch driver maps CSS pixels onto a device reporting devicePixelRatio {dpr:g}, and no "
            f"scale was given. Fix: touch_transform={{'scale': {dpr:g}, 'origin': (x, y)}}, where origin "
            "is the webview's top-left in SCREEN coordinates, or pass scale=1 to assert the coordinates "
            "are already mapped.")

    def _map(self, x: float, y: float) -> Tuple[int, int]:
        # Unset scale and an explicit 1.0 are different facts; only the first is checked.
        if not self._checked:
            self._check_scale()
        return int(round(self._origin[0] + x * self._scale)), int(round(self._origin[1] + y * self._scale))

    def _perform(self, actions: Sequence[Dict[str, Any]]) -> None:
        chain = [{"type": "pointer", "id": "ck-finger", "parameters": {"pointerType": "touch"},
                  "actions": list(actions)}]
        if callable(getattr(self._driver, "execute_actions", None)):
            self._driver.execute_actions(chain)
        elif callable(getattr(self._driver, "execute", None)):
            self._driver.execute("actions", {"actions": chain})
        else:
            raise RuntimeError("the touch driver speaks neither execute_actions() nor execute('actions', …); "
                               "pass a WebDriver-compatible driver or a custom TouchBackend.")

    def down(self, x: float, y: float) -> None:
        mx, my = self._map(x, y)
        self._perform([{"type": "pointerMove", "duration": 0, "origin": "viewport", "x": mx, "y": my},
                       {"type": "pointerDown", "button": 0}])

    def move(self, path: Sequence[Tuple[float, float, float]]) -> None:
        # The per-sample gap becomes the move's duration, so the device interpolates like a real finger.
        actions = []
        for x, y, dt_ms in path:
            mx, my = self._map(x, y)
            actions.append({"type": "pointerMove", "duration": max(0, int(round(dt_ms))),
                            "origin": "viewport", "x": mx, "y": my})
        if actions:
            self._perform(actions)

    def up(self, x: float, y: float) -> None:
        if not self._checked:
            self._check_scale()
        self._perform([{"type": "pointerUp", "button": 0}])


class TouchscreenTouchBackend(TouchBackend):
    """Playwright's tap-only touchscreen, for browsers with touch but no CDP. A drag cannot be expressed."""

    name = "touchscreen"

    def __init__(self, page: Any) -> None:
        self._page = page
        self._pending: Optional[Point] = None

    def down(self, x: float, y: float) -> None:
        self._pending = (x, y)

    def move(self, path: Sequence[Tuple[float, float, float]]) -> None:
        raise RuntimeError("this browser exposes taps but not touch travel, so a drag/slide puzzle cannot be "
                           "driven on it. Use a Chromium-family browser (CDP touch dispatch) or an Appium driver.")

    def up(self, x: float, y: float) -> None:
        at = self._pending or (x, y)
        self._pending = None
        self._page.touchscreen.tap(float(at[0]), float(at[1]))


def touch_backend_for(page: Any, driver: Any = None, **kwargs: Any) -> TouchBackend:
    if driver is not None:
        return driver if isinstance(driver, TouchBackend) else AppiumTouchBackend(driver, page=page, **kwargs)
    try:
        return CdpTouchBackend(page)
    except RuntimeError:
        if hasattr(page, "touchscreen"):
            _log("no CDP session; falling back to tap-only touch dispatch")
            return TouchscreenTouchBackend(page)
        raise


class MobileHumanizer(Humanizer):
    """A finger on glass: no hover, touch events only, slower and more variable pauses."""

    name = HumanizationMode.MOBILE
    hovers = False
    # Tap: measured human touch dwell clusters at 60-120ms. Key: a soft keyboard is ~3x slower than a physical one.
    PAUSES = {PauseKind.TAP: (55.0, 130.0), PauseKind.BETWEEN: (140.0, 320.0), PauseKind.GRAB: (90.0, 190.0),
              PauseKind.DROP: (80.0, 170.0), PauseKind.PROBE: (70.0, 140.0), PauseKind.SETTLE: (140.0, 300.0),
              PauseKind.KEY: (110.0, 320.0)}

    def __init__(self, start: Point = (0.0, 0.0), backend: Any = None, driver: Any = None,
                 frequency: Optional[int] = None, *, motion: Optional[Motion] = None, **backend_kwargs: Any) -> None:
        # `frequency` is accepted and ignored since 5.2.0, as on MouseHumanizer.
        super().__init__(start, motion=motion)
        self._backend: Optional[TouchBackend] = backend
        self._driver = driver
        self._backend_kwargs = backend_kwargs
        self._down = False

    def reset(self, page: Any) -> None:
        # A solve that timed out mid-gesture leaves a pointer down in the session's input state; lift it.
        if self._down:
            try:
                self._touch(page).up(*self.at)
            except Exception:
                pass
            self._down = False

    def _touch(self, page: Any) -> TouchBackend:
        if self._backend is None:
            self._backend = touch_backend_for(page, self._driver, **self._backend_kwargs)
        return self._backend

    def move(self, page: Any, to: Point) -> None:
        to = (float(to[0]), float(to[1]))
        if self._down:
            points, timings = trajectory(self.at, to, self.motion, room=self.room)
            self._touch(page).move([(x, y, timings[i] - (timings[i - 1] if i else 0.0))
                                    for i, (x, y) in enumerate(points)])
        self.at = to

    def drift(self, page: Any, to: Point) -> None:
        to = (float(to[0]), float(to[1]))
        if self._down:
            self._touch(page).move([(to[0], to[1], 0.0)])
        self.at = to

    def press(self, page: Any) -> None:
        self._touch(page).down(*self.at)
        self._down = True

    def release(self, page: Any) -> None:
        self._touch(page).up(*self.at)
        self._down = False

    def click(self, page: Any, to: Point) -> None:
        """A tap whose contact patch wobbles a pixel while held; a motionless tap is a synthetic one."""
        self.move(page, to)
        self.press(page)
        held = self._pause_ms(PauseKind.TAP)
        _delay(held * 0.5)
        try:
            self._touch(page).move([(self.at[0] + random.gauss(0.0, 0.9), self.at[1] + random.gauss(0.0, 0.9), 0.0)])
        except Exception:
            pass
        _delay(held * 0.5)
        self.release(page)

    def type_text(self, page: Any, field: Any, text: str) -> bool:
        # Cleared through the element: there is no Control key on a phone, and no `page.keyboard` on Appium.
        for clear, arg in (("clear", ()), ("fill", ("",))):
            fn = getattr(field, clear, None)
            if fn is not None:
                try:
                    fn(*arg)
                    break
                except Exception:
                    continue
        send = getattr(field, "send_keys", None)
        for ch in text:
            try:
                send(ch) if send is not None else page.keyboard.type(ch)
            except Exception as exc:
                _log(f"could not type into the captcha field: {exc}")
                return False
            self.pause(PauseKind.KEY)
        return True


class NullHumanizer(Humanizer):
    """No humanisation: one move per gesture and a single fill. Fast, and detectable.

    Still moves and presses: a click dispatched with no preceding move fails on vendors that need a hover state first.
    """

    name = HumanizationMode.NONE
    hovers = False

    def move(self, page: Any, to: Point) -> None:
        if _same_point(self.at, to):
            return
        self.at = (float(to[0]), float(to[1]))
        try:
            page.mouse.move(*self.at)
        except Exception as exc:
            if "Target closed" in str(exc) or "Session closed" in str(exc):
                _log("could not move mouse; page or session closed")

    def press(self, page: Any) -> None:
        page.mouse.down()

    def release(self, page: Any) -> None:
        page.mouse.up()

    def type_text(self, page: Any, field: Any, text: str) -> bool:
        try:
            field.fill(text)
            return True
        except Exception:
            pass
        try:
            page.keyboard.press("Control+A")
        except Exception:
            pass
        try:
            page.keyboard.type(text)
            return True
        except Exception as exc:
            _log(f"could not type into the captcha field: {exc}")
            return False


MODES = {HumanizationMode.MOUSE: MouseHumanizer, HumanizationMode.MOBILE: MobileHumanizer,
         HumanizationMode.NONE: NullHumanizer}


def resolve(config: Any) -> Humanizer:
    """`config.humanizer`, else `config.humanization`, else CAPTCHA_HUMANIZATION, else mouse.

    The env var loses to code, the opposite of the model-identity settings, because the right mode is a
    property of the page: an env var flipping a desktop solve to touch dispatch would break every one silently.
    """
    custom = getattr(config, "humanizer", None)
    if custom is not None:
        return custom
    raw = str(getattr(config, "humanization", None) or os.getenv("CAPTCHA_HUMANIZATION") or "mouse").strip().lower()
    try:
        mode = HumanizationMode(raw)
    except ValueError:
        raise ValueError(f"unknown humanization mode {raw!r}; expected one of {', '.join(sorted(MODES))}, "
                         "or pass your own object as PageSolverConfig.humanizer") from None
    start = getattr(config, "starting_mouse_position", None) or (0.0, 0.0)
    motion = Motion(getattr(config, "humanize_settings", None), speed=resolve_speed(config))
    if mode is HumanizationMode.MOBILE:
        return MobileHumanizer(start, driver=getattr(config, "touch_driver", None), motion=motion,
                               **(getattr(config, "touch_transform", None) or {}))
    return MODES[mode](start, motion=motion)
