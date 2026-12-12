"""Every test runs on the same random numbers every time.

The driver is random on purpose: myuri draws each hand's seed from `random`, and a selection is pressed nearest-first
only four times in five. Unseeded, a test that read one draw failed one run in five or six (a tile's two points,
4/20; a mouse path that came out straight, 1/6) and passed on the re-run, which says nothing about the code. Seeded
from the test's own id, each test sees its own fixed stream: a failure reproduces, and no two tests share one.
"""
from __future__ import annotations

import random
import zlib

import pytest


@pytest.fixture(autouse=True)
def _seeded_random(request: pytest.FixtureRequest):
    state = random.getstate()
    random.seed(zlib.crc32(request.node.nodeid.encode()))
    yield
    random.setstate(state)
