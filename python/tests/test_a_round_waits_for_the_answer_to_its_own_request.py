# A round is not over while the page is still waiting for its server's answer to what the driver just did.
#
# The outcome window after an answer is one second. On a slow network the vendor's answer check takes longer, and
# the next round then began on a widget that had not been judged yet: a grid's selected tiles were clicked again,
# which unselects them; a released slider was slid a second time; a page already submitted was asked about again.
# The page's own traffic says when that is the case. A request its scripts sent after the answer began, and that
# has not been answered, is the judgement still on its way.
#
# The two ports must behave identically here; this drives the same rounds as the TypeScript test of the same name.
import sys
import time
from pathlib import Path
from typing import Any, Callable, Dict, List

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))

from captchakraken.kinds import Phase, Vendor, Verdict  # noqa: E402
from captchakraken.page_solver import CaptchaSolveError, PageSolver, PageSolverConfig, _now  # noqa: E402
from captchakraken.timing import PhaseBudget  # noqa: E402
from captchakraken.verdicts import VerdictLog  # noqa: E402

WINDOW_MS, CEILING_MS, LATE_MS = 40, 400, 150


class Request:
    def __init__(self, resource_type: str = "fetch", url: str = "https://example.test/verify") -> None:
        self.resource_type, self.url = resource_type, url


class Response:
    def __init__(self, request: Request, url: str = "https://example.test/verify", body: str = "",
                 while_read: Callable[[], None] = lambda: None) -> None:
        self.request, self.url, self.status, self._body, self._while_read = request, url, 200, body, while_read

    def body(self) -> bytes:
        self._while_read()
        return self._body.encode()


class Page:
    """Just the event surface: the page emits an event by calling what was registered for it."""

    def __init__(self) -> None:
        self.listeners: Dict[str, List[Callable[[Any], None]]] = {}

    def on(self, event: str, listener: Callable[[Any], None]) -> None:
        self.listeners.setdefault(event, []).append(listener)

    def remove_listener(self, event: str, listener: Callable[[Any], None]) -> None:
        self.listeners[event].remove(listener)

    def emit(self, event: str, what: Any) -> Any:
        for listener in list(self.listeners.get(event, [])):
            listener(what)
        return what


# ── the log ──────────────────────────────────────────────────────────────────

def test_a_scripted_request_sent_after_the_answer_began_is_awaited_until_it_is_answered():
    page = Page()
    log = VerdictLog(page)
    log.begin_answer()
    assert not log.awaiting_reply
    request = page.emit("request", Request("xhr"))
    assert log.awaiting_reply
    page.emit("response", Response(request))
    assert not log.awaiting_reply


def test_a_request_that_failed_is_no_longer_awaited():
    page = Page()
    log = VerdictLog(page)
    log.begin_answer()
    request = page.emit("request", Request("script"))
    page.emit("requestfailed", request)
    assert not log.awaiting_reply


def test_a_request_sent_before_the_answer_began_is_not_the_answers():
    page = Page()
    log = VerdictLog(page)
    page.emit("request", Request("fetch"))
    log.begin_answer()
    assert not log.awaiting_reply


@pytest.mark.parametrize("kind", ["image", "document", "websocket", "eventsource", "ping", "beacon", "media"])
def test_only_what_the_pages_scripts_ask_is_awaited(kind):
    page = Page()
    log = VerdictLog(page)
    log.begin_answer()
    page.emit("request", Request(kind))
    assert not log.awaiting_reply


def test_the_verdict_is_readable_before_its_request_stops_being_awaited():
    page = Page()
    log = VerdictLog(page)
    log.begin_answer()
    request = page.emit("request", Request("xhr"))
    seen = []
    page.emit("response", Response(request, "https://api.hcaptcha.com/checkcaptcha/x", '{"pass": true}',
                                   while_read=lambda: seen.append(log.awaiting_reply)))
    assert seen == [True], "the request stopped being awaited while its verdict was still being read"
    assert not log.awaiting_reply
    assert [v.verdict for v in log.fresh()] == [Verdict.ACCEPTED]


def test_an_answer_heard_before_its_request_leaves_nothing_awaited():
    """The async driver runs each callback on its own thread, and gives each its own view of the same request."""
    class View(Request):
        def __init__(self, of: object) -> None:
            super().__init__("fetch")
            self.of = of

        def __eq__(self, other: object) -> bool:
            return isinstance(other, View) and other.of is self.of

        __hash__ = None

    page = Page()
    log = VerdictLog(page)
    log.begin_answer()
    one = object()
    page.emit("response", Response(View(one)))
    page.emit("request", View(one))
    assert not log.awaiting_reply
    assert log.replies == 1, "an answer heard first was not counted, so it would get no window"
    page.emit("request", View(object()))
    page.emit("requestfailed", View(one))
    assert log.awaiting_reply, "another request's answer was taken for this one's"


def test_a_promised_request_is_awaited_before_it_is_heard():
    page = Page()
    log = VerdictLog(page)
    log.begin_answer()
    page.emit("response", Response(page.emit("request", Request())))    # the board's telemetry while the hand moves
    log.expect_request()
    assert log.awaiting_reply
    page.emit("request", Request("image"))
    assert log.awaiting_reply, "a picture was taken for the answer's own request"
    request = page.emit("request", Request())
    assert log.awaiting_reply
    page.emit("response", Response(request))
    assert not log.awaiting_reply
    log.expect_request()
    log.begin_answer()
    assert not log.awaiting_reply, "the last answer's promise was carried into the next"


def test_a_promise_to_a_vendor_whose_judge_is_known_is_kept_only_by_that_judge():
    """The page's own traffic, analytics on a busy site, must not end the wait for a slide still to be judged."""
    page = Page()
    log = VerdictLog(page)
    log.begin_answer()
    log.expect_request(Vendor.GEETEST)
    page.emit("response", Response(page.emit("request", Request(url="https://example.test/collect"))))
    page.emit("response", Response(page.emit("request", Request(url="https://api.hcaptcha.com/checkcaptcha/x"))))
    assert log.awaiting_reply, "another request was taken for the slide's own"
    judged = page.emit("request", Request("script", "https://gcaptcha4.geetest.com/verify?callback=x"))
    page.emit("response", Response(judged, judged.url))
    assert not log.awaiting_reply


@pytest.mark.parametrize("answered_first", [False, True])
def test_a_promise_is_dropped_only_once_its_request_is_on_record(answered_first):
    """The round reads the log while a callback runs on another thread: a moment with neither the promise nor the
    request on record would end its wait."""
    page = Page()
    log = VerdictLog(page)
    log.begin_answer()
    log.expect_request()
    request, seen = Request(), []

    class Watched(list):
        def append(self, item):
            seen.append(log._expected)
            super().append(item)

    log._unanswered = Watched()
    if answered_first:
        page.emit("response", Response(request))
    page.emit("request", request)
    assert (log.replies, seen) == ((1, []) if answered_first else (0, [True]))
    assert log.awaiting_reply is not answered_first


def test_a_promised_request_whose_answer_is_heard_first_is_kept():
    page = Page()
    log = VerdictLog(page)
    log.begin_answer()
    log.expect_request()
    request = Request()
    page.emit("response", Response(request))
    page.emit("request", request)
    assert not log.awaiting_reply


def test_a_page_that_cannot_be_listened_to_awaits_nothing():
    log = VerdictLog(object())
    log.begin_answer()
    log.expect_request()
    assert not log.awaiting_reply
    log.close()


def test_closing_the_log_lets_go_of_every_listener():
    page = Page()
    VerdictLog(page).close()
    assert not any(page.listeners.values())


# ── the round ────────────────────────────────────────────────────────────────

def _driver(page: Page, *, interacts: bool = True, loops: int = 2):
    """A solver whose every round sends one request after its answer begins; `state['on_look']` runs at each look
    the outcome wait takes at the page."""
    solver = PageSolver(config=PageSolverConfig(max_solve_loops=loops, post_solve_outcome_timeout_ms=WINDOW_MS,
                                                post_solve_outcome_poll_ms=5, post_submit_change_timeout_ms=CEILING_MS,
                                                stale_element_backoff_ms=0, detection_timeout_ms=0))
    solver._reset_animated_state()
    solver._budget = PhaseBudget()
    state: Dict[str, Any] = {"started": [], "sent": [], "present": True, "on_look": lambda: None, "kind": "fetch",
                             "before_answer": False, "in_solve_single": True}

    def solve_single(_page, _widget, _retry):
        state["started"].append(_now())
        if state["before_answer"]:
            state["sent"].append(page.emit("request", Request(state["kind"])))
        solver._verdicts.begin_answer()
        if not state["before_answer"] and state["in_solve_single"]:
            state["sent"].append(page.emit("request", Request(state["kind"])))
        return interacts, []

    def detect(_page):
        state["on_look"]()
        return object() if state["present"] else None

    solver._solve_single = solve_single
    solver.detect_captcha = detect
    solver.is_captcha_solved = lambda _page: False
    solver._is_challenge_freshly_rendered = lambda _page: False
    solver._banner_kind = lambda _page: None
    solver._is_blocked = lambda _page: False
    return solver, state


def _answer_late(page: Page, state: Dict[str, Any], *, closes: bool) -> None:
    """The first round's request is answered LATE_MS after it began, well past the window."""
    def on_look():
        if "answered" not in state and state["started"] and _now() - state["started"][0] >= LATE_MS:
            page.emit("response", Response(state["sent"][0]))
            state["answered"] = _now()
            state["present"] = not closes
    state["on_look"] = on_look


def _gap(state: Dict[str, Any]) -> float:
    return state["started"][1] - state["started"][0]


def test_an_answer_accepted_after_the_window_is_a_solve_not_another_round():
    page = Page()
    solver, state = _driver(page)
    _answer_late(page, state, closes=True)
    result = solver._solve_impl(page, _now(), [])
    assert result.is_solved
    assert len(state["started"]) == 1, "a second round began on a widget still waiting to be judged"
    assert solver._budget.totals[Phase.AWAIT_VERDICT] >= LATE_MS * 0.9, "the wait was not filed under the verdict"


def test_the_next_round_starts_only_after_a_late_refusal_has_landed_and_had_its_window():
    page = Page()
    solver, state = _driver(page)
    _answer_late(page, state, closes=False)
    with pytest.raises(CaptchaSolveError):
        solver._solve_impl(page, _now(), [])
    assert "answered" in state and state["started"][1] >= state["answered"], \
        "the next round began before the page had its answer"
    assert state["started"][1] - state["answered"] >= WINDOW_MS * 0.9, \
        "a late answer was not given the window an answer on time gets"


def test_an_answer_that_lands_just_inside_the_window_gets_a_window_of_its_own():
    """The widget closes a moment after it hears that it passed; a round that began in that moment clicked a board
    already accepted."""
    page = Page()
    solver, state = _driver(page)
    solver.config.post_solve_outcome_timeout_ms = 200

    def on_look():
        if not state["started"]:
            return
        since = _now() - state["started"][0]
        if "answered" not in state and since >= 140:
            page.emit("response", Response(state["sent"][0]))
            state["answered"] = _now()
        elif "answered" in state and _now() - state["answered"] >= 120:
            state["present"] = False

    state["on_look"] = on_look
    assert solver._solve_impl(page, _now(), []).is_solved
    assert len(state["started"]) == 1, "a second round began on a widget that had just been accepted"


def test_a_request_sent_during_the_windows_last_look_is_still_waited_for():
    """A look takes time, a real one a few hundred milliseconds: what the page sent while it ran must not be missed."""
    page = Page()
    solver, state = _driver(page)
    state["in_solve_single"] = False

    def look(_page):
        if not state["started"]:
            return False
        if not state["sent"]:
            state["sent"].append(page.emit("request", Request()))
            time.sleep(WINDOW_MS * 1.5 / 1000.0)
        elif "answered" not in state and _now() - state["started"][0] >= LATE_MS:
            page.emit("response", Response(state["sent"][0]))
            state["answered"] = _now()
        return False

    solver.is_captcha_solved = look
    with pytest.raises(CaptchaSolveError):
        solver._solve_impl(page, _now(), [])
    assert "answered" in state and state["started"][1] >= state["answered"], \
        "the next round began before the page had its answer"


@pytest.mark.parametrize("sends", [True, False])
def test_a_release_is_waited_on_before_its_request_is_heard(sends):
    """A browser can hold a request for seconds before it announces it, and the next slide then began on a handle still
    out on its track, waiting to be judged."""
    page = Page()
    solver, state = _driver(page)
    state["in_solve_single"] = False
    begin = solver._solve_single

    def slide(*args):
        done = begin(*args)
        solver._verdicts.expect_request()
        return done

    def look():
        if sends and len(state["started"]) == 1 and not state["sent"] and _now() - state["started"][0] >= LATE_MS:
            state["sent"].append(page.emit("request", Request()))
            page.emit("response", Response(state["sent"][0]))
            state["answered"] = _now()

    solver._solve_single, state["on_look"] = slide, look
    with pytest.raises(CaptchaSolveError):
        solver._solve_impl(page, _now(), [])
    if sends:
        assert state["started"][1] >= state["answered"] + WINDOW_MS * 0.9
        assert _gap(state) < CEILING_MS
    else:
        assert (WINDOW_MS + CEILING_MS) * 0.95 <= _gap(state) < CEILING_MS * 3


def test_a_request_that_is_never_answered_holds_a_round_no_longer_than_the_ceiling():
    page = Page()
    solver, state = _driver(page)
    with pytest.raises(CaptchaSolveError, match="after 2 solve loops"):
        solver._solve_impl(page, _now(), [])
    # The ceiling is counted from the end of the outcome window, not from the action.
    assert (WINDOW_MS + CEILING_MS) * 0.95 <= _gap(state) < CEILING_MS * 3


def test_a_page_that_never_stops_asking_holds_a_round_no_longer_than_the_ceiling_and_one_window():
    """A heartbeat: every look finds the last request answered and a new one sent."""
    page = Page()
    solver, state = _driver(page)

    def look(_page):
        if state["started"]:
            page.emit("response", Response(state["sent"][-1]))
            state["sent"].append(page.emit("request", Request()))
        return False

    solver.is_captcha_solved = look
    with pytest.raises(CaptchaSolveError, match="after 2 solve loops"):
        solver._solve_impl(page, _now(), [])
    assert _gap(state) < CEILING_MS + WINDOW_MS * 3


def test_nothing_in_flight_costs_nothing():
    page = Page()
    solver, state = _driver(page)
    state["on_look"] = lambda: [page.emit("response", Response(r)) for r in state["sent"]] and None
    with pytest.raises(CaptchaSolveError):
        solver._solve_impl(page, _now(), [])
    assert _gap(state) < CEILING_MS / 2, f"an answered request held the round for {_gap(state):.0f}ms"


@pytest.mark.parametrize("setup", [{"before_answer": True}, {"kind": "image"}])
def test_a_request_that_is_not_the_answers_holds_nothing(setup):
    page = Page()
    solver, state = _driver(page)
    state.update(setup)
    with pytest.raises(CaptchaSolveError):
        solver._solve_impl(page, _now(), [])
    assert _gap(state) < CEILING_MS / 2


def test_a_round_that_performed_nothing_still_looks_once_and_goes_on():
    page = Page()
    solver, state = _driver(page, interacts=False)
    with pytest.raises(CaptchaSolveError):
        solver._solve_impl(page, _now(), [])
    assert _gap(state) < CEILING_MS / 2
    assert Phase.AWAIT_VERDICT not in solver._budget.totals
