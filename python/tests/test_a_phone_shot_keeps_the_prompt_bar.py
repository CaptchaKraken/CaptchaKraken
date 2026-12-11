"""On a phone, the board is photographed with the bar the union adds (`_WithAnswerBox.screenshot`).

A phone lays a page out wider than its screen and zooms it out, so no viewport capture holds the board in its own
coordinates and the element photographs itself. The element was Yidun's panel-plus-bar union, and photographing
"itself" meant the panel alone: the 请依次点击 bar naming the characters and their order was cut off, and the pointer
gave the same wrong clicks every round (Tier 3 mobile 0/4 on 2026-12-11, mouse 4/4 on the same boards). Mirror of
`js/src/a-phone-shot-keeps-the-prompt-bar.test.ts`.
"""

from __future__ import annotations

import struct
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))

from captchakraken.page_solver import SLIDER_TRACK_MAX_GROWTH, PageSolver, _WithAnswerBox  # noqa: E402

# Yidun's float layout: a 320x175 panel over a separate 320x40 bar, siblings under .yidun. The page is wider than a
# phone's screen, which is what makes the phone zoom it out; the spacer puts the board below the first screenful.
PAGE = (
    '<meta name="viewport" content="width=980">'
    '<div style="width:980px;height:900px"></div>'
    '<div class="yidun" style="width:320px">'
    '<div class="yidun_panel" style="height:175px;background:#3a6"></div>'
    '<div class="yidun_control" style="height:40px;background:#c33">请依次点击</div></div>'
)


def _png_size(path: Path) -> tuple:
    return struct.unpack(">II", path.read_bytes()[16:24])


def _launch(p):
    cache = Path.home() / ".cache" / "ms-playwright"
    failures = []
    for kwargs in [{}] + [{"executable_path": str(exe)} for exe in sorted(cache.glob("chromium-*/chrome-*/chrome"), reverse=True)]:
        try:
            return p.chromium.launch(headless=True, args=["--no-sandbox", "--disable-dev-shm-usage"], **kwargs)
        except Exception as exc:  # noqa: BLE001
            failures.append(str(exc).splitlines()[0])
    pytest.skip(f"no chromium: {failures}")


def test_on_a_phone_the_shot_holds_the_panel_and_the_bar_under_it(tmp_path: Path) -> None:
    sync_playwright = pytest.importorskip("playwright.sync_api", reason="playwright not installed").sync_playwright
    from PIL import Image

    with sync_playwright() as p:
        browser = _launch(p)
        try:
            ctx = browser.new_context(**p.devices["Pixel 7"])
            page = ctx.new_page()
            page.set_content(PAGE)
            solver = PageSolver()
            solver._page = page
            panel = page.query_selector(".yidun_panel")
            board = _WithAnswerBox(panel, page.query_selector(".yidun_control"), SLIDER_TRACK_MAX_GROWTH)
            assert board.bounding_box()["height"] == pytest.approx(215, abs=1)

            out = tmp_path / "board.png"
            solver._screenshot(board, str(out))
            w, h = _png_size(out)
            assert h / w == pytest.approx(215 / 320, abs=0.01), "the shot is not the panel and its bar"
            img = Image.open(out).convert("RGB")
            r, g, b = img.getpixel((w // 2, h - 3))
            assert r > 150 and g < 100, f"the bottom of the shot is not the bar: {(r, g, b)}"
            r, g, b = img.getpixel((w // 2, 3))
            assert g > r, f"the top of the shot is not the panel: {(r, g, b)}"
        finally:
            browser.close()


def test_a_union_no_bigger_than_its_element_is_the_elements_own_shot() -> None:
    calls = []

    class El:
        def bounding_box(self):
            return {"x": 0, "y": 0, "width": 320, "height": 175}

        def screenshot(self, **kw):
            calls.append(kw)
            return b"png"

    far = type("Far", (), {"bounding_box": lambda self: {"x": 0, "y": 2000, "width": 320, "height": 40}})()
    assert _WithAnswerBox(El(), far, SLIDER_TRACK_MAX_GROWTH).screenshot(path="x.png") == b"png"
    assert calls == [{"path": "x.png"}]
