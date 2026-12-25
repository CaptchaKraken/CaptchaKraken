"""ALTCHA's toggle passes on one click with no model call, and its code challenge is one typed answer.

Two traps are pinned here. The widget fills its hidden field before it shows the code challenge, so a filled field is
not a solve; and its proof of work can outlast the wait after a click, when a second click would start it over.
The JS test of the same name drives the same page.
"""

from __future__ import annotations

import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))

sync_playwright = pytest.importorskip("playwright.sync_api", reason="playwright not installed").sync_playwright

from captchakraken.kinds import Vendor  # noqa: E402
from captchakraken.page_solver import PageSolver, PageSolverConfig  # noqa: E402

PAGE = (Path(__file__).parent / "fixtures" / "altcha_widget.html").as_uri()


@pytest.fixture(scope="module")
def browser():
    # Any installed Chromium will do: the pinned playwright's own build is often not the one in the cache.
    cache = Path.home() / ".cache" / "ms-playwright"
    builds = [{}] + [{"executable_path": str(exe)} for exe in sorted(cache.glob("chromium-*/chrome-*/chrome"), reverse=True)]
    with sync_playwright() as p:
        failures = []
        for kwargs in builds:
            try:
                b = p.chromium.launch(headless=True, args=["--no-sandbox", "--disable-dev-shm-usage"], **kwargs)
                break
            except Exception as exc:  # noqa: BLE001
                failures.append(str(exc).splitlines()[0])
        else:
            pytest.skip(f"no chromium: {failures}")
        yield b
        b.close()


def _solve(browser, monkeypatch, query, answers=()):
    monkeypatch.setenv("CAPTCHA_REPORT_OUTCOME", "0")
    page = browser.new_page()
    try:
        page.goto(f"{PAGE}?{query}")
        solver = PageSolver(PageSolverConfig(humanization="none", post_submit_change_timeout_ms=200))
        asked, left = [], list(answers)

        def answer(_shot, vendor, _retry, text_mode=False):
            asked.append((vendor, text_mode))
            return [{"action": "type", "text": left.pop(0)}], []

        solver._get_solution = answer
        assert solver.solve(page).is_solved
        assert page.get_attribute(".altcha", "data-state") == "verified"
        assert page.input_value("[name=username]") == "", "the code went into the host form"
        return asked, page.evaluate("window.seen")
    finally:
        page.close()


@pytest.mark.parametrize("query", ["work=50", "work=1500", "work=1500&onload=1"])
def test_the_toggle_is_started_once_and_asks_no_model(browser, monkeypatch, query):
    asked, seen = _solve(browser, monkeypatch, query)
    assert asked == []
    assert seen["started"] == 1, "a working widget was clicked again, which starts it over"


def test_the_code_is_one_typed_answer(browser, monkeypatch):
    asked, seen = _solve(browser, monkeypatch, "code=1", ["AB3DE"])
    assert asked == [(Vendor.ALTCHA, True)]
    assert seen["answers"] == ["AB3DE"]


def test_a_refused_code_is_answered_again_on_a_new_one(browser, monkeypatch):
    asked, seen = _solve(browser, monkeypatch, "code=1", ["XXXXX", "AB3DE"])
    assert len(asked) == 2 and seen == {"started": 2, "answers": ["XXXXX", "AB3DE"]}


def test_a_code_too_short_to_send_deals_a_new_one(browser, monkeypatch):
    asked, seen = _solve(browser, monkeypatch, "code=1", ["AB", "AB3DE"])
    assert len(asked) == 2 and seen == {"started": 2, "answers": ["AB3DE"]}
