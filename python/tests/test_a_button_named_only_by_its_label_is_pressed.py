"""Prosopo's Next is `<div role="button" aria-label="Next"><span></span></div>`: no text at all. The picks were right and
never sent."""

import pytest

from captchakraken.selectors import submit_by_text

html = pytest.importorskip("lxml.html")


def _found(markup, word):
    return html.fromstring(f"<div>{markup}</div>").xpath(submit_by_text(word).removeprefix("xpath="))


@pytest.mark.parametrize("tag", ['div role="button"', "button"])
def test_the_label_names_the_button(tag):
    assert len(_found(f'<{tag} aria-label="Next"><span></span></{tag.split()[0]}>', "next")) == 1


def test_a_label_that_only_contains_the_word_does_not():
    assert _found('<button aria-label="Next picture in the gallery"></button>', "next") == []


def test_the_text_still_does():
    assert len(_found("<button>Verify</button>", "verify")) == 1
