"""`attach` solves in exactly one tab of someone else's browser, and says why when it cannot tell which.

The twin of js/src/an-attached-browser-is-solved-in-one-named-tab.test.ts: both ports pick the tab by the same rule.
"""
import json
import subprocess
import sys
from dataclasses import dataclass

import pytest

from captchakraken.attach import pick_tab, shown_url


@dataclass(frozen=True)
class Tab:
    url: str


def test_the_only_open_tab_is_the_one_solved():
    only = Tab("https://example.com/login")
    assert pick_tab([only]) is only


def test_url_contains_picks_the_one_matching_tab_out_of_several():
    login = Tab("https://example.com/login")
    assert pick_tab([Tab("https://news.example.org/"), login], "example.com/login") is login


def test_several_tabs_and_no_url_contains_is_an_error_naming_every_tab_never_a_guess():
    with pytest.raises(ValueError, match=r"2 tabs open; pass part of the URL of the one to solve.*https://a\.test/, https://b\.test/"):
        pick_tab([Tab("https://a.test/"), Tab("https://b.test/")])


def test_a_url_contains_that_matches_no_tab_says_what_is_open():
    with pytest.raises(ValueError, match=r'No open tab\'s URL contains "checkout"\. Open tabs: https://a\.test/'):
        pick_tab([Tab("https://a.test/")], "checkout")


def test_a_url_contains_that_matches_two_tabs_asks_for_a_longer_one():
    with pytest.raises(ValueError, match=r'2 tabs\' URLs contain "a\.test"'):
        pick_tab([Tab("https://a.test/1"), Tab("https://a.test/2")], "a.test")


@pytest.mark.parametrize("url_contains", [None, "login"])
def test_a_browser_with_no_tabs_says_so_with_or_without_url_contains(url_contains):
    with pytest.raises(ValueError, match=r"^The browser has no open tabs\.$"):
        pick_tab([], url_contains)


def _attach(*args: str) -> subprocess.CompletedProcess:
    return subprocess.run([sys.executable, "-m", "captchakraken.cli", "attach", *args],
                          capture_output=True, text=True, timeout=60)


def test_attach_help_describes_the_command_and_acts_on_nothing():
    run = _attach("--cdp", "http://127.0.0.1:9", "--help")
    assert run.returncode == 0
    assert run.stdout.startswith("usage: captchakraken attach --cdp <url>")


def test_attach_without_cdp_is_refused():
    run = _attach("--url-contains", "login")
    assert run.returncode != 0
    assert "--cdp" in run.stderr


def test_an_attach_that_cannot_run_is_one_json_line_and_exit_1():
    """Stdout is the wire to the MCP server, so even a failure is exactly one JSON line on it: here whichever comes
    first, the missing `attach` extra or the closed port."""
    run = _attach("--cdp", "http://127.0.0.1:9")
    assert run.returncode == 1
    lines = run.stdout.strip().splitlines()
    assert len(lines) == 1
    answer = json.loads(lines[0])
    assert answer["solved"] is False and answer["error"]


def test_a_process_the_solver_starts_cannot_print_ahead_of_the_answer(monkeypatch, capfd):
    """A child (a local server waking up) inherits descriptor 1, so moving `sys.stdout` alone would let it through."""
    from captchakraken import attach, cli
    from captchakraken.page_solver import SolveResult

    def solve(cdp_url, url_contains=None, config=None):
        subprocess.run([sys.executable, "-c", "print(\"a child's output\")"], check=True)
        print("the solver's own log")
        return attach.AttachResult(url="https://user:pw@example.com/login?session=SECRET#SECRET",
                                   result=SolveResult(is_solved=True, final_mouse_position=(0.0, 0.0)))

    monkeypatch.setattr(attach, "solve_over_cdp", solve)
    with pytest.raises(SystemExit) as exited:
        cli._attach(["--cdp", "http://127.0.0.1:9222"])
    out, err = capfd.readouterr()
    assert exited.value.code == 0
    assert json.loads(out) == {"solved": True, "url": "https://example.com/login", "verdicts": []}
    assert "a child's output" in err and "the solver's own log" in err


def test_a_browser_whose_tab_cannot_be_picked_is_still_detached(monkeypatch):
    """No real browser: a stand-in `playwright.sync_api` records the connection and the detach."""
    import types

    from captchakraken.attach import solve_over_cdp

    seen = {"connected_to": None, "closed": 0}

    class Browser:
        contexts = [types.SimpleNamespace(pages=[Tab("https://a.test/"), Tab("https://b.test/")])]

        def close(self):
            seen["closed"] += 1

    class Chromium:
        def connect_over_cdp(self, endpoint):
            seen["connected_to"] = endpoint
            return Browser()

    class Playwright:
        chromium = Chromium()

        def __enter__(self):
            return self

        def __exit__(self, *exc):
            return False

    sync_api = types.ModuleType("playwright.sync_api")
    sync_api.sync_playwright = Playwright
    monkeypatch.setitem(sys.modules, "playwright", types.ModuleType("playwright"))
    monkeypatch.setitem(sys.modules, "playwright.sync_api", sync_api)

    with pytest.raises(ValueError, match="2 tabs open"):
        solve_over_cdp("http://127.0.0.1:9222")
    assert seen == {"connected_to": "http://127.0.0.1:9222", "closed": 1}


def test_without_playwright_attaching_says_how_to_install_it(monkeypatch):
    from captchakraken.attach import solve_over_cdp

    monkeypatch.setitem(sys.modules, "playwright.sync_api", None)
    with pytest.raises(ModuleNotFoundError, match=r'pip install "captchakraken\[attach\]"'):
        solve_over_cdp("http://127.0.0.1:9222")


def test_an_error_lists_other_tabs_without_their_query_or_fragment():
    tabs = [Tab("https://user:pw@bank.example/account?session=SECRET#token=SECRET"), Tab("about:blank"),
            Tab("chrome://newtab/")]
    with pytest.raises(ValueError) as raised:
        pick_tab(tabs)
    assert "SECRET" not in str(raised.value) and "pw@" not in str(raised.value)
    assert str(raised.value).endswith("Open tabs: https://bank.example/account, about:blank, chrome://newtab/.")


def test_a_tab_whose_url_is_itself_a_document_or_a_script_shows_only_its_scheme():
    assert shown_url("data:text/html,<p>SECRET</p>") == "data:[hidden]"
    assert shown_url(" \0DATA:text/html,SECRET") == "data:[hidden]"
    assert shown_url("javascript:SECRET") == "javascript:[hidden]"
    assert shown_url("blob:https://a.test/SECRET") == "blob:[hidden]"


def test_a_url_that_does_not_parse_is_shown_without_its_credentials_too():
    assert shown_url("https://user:pw@host:bad/path?token=SECRET") == "https://host:bad/path"
    assert shown_url("https://user:pw@[bad/path?token=SECRET") == "[unreadable URL]"


def test_a_refused_connection_is_one_json_line_carrying_the_reason(monkeypatch, capfd):
    """The CI install has no Playwright, so the solve is stubbed to fail the way a closed port does."""
    from captchakraken import attach, cli

    def refused(cdp_url, url_contains=None, config=None):
        raise ConnectionRefusedError(f"connect ECONNREFUSED {cdp_url}")

    monkeypatch.setattr(attach, "solve_over_cdp", refused)
    with pytest.raises(SystemExit) as exited:
        cli._attach(["--cdp", "http://127.0.0.1:9"])
    out, _ = capfd.readouterr()
    assert exited.value.code == 1
    assert json.loads(out) == {"solved": False, "error": "connect ECONNREFUSED http://127.0.0.1:9"}
