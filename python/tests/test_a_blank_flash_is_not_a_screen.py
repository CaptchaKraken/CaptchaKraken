# GeeTest's line-art board blanks for a frame now and then. Counted as a screen, "board, blank, board" read as a closed
# cycle, and the film ended at its floor before the board had shown all three of its screens.
import sys
from pathlib import Path

SRC = Path(__file__).resolve().parents[1] / "src"
sys.path.insert(0, str(SRC))

from captchakraken import page_solver
from captchakraken.page_solver import PageSolver, PageSolverConfig
from virtual_clock import install

CFG = PageSolverConfig()


def _film(monkeypatch, screen_at):
    """Film a board showing `screen_at(ms)`; returns (screens on the film, moved, burst_ms)."""
    import numpy as np

    clock = install(monkeypatch, page_solver)
    solver = PageSolver(config=PageSolverConfig())
    solver._reset_animated_state()
    solver._deadline_ms = None
    filmed = []
    t0 = clock.now

    def fake_shot(element, path, animations="allow", **_kw):
        filmed.append(screen_at((clock.now - t0) * 1000.0))
        clock.now += 0.005
        Path(path).write_bytes(filmed[-1].encode())

    monkeypatch.setattr(solver, "_screenshot", fake_shot)
    monkeypatch.setattr(solver, "_board_painted", lambda p: Path(p).read_bytes() != b"blank")
    monkeypatch.setattr("captchakraken.keyframes.read_frame", lambda p: np.zeros((4, 4, 3), dtype=np.uint8))
    _frames, _order, moved, burst_ms, _cycled = solver._burst(object())
    return set(filmed), moved, burst_ms


def test_a_cycle_with_blank_flashes_is_filmed_to_its_last_screen(monkeypatch):
    screens, moved, burst_ms = _film(
        monkeypatch, lambda ms: "blank" if 500 <= ms % 1000 < 600 else "ABC"[int(ms // 2600) % 3])
    assert moved
    assert {"A", "B", "C"} <= screens, f"the film ended after {burst_ms:.0f}ms with only {sorted(screens)}"
    assert burst_ms < CFG.video_burst_max_ms, "the cycle closed and the film ran on to its ceiling"


def test_a_still_board_that_flashed_once_ends_before_the_ceiling(monkeypatch):
    _screens, _moved, burst_ms = _film(monkeypatch, lambda ms: "blank" if 500 <= ms < 600 else "A")
    assert burst_ms < CFG.video_burst_duration_ms + 1000
