"""A click board with no Verify says nothing until enough is marked, and what a short answer marked stays marked.

Pressing such a mark again takes it off. Tier 3, 2026-12-30, Yidun's photo swap: five answers in a row named one tile,
a pixel apart, so none was the same answer again, and each press undid the one before it.
"""
import sys
from pathlib import Path
from types import SimpleNamespace

SRC = Path(__file__).resolve().parents[1] / "src"
sys.path.insert(0, str(SRC))

from captchakraken.page_solver import PageSolver, PageSolverConfig


def answer(*points):
    return [{"action": "click", "target_bounding_boxes": [[x, y, x + 0.024, y + 0.024] for x, y in points]}]


def points(actions):
    return [tuple(box[:2]) for a in actions for box in a["target_bounding_boxes"]]


def _solver():
    solver = PageSolver(config=PageSolverConfig())
    solver._reset_animated_state()
    solver._verdicts = SimpleNamespace(listening=True, exchanges=0)
    solver._round_board = "clean"
    return solver


def _press(solver, actions, board="marked"):
    """One round on a board with no Verify: what is pressed, or None when the answer counts as a repeat."""
    if solver._note_answer(actions, None):
        return None
    left = solver._without_standing_marks(actions)
    solver._remember_marks(left)
    solver._round_board = board
    return points(left)


def test_the_same_tile_a_pixel_away_is_the_same_answer():
    solver = _solver()
    assert _press(solver, answer((0.610, 0.180))) == [(0.610, 0.180)]
    assert _press(solver, answer((0.613, 0.174))) is None
    assert _press(solver, answer((0.611, 0.181))) is None


def test_a_longer_answer_adds_only_what_is_not_marked_yet():
    solver = _solver()
    _press(solver, answer((0.19, 0.48), (0.49, 0.71), (0.78, 0.71)))
    assert _press(solver, answer((0.194, 0.485), (0.49, 0.48), (0.49, 0.71), (0.784, 0.711))) == [(0.49, 0.48)]


def test_a_board_that_answered_its_server_keeps_no_marks():
    solver = _solver()
    _press(solver, answer((0.19, 0.48), (0.49, 0.71)))
    solver._verdicts.exchanges += 1
    assert _press(solver, answer((0.19, 0.48), (0.78, 0.71))) == [(0.19, 0.48), (0.78, 0.71)]


def test_a_board_that_looks_as_it_did_before_our_clicks_keeps_no_marks():
    solver = _solver()
    _press(solver, answer((0.19, 0.48), (0.49, 0.71)), board="clean")
    assert _press(solver, answer((0.19, 0.48), (0.78, 0.71))) == [(0.19, 0.48), (0.78, 0.71)]


def test_a_fresh_board_keeps_no_marks():
    solver = _solver()
    _press(solver, answer((0.19, 0.48), (0.49, 0.71)))
    solver._fresh_board()
    assert _press(solver, answer((0.19, 0.48), (0.78, 0.71))) == [(0.19, 0.48), (0.78, 0.71)]


def test_a_refreshed_board_keeps_no_marks():
    solver = _solver()
    _press(solver, answer((0.19, 0.48), (0.49, 0.71)))
    solver._note_answer([{"action": "refresh"}], None)
    solver._round_board = "another"
    assert _press(solver, answer((0.19, 0.48), (0.78, 0.71))) == [(0.19, 0.48), (0.78, 0.71)]


def test_a_click_given_as_one_box_or_a_point_leaves_a_mark_too():
    for form in ({"target_bounding_box": [0.19, 0.48, 0.214, 0.504]}, {"target_coordinates": [0.202, 0.492]}):
        solver = _solver()
        solver._note_answer([{"action": "click", **form}], None)
        solver._remember_marks([{"action": "click", **form}])
        solver._round_board = "marked"
        assert _press(solver, answer((0.194, 0.485))) is None
