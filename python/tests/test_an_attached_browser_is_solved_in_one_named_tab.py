"""`attach` solves in exactly one tab of someone else's browser, and says why when it cannot tell which.

The twin of js/src/an-attached-browser-is-solved-in-one-named-tab.test.ts: both ports pick the tab by the same rule.
"""
import json
import subprocess
import sys
from dataclasses import dataclass

import pytest

from captchakraken.attach import pick_tab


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


def test_a_browser_with_no_tabs_is_an_error_not_a_crash():
    with pytest.raises(ValueError, match=r"Open tabs: none\."):
        pick_tab([])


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


def test_a_browser_that_is_not_there_is_one_json_line_and_exit_1():
    """Stdout is the wire to the MCP server and the n8n node, so even a failure is exactly one JSON line on it."""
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
        subprocess.run(["echo", "a child's output"], check=True)
        print("the solver's own log")
        return attach.AttachResult(url="https://example.com/login",
                                   result=SolveResult(is_solved=True, final_mouse_position=(0.0, 0.0)))

    monkeypatch.setattr(attach, "solve_over_cdp", solve)
    with pytest.raises(SystemExit) as exited:
        cli._attach(["--cdp", "http://127.0.0.1:9222"])
    out, err = capfd.readouterr()
    assert exited.value.code == 0
    assert json.loads(out) == {"solved": True, "url": "https://example.com/login", "verdicts": []}
    assert "a child's output" in err and "the solver's own log" in err
