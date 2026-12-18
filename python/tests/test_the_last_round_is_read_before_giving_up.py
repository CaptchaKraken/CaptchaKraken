# A round's outcome is read by the loop head of the round after it, and the last round has no round after it.
#
# A vendor that answers slowly closes its widget seconds after Submit. On a paged puzzle the walk to the matching
# screen had already spent most of the loops, so the widget closed inside the final round: its handle went stale,
# the loops ran out, and the solve was reported "still detected" although nothing was looked at again. The board
# had accepted the answer.
#
# The two ports must behave identically here; this drives the same rounds as the TypeScript test of the same name.
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))

from captchakraken.page_solver import (  # noqa: E402
    CaptchaSolveError, PageSolver, PageSolverConfig, UnsupportedCaptchaError, _now,
)

LOOPS = 6


def _driver(*, closes: bool, last_round: Exception):
    """Every round presses something until the last, which raises; `closes` says whether the widget went with it."""
    solver = PageSolver(config=PageSolverConfig(max_solve_loops=LOOPS, post_solve_outcome_timeout_ms=1,
                                                stale_element_backoff_ms=0, detection_timeout_ms=0))
    solver._reset_animated_state()
    state = {"rounds": 0, "present": True}

    def solve_single(page, widget, retry_mode):
        state["rounds"] += 1
        if state["rounds"] < LOOPS:
            return True, []
        state["present"] = not closes
        raise last_round

    solver._solve_single = solve_single
    solver.detect_captcha = lambda page: object() if state["present"] else None
    solver.is_captcha_solved = lambda page: False
    solver._banner_kind = lambda page: None
    solver._is_challenge_freshly_rendered = lambda page: False
    solver._is_blocked = lambda page: False
    return solver, state


def _stale() -> Exception:
    return RuntimeError("Could not get bounding box of captcha element")


def test_a_widget_that_closed_during_the_last_round_was_solved():
    solver, state = _driver(closes=True, last_round=_stale())
    result = solver._solve_impl(object(), _now(), [])
    assert result.is_solved is True, "the answer was taken and the solve was reported lost"
    assert state["rounds"] == LOOPS, "the look after the last round is not another round"


def test_a_widget_that_closed_while_the_last_round_had_nothing_usable_was_solved():
    solver, _ = _driver(closes=True, last_round=UnsupportedCaptchaError("nothing usable"))
    assert solver._solve_impl(object(), _now(), []).is_solved is True


def test_a_widget_still_up_after_the_last_round_is_still_a_failure_with_the_round_that_failed_named():
    solver, state = _driver(closes=False, last_round=_stale())
    with pytest.raises(CaptchaSolveError,
                       match="still detected after 6 solve loops; the last failed round: the challenge handle went stale"):
        solver._solve_impl(object(), _now(), [])
    assert state["rounds"] == LOOPS
