"""MTCaptcha says "Verified Successfully" inside its frame and fills a hidden field on the host page. With neither read, two right answers out of two were typed again until the solve failed."""

from captchakraken.page_solver import PageSolver, PageSolverConfig
from fake_dom import FakeNode, fake_scope

FIELD = '[name="mtcaptcha-verifiedtoken"]'


def _solved(value: str) -> bool:
    page = fake_scope([FakeNode([FIELD], visible=False, value=value)])
    return PageSolver(config=PageSolverConfig()).is_captcha_solved(page)


def test_the_filled_token_field_is_a_solve():
    assert _solved("v1(token)") is True


def test_an_empty_token_field_is_not():
    assert _solved("") is False
