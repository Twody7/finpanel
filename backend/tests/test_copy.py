"""The backend's own words reach the page whenever a reason isn't mapped to the frontend's copy
(a problem's `detail`, or its `title` without one). finpanel's owner isn't technical: like
`frontend/src/shared/i18n/copy.test.ts` for `en.json`, no "server", "instance" or "OAuth"."""

from __future__ import annotations

import importlib
import re
from types import ModuleType

import pytest

MODULES = (
    "finpanel.core.errors",
    "finpanel.modules.auth.errors",
    "finpanel.modules.backup.errors",
    "finpanel.modules.backup.guard",
    "finpanel.modules.backup.restore",
    "finpanel.modules.backup.restore_router",
    "finpanel.modules.banking.errors",
    "finpanel.modules.expenses.errors",
    "finpanel.modules.gdrive.errors",
    "finpanel.modules.household.service",
    "finpanel.modules.plan.errors",
)
# Whole words only: "for instance" would be caught too, and is worth rephrasing anyway.
JARGON = re.compile(r"\b(servers?|server's|instances?|oauth)\b", re.IGNORECASE)


def _messages(module: ModuleType) -> dict[str, str]:
    """The module's message constants: upper-case names bound to text with a space in it."""
    return {
        name: value
        for name, value in vars(module).items()
        if name.isupper() and isinstance(value, str) and " " in value
    }


@pytest.mark.parametrize("name", MODULES)
def test_no_message_says_server_instance_or_oauth(name: str) -> None:
    messages = _messages(importlib.import_module(name))
    assert {k: v for k, v in messages.items() if JARGON.search(v)} == {}


def test_the_scan_sees_the_messages() -> None:
    """A guard that reads nothing guards nothing."""
    assert "ALREADY_SET_UP" in _messages(importlib.import_module(MODULES[9]))
    assert "WRONG_KEY" in _messages(importlib.import_module(MODULES[4]))
    assert "SETUP_DONE" in _messages(importlib.import_module(MODULES[3]))
