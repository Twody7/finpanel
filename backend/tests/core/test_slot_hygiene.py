"""The restore slot is process-wide: a test that leaves it held, as a failing one may, must not
turn the next tests' restores into 409s (tests/conftest.py, `_restore_slot_free`). Two tests,
in this order."""

from __future__ import annotations

from finpanel.modules.backup.slot import SLOT


def test_a_test_that_leaves_the_slot_held() -> None:
    assert SLOT.take() is not None


def test_the_next_test_finds_it_free() -> None:
    assert not SLOT.busy()
