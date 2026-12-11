"""The model lists the targets of a selection in reading order. Pressed in that order, every board is swept top-left
first, a pattern a vendor can learn, so the driver presses the target nearest the pointer next, most of the time.
A vendor whose click puzzles can ask for an order keeps the model's order: there, the order is the answer.
"""

from __future__ import annotations

import random
import sys
from pathlib import Path
from typing import Any, List

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))

from captchakraken.humanize import NEAREST_FIRST_P, visit_order
from captchakraken.kinds import Vendor
from captchakraken.page_solver import PageSolver, PageSolverConfig

ROW = [(0.0, 0.0), (10.0, 0.0), (25.0, 0.0), (45.0, 0.0)]


def test_from_the_far_end_the_nearest_target_is_pressed_first() -> None:
    assert visit_order(ROW, (50.0, 0.0), lambda: 0.0) == [3, 2, 1, 0]


def test_the_walk_sometimes_takes_the_second_nearest_instead() -> None:
    assert visit_order(ROW, (50.0, 0.0), lambda: NEAREST_FIRST_P) == [2, 3, 0, 1]


def test_every_target_is_pressed_exactly_once() -> None:
    points = [((i % 3) * 100.0, (i // 3) * 100.0) for i in range(9)]
    for _ in range(50):
        assert sorted(visit_order(points, (150.0, 150.0))) == list(range(9))


class _Element:
    def content_frame(self) -> object:
        return object()

    def bounding_box(self) -> dict:
        return {"x": 0.0, "y": 0.0, "width": 300.0, "height": 300.0}


def test_a_recaptcha_grid_is_pressed_from_the_tile_nearest_the_pointer(monkeypatch: Any) -> None:
    solver = PageSolver(config=PageSolverConfig(recaptcha_fade_onset_grace_ms=0), solver=object())
    solver._solver = None
    solver._cursor_seeded = True
    clicked: List[List[float]] = []
    boxes = [[0, 0, 0.33, 0.33], [0.34, 0.34, 0.66, 0.66], [0.67, 0.67, 1, 1]]
    solver._wait_for_grid_cells_loaded = lambda _el: True
    solver._screenshot = lambda *a, **k: None
    solver._grid_cell_states = lambda *_a: {"empty": [], "changing": [], "loaded": [], "selected": []}
    solver._frame_changed_since = lambda *_a: False
    solver._get_solution = lambda *_a, **_k: ([{"action": "click", "target_bounding_boxes": boxes}], [])
    solver._execute_click = lambda _page, action, _box: clicked.append(action["target_bounding_box"])
    solver._get_verify_button = lambda *_a: None
    solver._human.at = (295.0, 295.0)
    monkeypatch.setattr(random, "random", lambda: 0.0)

    grid = {"boxes": [[0, 0, 100, 100], [100, 100, 200, 200], [200, 200, 300, 300]], "size": 3,
            "screenshot_w": 300, "screenshot_h": 300}
    solver._solve_recaptcha_grid(object(), _Element(), None, grid, _Element().bounding_box())

    assert clicked == list(reversed(boxes))


DIAGONAL = [[0, 0, 0.33, 0.33], [0.34, 0.34, 0.66, 0.66], [0.67, 0.67, 1, 1]]
BOX = {"x": 0.0, "y": 0.0, "width": 300.0, "height": 300.0}


def _from_bottom_right(vendor: Vendor, monkeypatch: Any) -> list:
    solver = PageSolver(config=PageSolverConfig(), solver=object())
    solver._human.at = (295.0, 295.0)
    monkeypatch.setattr(random, "random", lambda: 0.0)
    return solver._press_order(DIAGONAL, BOX, vendor)


def test_a_selection_on_any_other_vendor_is_pressed_nearest_first(monkeypatch: Any) -> None:
    assert _from_bottom_right(Vendor.HCAPTCHA, monkeypatch) == list(reversed(DIAGONAL))


def test_a_vendor_whose_puzzles_can_ask_for_an_order_keeps_the_models_order(monkeypatch: Any) -> None:
    solver = PageSolver(config=PageSolverConfig(), solver=object())
    for vendor in (Vendor.YIDUN, Vendor.DINGXIANG, Vendor.GEETEST, Vendor.TENCENT, Vendor.UNKNOWN):
        assert solver._sel.selectors[vendor].ordered_clicks, f"{vendor.value} serves click-in-order puzzles"
        assert _from_bottom_right(vendor, monkeypatch) == DIAGONAL, vendor.value
