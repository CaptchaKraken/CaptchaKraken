"""The slide driver against boards that render what the page would show for wherever the pointer is.

The handle, the part it moves and the target come from the answer; the driver presses, nudges, and steers by the
tracker's reading of the shots alone. A generation-3 slide must never ask the page for a selector, and a
generation-2 sourceless drag still lands with the handle found by one.
"""

import types
from typing import Any, List, Optional, Tuple

import numpy as np
import pytest
from PIL import Image
from slide_boards import CarriedBoard, DiscBoard, JigsawBoard

from captchakraken.action_types import DragAction, SlideAction
from captchakraken.page_solver import SLIDE_END_MARGIN_PX, PageSolver, PageSolverConfig, _slide_room
from captchakraken.selectors import PIECE_SELECTORS, SLIDER_HANDLE_SELECTORS, Vendor

ORIGIN = (100.0, 60.0)    # where the widget sits on the page, in CSS pixels


class _Pointer:
    """The humanizer, reduced to where the pointer is and whether it is down."""

    def __init__(self) -> None:
        self.at: Optional[Tuple[float, float]] = None
        self.down_at: Optional[Tuple[float, float]] = None
        self.presses = self.releases = 0
        self.moves = 0

    def move(self, _page: Any, xy: Tuple[float, float]) -> None:
        self.at = (float(xy[0]), float(xy[1]))
        self.moves += 1

    def press(self, _page: Any) -> None:
        self.presses += 1
        self.down_at = self.at

    def release(self, _page: Any) -> None:
        self.releases += 1

    def pause(self, _kind: Any) -> None:
        pass


class _NoSelectors:
    """A page that remembers every selector asked of it. Raising would not do: the driver skips a selector that errors."""

    def __init__(self) -> None:
        self.asked: List[str] = []

    def locator(self, selector: str) -> Any:
        self.asked.append(selector)
        return _Locator([])


def _rig(board, scope: Any = None):
    """A PageSolver whose screenshots are the board after the handle travelled as far as the pointer has."""
    solver = PageSolver(config=PageSolverConfig(detection_timeout_ms=0))
    pointer = _Pointer()
    solver._human = pointer
    k = board.k

    def travel() -> Any:
        if pointer.down_at is None:
            return 0.0
        dx = (pointer.at[0] - pointer.down_at[0]) * k
        dy = (pointer.at[1] - pointer.down_at[1]) * k
        return (dx, dy) if isinstance(board, CarriedBoard) else dx

    shots: List[Any] = []

    def screenshot(_element: Any, path: str, **_kw: Any) -> None:
        shots.append(travel())
        # The boards draw in BGR; a page screenshot is RGB.
        Image.fromarray(np.ascontiguousarray(board.render(travel())[..., ::-1])).save(path)

    solver._screenshot = screenshot
    box = {"x": ORIGIN[0], "y": ORIGIN[1], "width": board.w / k, "height": board.h / k}
    return solver, pointer, box, scope or _NoSelectors(), travel


def _norm(point: Tuple[float, float], board) -> List[float]:
    x, y = point[0] / board.w, point[1] / board.h
    return [x - 0.01, y - 0.01, x + 0.01, y + 0.01]


def _slide(board, seed, goal) -> SlideAction:
    return SlideAction(action="slide", handle_bounding_box=_norm(board.handle(), board),
                       source_bounding_box=_norm(seed, board), target_bounding_box=_norm(goal, board))


def _run(board, action, scope: Any = None):
    solver, pointer, box, scope, travel = _rig(board, scope)
    assert solver._execute_slide(None, None, scope, action.model_dump(), box) is True
    if isinstance(scope, _NoSelectors):
        assert scope.asked == [], f"a generation-3 slide read the page: {scope.asked}"
    return pointer, travel()


@pytest.mark.parametrize("ratio", [0.8, 1.0, 1.27])
def test_a_jigsaw_piece_is_seated_on_its_slot_whatever_the_handle_ratio(ratio):
    board = JigsawBoard(ratio=ratio)
    pointer, s = _run(board, _slide(board, board.centre(), board.goal))
    x, y = board.centre(s)
    assert abs(x - board.goal[0]) <= 2.0 and abs(y - board.goal[1]) <= 2.0, (ratio, s, (x, y), board.goal)
    assert (pointer.presses, pointer.releases) == (1, 1)


def test_the_handle_is_pressed_where_the_answer_names_it():
    board = JigsawBoard()
    pointer, _ = _run(board, _slide(board, board.centre(), board.goal))
    hx, hy = board.handle()
    assert pointer.down_at == pytest.approx((ORIGIN[0] + hx, ORIGIN[1] + hy), abs=0.01)


def test_a_turned_picture_is_turned_upright():
    board = DiscBoard()
    _, s = _run(board, _slide(board, board.seed_point(), board.goal))
    assert abs(board.angle(s)) <= 1.5, f"left {board.angle(s):+.1f} degrees off upright"


def test_a_piece_the_pointer_carries_is_put_down_on_its_slot():
    board = CarriedBoard()
    _, s = _run(board, _slide(board, board.centre(), board.goal))
    x, y = board.centre(0)
    x, y = x + s[0], y + s[1]
    assert abs(x - board.goal[0]) <= 2.0 and abs(y - board.goal[1]) <= 2.0


def test_a_hidpi_screen_steers_in_css_pixels_and_still_seats_the_piece():
    board = JigsawBoard(ratio=1.27, scale=2.0)
    _, s = _run(board, _slide(board, board.centre(), board.goal))
    x, _ = board.centre(s)
    assert abs(x - board.goal[0]) <= 2.0 * board.k


def test_a_part_that_never_moves_is_released_not_steered_blind():
    board = JigsawBoard(ratio=0.0, badge=False)
    pointer, s = _run(board, _slide(board, board.centre(), board.goal))
    assert (pointer.presses, pointer.releases) == (1, 1)
    assert pointer.moves == 2, "pressed and probed, then let go without guessing a sweep"


class _Handle:
    def __init__(self, box):
        self._box = box

    def element_handle(self, **_kw):
        return self

    def bounding_box(self):
        return self._box


class _Locator:
    def __init__(self, found):
        self._found = found

    def filter(self, **_kw):
        return self

    def all(self):
        return list(self._found)


class _OneControl:
    """A generation-2 page: one control answers the first selector of its table, nothing else answers anything."""

    def __init__(self, board, table):
        hx, hy = board.handle()
        self.box = {"x": ORIGIN[0] + hx - 18, "y": ORIGIN[1] + hy - 14, "width": 36.0, "height": 28.0}
        self.selector = table[0]

    def locator(self, selector: str):
        return _Locator([_Handle(self.box)] if selector == self.selector else [])


def test_a_generation_2_slide_finds_its_handle_by_selector_and_still_lands():
    board = JigsawBoard(ratio=1.27)
    legacy = DragAction(action="drag", source_bounding_box=None, target_bounding_box=_norm(board.goal, board))
    _, s = _run(board, legacy, scope=_OneControl(board, SLIDER_HANDLE_SELECTORS))
    x, _ = board.centre(s)
    assert abs(x - board.goal[0]) <= 2.0


def test_a_generation_2_piece_with_no_track_is_carried_onto_its_slot():
    board = CarriedBoard()
    legacy = DragAction(action="drag", source_bounding_box=None, target_bounding_box=_norm(board.goal, board))
    _, s = _run(board, legacy, scope=_OneControl(board, PIECE_SELECTORS))
    x, y = board.centre(0)
    assert abs(x + s[0] - board.goal[0]) <= 2.0 and abs(y + s[1] - board.goal[1]) <= 2.0



class _StoppedHandle(CarriedBoard):
    """A handle that is its own part, on a track that ends `stop` px to the right: past it the handle stays put,
    wherever the pointer goes. DataDome's slide-to-the-end bar is one."""

    def __init__(self, stop: float, **kw: Any) -> None:
        super().__init__(**kw)
        self.stop = stop

    def render(self, s):
        dx, dy = s if isinstance(s, (list, tuple)) else (s, 0.0)
        return super().render((min(dx, self.stop), dy))


def test_a_handle_at_the_end_of_its_track_is_let_go_not_pushed_past_it():
    """A goal past the stop cannot be reached; once a push moves nothing, the pointer goes back to where the push
    began and lets go. A vendor may cancel a drag whose pointer strays: DataDome snapped its handle home."""
    board = _StoppedHandle(stop=100.0)
    x, y = board.centre(0)
    pointer, s = _run(board, _slide(board, (x, y), (x + 117.0, y)))
    assert (pointer.presses, pointer.releases) == (1, 1)
    assert s[0] <= 120.0, f"pushed {s[0]:.0f}px past the press for a handle that stops at {board.stop:.0f}px"


def test_a_geetest_slide_answered_on_a_decoy_is_released_on_the_true_slot():
    board = JigsawBoard(holes=(((-95, 0), 20), ((-40, 62), 0)))
    solver, pointer, box, scope, travel = _rig(board)

    def around(p, r=4.0):
        return [(p[0] - r) / board.w, (p[1] - r) / board.h, (p[0] + r) / board.w, (p[1] + r) / board.h]

    action = {"handle_bounding_box": around(board.handle()), "source_bounding_box": around(board.centre()),
              "target_bounding_box": around((board.goal[0] - 95, board.goal[1]))}
    solver._press_point = lambda _scope, _box, handle, *_: handle
    solver._execute_slide(None, None, scope, action, box, "geetest")
    assert board.centre(travel())[0] == pytest.approx(board.goal[0], abs=2.5)
    assert solver._slid_on_board          # and the next board is asked at once, not filmed as if it might move
    solver._fresh_board()
    assert not solver._slid_on_board


@pytest.mark.parametrize("width,handle_x,travel,room", [
    (340, 58, 100, 124 - SLIDE_END_MARGIN_PX),    # a slot mid-track leaves the hand free to swing past it
    (340, 58, 218, 0),                            # a slot at the end of the track leaves it none
    (340, 282, -100, 124 - SLIDE_END_MARGIN_PX),  # the same track run from the right
    (340, 170, 50, 0),                            # a handle that rests mid-widget says nothing of where its track ends
])
def test_a_slide_may_overshoot_only_where_its_track_has_room(width, handle_x, travel, room):
    assert _slide_room(width, handle_x, travel * 2, 2.0) == room


def test_a_carried_piece_swings_as_a_hand_does():
    assert _slide_room(340, 58, (40.0, 12.0), 1.0) is None


def test_the_room_is_set_while_sliding_and_gone_after():
    board = JigsawBoard(ratio=1.0)
    solver, pointer, box, scope, _ = _rig(board)
    seen, move = [], pointer.move
    pointer.move = lambda page, xy: (seen.append(getattr(pointer, "room", None)), move(page, xy))
    assert solver._execute_slide(None, None, scope, _slide(board, board.centre(), board.goal).model_dump(), box)
    assert seen[0] is None and len(seen) > 2 and all(r is not None for r in seen[1:])
    assert pointer.room is None


_DECOYS = (((-95, 0), 20), ((-40, 62), 0))


@pytest.mark.parametrize("board,table,off", [
    (JigsawBoard(holes=_DECOYS), SLIDER_HANDLE_SELECTORS, (-95, 0)),
    (JigsawBoard(holes=_DECOYS), SLIDER_HANDLE_SELECTORS, (-40, 62)),
    (CarriedBoard(), PIECE_SELECTORS, (0, 0)),
])
def test_a_generation_2_slide_lands_where_a_vendor_deals_decoys(board, table, off):
    picked = (board.goal[0] + off[0], board.goal[1] + off[1])
    legacy = DragAction(action="drag", source_bounding_box=None, target_bounding_box=_norm(picked, board)).model_dump()
    solver, _, box, scope, travel = _rig(board, _OneControl(board, table))
    assert solver._execute_slide(None, None, scope, legacy, box, Vendor.GEETEST)
    s = travel()
    x = board.centre(0)[0] + s[0] if isinstance(s, tuple) else board.centre(s)[0]
    assert abs(x - board.goal[0]) <= 2.0


def test_a_slide_that_found_nothing_to_press_has_not_slid():
    board = JigsawBoard()
    legacy = DragAction(action="drag", source_bounding_box=None, target_bounding_box=_norm(board.goal, board)).model_dump()
    solver, _, box, scope, _ = _rig(board)
    solver._slid_on_board = False
    assert not solver._execute_slide(None, None, scope, legacy, box)
    assert not solver._slid_on_board


@pytest.mark.parametrize("takes_verify", [False, True])
def test_a_release_promises_the_request_that_submits_it(takes_verify):
    """Told before the hand lets go, or a board that asks at once would be missed. A board that takes a Verify is
    submitted by that button, so its release promises nothing."""
    board = JigsawBoard(ratio=1.0)
    solver, pointer, box, scope, _ = _rig(board)
    told: List[int] = []
    solver._verdicts = types.SimpleNamespace(expect_request=lambda vendor: told.append((vendor, pointer.releases)))
    solver._submitted_on_board = takes_verify
    assert solver._execute_slide(None, None, scope, _slide(board, board.centre(), board.goal).model_dump(), box, Vendor.YIDUN)
    assert told == ([] if takes_verify else [(Vendor.YIDUN, 0)])
