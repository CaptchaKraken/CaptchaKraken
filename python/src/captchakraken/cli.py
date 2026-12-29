"""The `captchakraken` CLI: one-shot solves, the pixel tool calls, the CV worker, and server management.

`captchakraken image.png [model] [api_provider] [api_key] [--puzzle-source ...]` solves one still.
Exit codes: 1 failure, 2 unsupported puzzle, 3 the hosted API refused.
"""

import argparse
import json
import os
import subprocess
import sys
import traceback
from typing import Any, Callable, Dict, List, Optional

from .errors import CaptchaKrakenAPIError
from .kinds import Outcome, PromptFamily, RetryMode, Vendor
from .solver import CaptchaSolver, UnsupportedCaptchaError

_SELF_PRINTED = object()


def _fail(message: str, code: int = 1) -> None:
    print(json.dumps({"error": message}), file=sys.stderr)
    sys.exit(code)


def _need(args: List[str], n: int, usage: str) -> None:
    if len(args) < n:
        _fail(f"Usage: captchakraken {usage}")


def _image(path: str) -> str:
    if not os.path.exists(path):
        _fail(f"Image not found: {path}")
    return path


def grid_cell_states(img_a: str, img_b: str, grid_boxes) -> dict:
    """{empty, changing, loaded, selected} (1-indexed) across two consecutive frames."""
    from .tool_calls.find_grid import detect_selected_cells, is_cell_opacity_changing, is_empty_cell

    empty, changing, loaded = [], [], []
    for c in range(1, len(grid_boxes) + 1):
        e = is_empty_cell(img_b, grid_boxes, c)
        ch = is_cell_opacity_changing(img_a, img_b, grid_boxes, c)
        if e:
            empty.append(c)
        if ch:
            changing.append(c)
        if not e and not ch:
            loaded.append(c)
    return {"empty": empty, "changing": changing, "loaded": loaded,
            "selected": detect_selected_cells(img_b, grid_boxes)[0]}


def match_region(ref: str, live: str, cx: float, cy: float, tolerance: Optional[float] = None) -> dict:
    """Does `live` look like `ref` around the 0-1 point? The wait gate behind an animated click.

    The neighbourhood only: a whole-frame match would need every unrelated sprite to align and would essentially never open.
    """
    from .keyframes import MATCH_REGION_TOLERANCE, read_frame, region_box, region_diff_ratio

    tol = MATCH_REGION_TOLERANCE if tolerance is None else float(tolerance)
    a, b = read_frame(ref), read_frame(live)
    if a is None or b is None:
        return {"match": False, "diff": 1.0, "error": "unreadable image"}
    d = region_diff_ratio(a, b, region_box(a.shape[1::-1], (cx, cy)))
    return {"match": bool(d <= tol), "diff": float(d), "tolerance": tol}


def board_painted(image: str, floor=None, box=None) -> dict:
    from .tool_calls.board_painted import board_is_painted

    return board_is_painted(image, floor, box)


def slide_step(req: dict) -> dict:
    """One look of the slide loop (`tool_calls/slide_tracker.py`); a lost or unseen object is `{"error"}`, never a
    position, so the driver releases rather than steering by a guess."""
    from .tool_calls.slide_tracker import TrackingError
    from .tool_calls.slide_tracker import slide_step as step

    def pt(v):
        return None if v is None else (float(v[0]), float(v[1]))

    try:
        return step(req["first"], req["probe"], req["current"], probe_s=req["probe_s"], s=req["s"],
                    goal=pt(req["goal"]), seed=pt(req.get("seed")), handle=pt(req.get("handle")),
                    bounds=tuple(req["bounds"]) if req.get("bounds") else None,
                    history=req.get("history") or (), tol=float(req.get("tol") or 2.0),
                    decoys=bool(req.get("decoys")))
    except TrackingError as e:
        return {"error": str(e)}


def fill_step(req: dict) -> dict:
    """One look at a held widget's fill (`tool_calls/fill_tracker.py`); an unreadable line is `{"error"}`, never a
    release, so the driver keeps holding on the widget's own signals."""
    from .tool_calls.fill_tracker import FillError
    from .tool_calls.fill_tracker import fill_step as step

    try:
        return step(req["first"], req["current"], start=tuple(req["start"]), end=tuple(req["end"]), t=float(req["t"]),
                    history=req.get("history") or (), poll_s=float(req.get("poll_s") or 0.25),
                    tol=float(req.get("tol") or 2.0), first_t=req.get("first_t"))
    except FillError as e:
        return {"error": str(e)}


def _find_checkbox(args):
    from .tool_calls.find_checkbox import find_checkbox

    _need(args, 1, "find-checkbox image.png")
    return find_checkbox(_image(args[0]))


def _check_movement(args):
    from .image_processor import ImageProcessor

    _need(args, 2, "check-movement img1.png img2.png [threshold]")
    threshold = 0.005
    if len(args) > 2:
        try:
            threshold = float(args[2])
        except ValueError:
            pass
    return {"has_movement": ImageProcessor.detect_movement(args[0], args[1], threshold)}


def _grid_cell_states_fixed(args):
    """Boxes supplied by the caller, read from the vendor's DOM: the pixels alone do not say where the tiles are."""
    _need(args, 3, "grid-cell-states-fixed imgA.png imgB.png '<json grid_boxes>'")
    a, b = _image(args[0]), _image(args[1])
    try:
        boxes = [tuple(int(v) for v in box) for box in json.loads(args[2])]
    except Exception as e:
        _fail(f"bad grid_boxes JSON: {e}")
    if not boxes:
        _fail("empty grid_boxes")
    return grid_cell_states(a, b, boxes)


def _match_region(args):
    _need(args, 4, "match-region ref.png live.png cx cy [tolerance]")
    return match_region(args[0], args[1], float(args[2]), float(args[3]),
                        float(args[4]) if len(args) > 4 else None)


def _board_painted(args):
    _need(args, 1, "board-painted image.png [floor]")
    return board_painted(args[0], float(args[1]) if len(args) > 1 else None)


def _slide_step(args):
    _need(args, 1, "slide-step request.json  (or the JSON itself)")
    raw = args[0]
    return slide_step(json.loads(open(raw).read() if os.path.exists(raw) else raw))


def _fill_step(args):
    _need(args, 1, "fill-step request.json  (or the JSON itself)")
    raw = args[0]
    return fill_step(json.loads(open(raw).read() if os.path.exists(raw) else raw))


def _report_outcome(args):
    """Tell the hosted API whether the widget accepted. Always exits 0: this runs after the solve is over."""
    if len(args) < 2 or args[1] not in list(Outcome):
        _fail("Usage: captchakraken report-outcome <session-id> solved|failed")
    try:
        from .planner import ActionPlanner

        planner = ActionPlanner()
        reported = planner.report_outcome(args[0], Outcome(args[1]) == Outcome.SOLVED)
        # `supported` false is the self-hosted 404, which tells the driver to stop spawning this.
        return {"reported": bool(reported), "supported": planner.outcome_supported}
    except Exception as exc:
        return {"reported": False, "error": str(exc)}


def _serve(args):
    """Persistent CV worker: one JSON request per stdin line, one JSON reply per stdout line."""
    from .image_processor import ImageProcessor
    from .tool_calls.find_checkbox import find_checkbox

    def handle(req):
        cmd = req.get("cmd")
        if cmd == "grid-cell-states-fixed":
            boxes = [tuple(int(v) for v in box) for box in req["grid_boxes"]]
            if not boxes:
                raise ValueError("empty grid_boxes")
            return grid_cell_states(req["a"], req["b"], boxes)
        if cmd == "check-movement":
            ratio = ImageProcessor.movement_ratio(req["a"], req["b"])
            return {"has_movement": bool(ratio > float(req.get("threshold", 0.005))), "ratio": round(ratio, 5)}
        if cmd == "match-region":
            return match_region(req["ref"], req["live"], float(req["cx"]), float(req["cy"]), req.get("tolerance"))
        if cmd == "board-painted":
            return board_painted(req["image"], req.get("floor"), req.get("box"))
        if cmd == "find-checkbox":
            return find_checkbox(req["image"])
        if cmd == "slide-step":
            return slide_step(req)
        if cmd == "fill-step":
            return fill_step(req)
        raise ValueError(f"unknown cmd: {cmd!r}")

    sys.stdout.write(json.dumps({"ready": True}) + "\n")
    sys.stdout.flush()
    for line in sys.stdin:
        if not line.strip():
            continue
        rid = None
        try:
            req = json.loads(line)
            rid = req.get("id")
            reply = {"id": rid, "ok": True, "result": handle(req)}
        except Exception as e:
            reply = {"id": rid, "ok": False, "error": str(e)}
        sys.stdout.write(json.dumps(reply) + "\n")
        sys.stdout.flush()
    return _SELF_PRINTED


def _run_solve(query: Callable[[], dict]) -> None:
    """Print the model's answer, mapping the two expected refusals onto their exit codes."""
    try:
        print(json.dumps(query()))
    except UnsupportedCaptchaError as e:
        print(json.dumps({"error": str(e), "unsupported": True}), file=sys.stderr)
        sys.exit(2)
    except CaptchaKrakenAPIError as e:
        print(json.dumps(e.to_payload()), file=sys.stderr)
        sys.exit(3)
    except Exception as e:
        traceback.print_exc()
        _fail(str(e))


def _solve_animated(args):
    """Solve a recorded burst (zero-padded PNGs in `--frames-dir`) as the model's prompt generation asks it."""
    import glob

    parser = argparse.ArgumentParser(prog="captchakraken solve-animated")
    parser.add_argument("--frames-dir", required=True)
    parser.add_argument("--fps", type=float, default=10.0)
    parser.add_argument("--model", default=None)
    parser.add_argument("--api-key", default=None)
    parser.add_argument("--expert", default=None, type=PromptFamily, choices=list(PromptFamily))
    opts = parser.parse_args(args)
    frames = sorted(p for ext in ("png", "jpg", "jpeg") for p in glob.glob(os.path.join(opts.frames_dir, f"*.{ext}")))
    if not frames:
        _fail(f"no frames in {opts.frames_dir}")

    def query():
        from .keyframes import read_frame
        from .solver import cut_recording

        imgs = [im for im in (read_frame(p) for p in frames) if im is not None]
        if not imgs:
            _fail("no frame decoded")
        recording = cut_recording(imgs, float(opts.fps), os.path.abspath(os.path.join(opts.frames_dir, "keyframes")))
        solver = CaptchaSolver(model=opts.model, api_key=opts.api_key, expert=opts.expert)
        result = solver.solve_animated(recording)
        kfset = recording.keyframes
        return {"actions": [a.model_dump() for a in result],
                "fallbacks": [[a.model_dump() for a in plan] for plan in solver.pointer_fallback_actions()],
                "token_usage": solver.planner.token_usage,
                "keyframes": recording.keyframe_paths, "keyframe_mode": kfset.mode,
                "steady_screens": kfset.steady_screens, "source_frames": len(imgs)}

    _run_solve(query)
    return _SELF_PRINTED


def _server(args):
    from . import server_manager

    action = args[0] if args else "status"
    try:
        if action == "start":
            return server_manager.start(background=True)
        if action == "ensure":
            server_manager.ensure_server()
            return {"status": "running"}
        if action == "run":
            server_manager.run_foreground()
        if action == "stop":
            return server_manager.stop()
        if action == "status":
            return server_manager.status()
        _fail(f"unknown server action {action!r} (use start|ensure|stop|status|run)", 2)
    except SystemExit:
        raise
    except Exception as e:
        _fail(str(e))


def _print_server_result(result: dict) -> Any:
    from . import server_manager

    state = result.get("status")
    if state in ("running", "already-running"):
        print(f"Running at {result['base_url']}")
    elif state == "stopped":
        print("Stopped. It stays off until: captchakraken start")
    elif state == "not-running":
        print("Already stopped. It stays off until: captchakraken start")
    else:
        print(f"The server did not come up. Last lines of {server_manager.LOG_FILE}:\n{server_manager.log_tail()}",
              file=sys.stderr)
        sys.exit(1)
    return _SELF_PRINTED


def _start(args):
    from . import config, server_manager

    if not config.selfhost():
        _fail("Nothing is set up yet. Run: captchakraken fetch")
    print(f"Starting {config.selfhost().get('title')}...", flush=True)
    return _print_server_result(server_manager.start(background=True))


def _stop(args):
    from . import server_manager

    return _print_server_result(server_manager.stop())


def _status(args):
    from . import server_manager

    return server_manager.status()


ATTACH_USAGE = """usage: captchakraken attach --cdp <url> [--url-contains <text>]

Attach to a running Chromium, solve the captcha in one of its tabs, and detach.
  --cdp           the browser's DevTools endpoint: http://127.0.0.1:9222, or a ws:// or wss:// URL
  --url-contains  solve in the tab whose URL contains this (needed when several tabs are open)

Prints one line of JSON. Exit status: 0 solved, 1 not solved, 3 the API refused."""


def _attach(args):
    """Stdout carries exactly one JSON line, the same in both ports.

    Everything else is moved to stderr twice: `sys.stdout`, which need not be descriptor 1, and descriptor 1, which a
    process the solver starts (a local server waking up) inherits and would otherwise print ahead of the answer.
    """
    import contextlib

    from .attach import shown_url, solve_over_cdp

    parser = argparse.ArgumentParser(prog="captchakraken attach")
    parser.add_argument("--cdp", required=True)
    parser.add_argument("--url-contains", default=None)
    parsed = parser.parse_args(args)

    sys.stdout.flush()
    answer = os.fdopen(os.dup(1), "w")
    os.dup2(2, 1)

    def emit(payload: Dict[str, Any], code: int) -> None:
        print(json.dumps(payload), file=answer, flush=True)
        sys.exit(code)

    try:
        with contextlib.redirect_stdout(sys.stderr):
            attached = solve_over_cdp(parsed.cdp, url_contains=parsed.url_contains)
    except CaptchaKrakenAPIError as e:
        emit({"solved": False, "error": str(e), "code": e.code, "resolutionUrl": e.resolution_url}, 3)
    except Exception as e:
        emit({"solved": False, "error": str(e)}, 1)
    verdicts = [{"vendor": v.vendor.value, "verdict": v.verdict.value} for v in attached.result.verdicts]
    emit({"solved": attached.result.is_solved, "url": shown_url(attached.url), "verdicts": verdicts},
         0 if attached.result.is_solved else 1)


def _demo(args):
    from . import demo

    sys.exit(demo.main(args))


_LEGACY_FETCH_FLAGS = {"--weights-only", "--engine-only", "--no-restart", "--dry-run"}


def _fetch_setup(args):
    from . import selfhost

    parser = argparse.ArgumentParser(prog="captchakraken fetch",
                                     description="Choose a model, a GPU, an engine and a startup mode, then install and start it.")
    parser.add_argument("name", nargs="?", default=None,
                        help="set up this model with the defaults, e.g. `TwilightV2-2B`; `abyss` is Abyss V3, for Abyss Licence holders")
    parser.add_argument("--yes", "-y", action="store_true", help="ask nothing: previous choices, then the defaults")
    parser.add_argument("--model", default=None, help="with --yes: " + ", ".join(
        m.repo.split("/")[-1] for m in selfhost.listed_models()))
    parser.add_argument("--gpu", type=int, default=None, help="with --yes: the GPU's number in --list")
    parser.add_argument("--startup", default=None, choices=[selfhost.ALWAYS_ON, selfhost.FIRST_SOLVE],
                        help="with --yes: always on, or start on the first solve")
    parser.add_argument("--engine", default=None, choices=list(selfhost.ENGINES),
                        help="with --yes: vllm (the default where the card has kernels for it) or llamacpp "
                             "(NVIDIA, AMD, Intel or Apple GPUs, a smaller install)")
    parser.add_argument("--list", action="store_true",
                        help="print the GPUs, models and engines this machine can use, and change nothing")
    parser.add_argument("--json", action="store_true", help="with --list: as JSON, for scripts and AI agents")
    opts = parser.parse_args(args)
    if opts.json and not opts.list:
        parser.error("--json goes with --list")
    if opts.list:
        sys.exit(selfhost.fetch(listing="json" if opts.json else "text"))
    if opts.name:
        if opts.model:
            parser.error("name the model once: as a word or with --model")
        opts.model = opts.name
    if not opts.yes and (opts.model or opts.gpu is not None or opts.startup or opts.engine):
        opts.yes = True
    sys.exit(selfhost.fetch(yes=opts.yes, model=opts.model, gpu=opts.gpu, startup=opts.startup,
                            engine=opts.engine))


def _fetch(args):
    if not _LEGACY_FETCH_FLAGS & set(args):
        return _fetch_setup(args)

    from . import updater

    flags = set(args)
    unknown = flags - {"--weights-only", "--engine-only", "--no-restart", "--dry-run"}
    if unknown:
        _fail(f"unknown fetch flag(s): {sorted(unknown)} (use --weights-only|--engine-only|--no-restart|--dry-run)", 2)
    if {"--weights-only", "--engine-only"} <= flags:
        _fail("--weights-only and --engine-only are mutually exclusive", 2)
    try:
        return updater.fetch(weights="--engine-only" not in flags, engine="--weights-only" not in flags,
                             restart="--no-restart" not in flags, dry_run="--dry-run" in flags)
    except subprocess.CalledProcessError as e:
        cmd = " ".join(e.cmd) if isinstance(e.cmd, list) else e.cmd
        _fail(f"fetch step failed (exit {e.returncode}): {cmd}")
    except Exception as e:
        _fail(str(e))


COMMANDS: Dict[str, Callable[[List[str]], Any]] = {
    "find-checkbox": _find_checkbox,
    "check-movement": _check_movement,
    "grid-cell-states-fixed": _grid_cell_states_fixed,
    "match-region": _match_region,
    "board-painted": _board_painted,
    "slide-step": _slide_step,
    "fill-step": _fill_step,
    "report-outcome": _report_outcome,
    "serve": _serve,
    "solve-animated": _solve_animated,
    "server": _server,
    "start": _start,
    "stop": _stop,
    "status": _status,
    "demo": _demo,
    "attach": _attach,
    "fetch": _fetch,
    "update": _fetch,
}


# What `captchakraken --help` leads with: the commands a person types. The rest of COMMANDS are the JS port's.
USER_COMMANDS = """commands:
  fetch                 choose a model, a GPU and a startup mode, then install and start it
  start                 start the local server (it stays on until stop)
  stop                  stop the local server and keep it off
  status                show the endpoint, model and whether it is up
  demo [site ...]       solve the public demo pages with your setup
  attach --cdp <url>    solve the captcha in a browser that is already running
  server ensure         start the local server if it should be running

Run `captchakraken <command> --help` for a command's options.
Given an image path instead, it solves that one image with these options."""


# `<command> --help` for the commands that take no parser of their own. Asking for help must never act.
COMMAND_HELP = {
    "start": "usage: captchakraken start\n\nStart the local server set up by `captchakraken fetch`. It stays on until stop.",
    "stop": "usage: captchakraken stop\n\nStop the local server. It stays off, across reboots and solves, until start.",
    "status": "usage: captchakraken status\n\nPrint the endpoint, the model and whether the server is up, as JSON.",
    "demo": ("usage: captchakraken demo [--list] [--headed] [site ...]\n\n"
             "Solve the public demo pages with your setup: all of them, or the sites named.\n"
             "  --list    list the sites\n  --headed  show the browser"),
    "attach": ATTACH_USAGE,
    "server": "usage: captchakraken server {start,ensure,stop,status,run}\n\nManage the local server directly.",
}


def main():
    argv = sys.argv[1:]
    if not argv:
        argv = ["--help"]
        sys.argv.append("--help")
    if argv[0] in COMMAND_HELP and ("-h" in argv[1:] or "--help" in argv[1:]):
        print(COMMAND_HELP[argv[0]])
        return
    if argv and argv[0] in COMMANDS:
        try:
            result = COMMANDS[argv[0]](argv[1:])
        except SystemExit:
            raise
        except Exception as e:
            traceback.print_exc()
            _fail(str(e))
        if result is not _SELF_PRINTED:
            print(json.dumps(result))
        return

    parser = argparse.ArgumentParser(prog="captchakraken", description=USER_COMMANDS,
                                     usage="%(prog)s <command> [options]\n       %(prog)s [options] image_path [model]",
                                     formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("image_path", help="Path to the captcha image or video")
    parser.add_argument("model", nargs="?", default=None, help="Served LoRA name; defaults to models.json's latest.")
    parser.add_argument("api_provider", nargs="?", default="captchaKrakenApi", choices=["captchaKrakenApi"],
                        help="Kept for argv compatibility.")
    parser.add_argument("api_key", nargs="?", default=None, help="Bearer token (or CAPTCHA_KRAKEN_API_KEY).")
    parser.add_argument("--puzzle-source", default=Vendor.UNKNOWN, type=Vendor,
                        choices=list(Vendor),
                        help="Vendor hint; restricts which grid shapes a detection may be solved as.")
    parser.add_argument("--retry-mode", default=None, type=RetryMode, choices=list(RetryMode),
                        help="The vendor rejected the previous selection as incomplete.")
    parser.add_argument("--expert", default=None, type=PromptFamily, choices=list(PromptFamily),
                        help="Force one expert of a routed model. Also CAPTCHA_EXPERT.")
    parser.add_argument("--text-mode", action="store_true",
                        help="The widget has a text box, so the answer is typed rather than clicked.")
    parser.add_argument("--history", action="append", default=[],
                        help="An earlier screen of the same paged puzzle, oldest first (repeatable).")
    args = parser.parse_args()
    _image(args.image_path)

    def query():
        solver = CaptchaSolver(model=args.model, api_key=args.api_key, expert=args.expert)
        solver.planner.pointer_history = list(args.history)
        result = solver.solve(args.image_path, puzzle_source=args.puzzle_source,
                              retry_mode=args.retry_mode, text_mode=args.text_mode)
        actions = [a.model_dump() for a in result] if isinstance(result, list) else result.model_dump()
        return {"actions": actions,
                "fallbacks": [[a.model_dump() for a in plan] for plan in solver.pointer_fallback_actions()],
                "token_usage": solver.planner.token_usage}

    _run_solve(query)


if __name__ == "__main__":
    main()
