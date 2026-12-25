"""Solve a captcha in a browser someone else is driving: an agent's, an automation platform's, or a remote service's.

The Python twin of the TypeScript driver's `attach.ts`; both pick the tab by the same rule and answer the same way.
"""
from dataclasses import dataclass
from typing import Optional, Protocol, Sequence, TypeVar
from urllib.parse import urlsplit

from .page_solver import PageSolver, PageSolverConfig, SolveResult


class AttachedTab(Protocol):
    @property
    def url(self) -> str: ...


Tab = TypeVar("Tab", bound=AttachedTab)


@dataclass(frozen=True)
class AttachResult:
    url: str
    result: SolveResult


# These carry a document or a script in the URL itself, so nothing past the scheme is shown.
_INLINE_SCHEMES = {"data", "javascript", "blob"}


def shown_url(url: str) -> str:
    """A tab as an error or `attach`'s answer shows it: scheme, host and path, never the credentials, query or
    fragment, which carry tokens."""
    try:
        parts = urlsplit(url)
    except ValueError:
        return "[unreadable URL]"
    if parts.scheme in _INLINE_SCHEMES:
        return f"{parts.scheme}:[hidden]"
    host = parts.netloc.rsplit("@", 1)[-1]
    return f"{parts.scheme}://{host}{parts.path}" if host else f"{parts.scheme}:{parts.path}" if parts.scheme else parts.path


def pick_tab(tabs: Sequence[Tab], url_contains: Optional[str] = None) -> Tab:
    """The one tab to solve in. Ambiguity is an error, never a guess: a click in the wrong tab is a click on someone's page."""
    if not tabs:
        raise ValueError("The browser has no open tabs.")
    candidates = list(tabs) if url_contains is None else [t for t in tabs if url_contains in t.url]
    if len(candidates) == 1:
        return candidates[0]
    open_tabs = ", ".join(shown_url(t.url) for t in tabs)
    if not candidates:
        raise ValueError(f'No open tab\'s URL contains "{url_contains}". Open tabs: {open_tabs}.')
    if url_contains is None:
        raise ValueError(f"The browser has {len(tabs)} tabs open; pass part of the URL of the one to solve "
                         f"(urlContains, url_contains or --url-contains). "
                         f"Open tabs: {open_tabs}.")
    raise ValueError(f'{len(candidates)} tabs\' URLs contain "{url_contains}"; pass a longer part of its URL. '
                     f"Open tabs: {open_tabs}.")


def solve_over_cdp(cdp_url: str, url_contains: Optional[str] = None,
                   config: Optional[PageSolverConfig] = None) -> AttachResult:
    """Attach to a running Chromium, solve the captcha in one of its tabs, and detach.

    `cdp_url` is the browser's DevTools endpoint: `http://127.0.0.1:9222` for a browser started with
    `--remote-debugging-port=9222`, or the `ws://`/`wss://` URL a remote browser service gives you. Detaching leaves
    the browser and its tabs open and clears nothing. Needs the `attach` extra: `pip install "captchakraken[attach]"`.
    """
    try:
        from playwright.sync_api import sync_playwright
    except ModuleNotFoundError as e:
        raise ModuleNotFoundError('Attaching to a running browser needs Playwright: '
                                  'pip install "captchakraken[attach]"') from e

    with sync_playwright() as p:
        browser = p.chromium.connect_over_cdp(cdp_url)
        try:
            tab = pick_tab([page for context in browser.contexts for page in context.pages], url_contains)
            return AttachResult(url=tab.url, result=PageSolver(config=config).solve(tab))
        finally:
            # On a CDP connection close() disconnects; it does not close the browser or any tab this call did not open.
            browser.close()
