"""Cloudflare draws its checkbox in a closed shadow root, where no selector reaches: the browser's own frame list does.
A vendor's frame is its checkbox only at a size the vendor draws one at. Sizes measured live on 2026-12-30 in Chrome and
Camoucat. Mirrors js/src/a-checkbox-in-a-closed-root-is-found.test.ts."""

from __future__ import annotations

from typing import Any, List, Optional, Tuple

import pytest

from captchakraken.kinds import FrameRole, Vendor
from captchakraken.page_solver import PageSolver, PageSolverConfig
from captchakraken.selectors import WIDGET_PROBES, SelectorConfigError, load_config
from fake_dom import FakeHandle, FakeNode, FakeScope, fake_scope, iframe_matches

CF = "https://challenges.cloudflare.com/cdn-cgi/challenge-platform/h/b/turnstile/if/ov2/av0/rcv/x/0x4/auto/fbE/new/normal"
RC = "https://www.google.com/recaptcha/api2/anchor?ar=1&k=6Lf&size=normal"
HC = "https://newassets.hcaptcha.com/captcha/v1/abc/static/hcaptcha.html#frame=checkbox&id=0"


class SizedHandle(FakeHandle):
    def __init__(self, node: FakeNode, size: Tuple[int, int]) -> None:
        super().__init__(node)
        self.size = size

    def evaluate(self, script: str, arg: Any = None) -> Any:
        return arg in self.node.matches if "matches" in script else list(self.size)


class Frame:
    """A frame as the browser lists it; the page's own has no parent."""

    def __init__(self, url: str, size: Tuple[int, int] = (0, 0), visible: bool = True, parent: Optional["Frame"] = None) -> None:
        self.url, self.parent_frame = url, parent
        node = FakeNode(iframe_matches(url, [p.selector for p in WIDGET_PROBES]), visible=visible, src=url)
        self.handle = SizedHandle(node, size)

    def frame_element(self) -> SizedHandle:
        return self.handle

    def locator(self, selector: str) -> Any:
        return fake_scope([]).locator(selector)


class Page(FakeScope):
    def __init__(self, listed: List[Frame], reachable: List[Frame] = ()) -> None:
        super().__init__(lambda sel: [f.handle for f in reachable if sel in f.handle.node.matches])
        self.frames = listed


MAIN = Frame("https://example.com/")


def _detect(page: Any) -> Any:
    widget = PageSolver(config=PageSolverConfig()).detect_captcha(page)
    return (widget.vendor, widget.role, widget.element) if widget else None


@pytest.mark.parametrize("url, vendor, sizes", [
    (CF, Vendor.TURNSTILE, [(300, 65), (420, 65), (150, 140)]),
    (RC, Vendor.RECAPTCHA, [(304, 78), (164, 144)]),
    (HC, Vendor.HCAPTCHA, [(302, 76), (158, 138)]),
])
def test_every_standard_checkbox_is_found_in_a_closed_root_and_out_of_one(url, vendor, sizes):
    for size in sizes:
        f = Frame(url, size, parent=MAIN)
        assert _detect(Page([MAIN, f])) == (vendor, FrameRole.CHECKBOX, f.handle), f"closed root, {size}"
        assert _detect(Page([MAIN, f], [f])) == (vendor, FrameRole.CHECKBOX, f.handle), f"open page, {size}"


@pytest.mark.parametrize("url, size", [(CF, (0, 0)), (CF, (300, 150)), (CF, (500, 600)), (RC, (256, 60)), (HC, (300, 150))])
def test_a_frame_of_any_other_size_is_not_the_checkbox(url, size):
    f = Frame(url, size, parent=MAIN)
    assert _detect(Page([MAIN, f])) is None
    assert _detect(Page([MAIN, f], [f])) is None
    text = PageSolver(config=PageSolverConfig())._no_widget_message(Loaded([MAIN, f]))
    assert "not the size of a checkbox" in text and f"{size[0]}x{size[1]}" in text


class Loaded(Page):
    """A page with the vendor's code on it, so the message goes on to say what was drawn."""

    def evaluate(self, *_: Any) -> Any:
        return [f.url for f in self.frames]


def test_the_checkbox_is_found_beside_a_frame_of_the_wrong_size():
    badge, box = Frame(RC, (256, 60), parent=MAIN), Frame(RC, (304, 78), parent=MAIN)
    assert _detect(Page([MAIN, badge, box], [badge, box]))[2] is box.handle


def test_a_hidden_frame_and_one_inside_a_hidden_frame_are_not_shown():
    hidden = Frame("https://shop.example/embed", (600, 400), visible=False, parent=MAIN)
    shown = Frame("https://shop.example/embed", (600, 400), parent=MAIN)
    assert _detect(Page([MAIN, Frame(CF, (300, 65), visible=False, parent=MAIN)])) is None
    assert _detect(Page([MAIN, hidden, Frame(CF, (300, 65), parent=hidden)])) is None
    assert _detect(Page([MAIN, shown, Frame(CF, (300, 65), parent=shown)])) is not None
    deep = hidden
    for _ in range(6):
        deep = Frame("https://shop.example/embed", (600, 400), parent=deep)
    assert _detect(Page([MAIN, Frame(CF, (300, 65), parent=deep)])) is None


def test_a_frame_inside_the_vendors_own_frame_is_part_of_that_widget():
    outer = Frame(CF, (500, 600), parent=MAIN)
    assert _detect(Page([MAIN, outer, Frame(CF, (300, 65), parent=outer)])) is None


def test_a_page_that_lists_no_frames_still_works():
    assert _detect(fake_scope([])) is None


@pytest.mark.parametrize("sizes", [[[300, 65]], [["300", 320, 60, 70]], "300x65", [[True, 1, 1, 1]], [[320, 258, 70, 90]], [[-1, 5, 1, 1]]])
def test_a_size_that_is_not_four_numbers_is_named(sizes):
    with pytest.raises(SelectorConfigError, match="turnstile.checkbox_sizes"):
        load_config({"vendors": {"turnstile": {"hosts": [], "checkbox_sizes": sizes}}})
