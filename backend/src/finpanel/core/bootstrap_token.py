"""The setup token that gates first-run bootstrap.

`POST /setup/bootstrap` creates the instance's only login and is necessarily unauthenticated,
so whoever reaches it first while no user exists would own the instance. A token closes that
race: the api generates one on first start (or after `reset-account`), keeps it in
`<FINPANEL_DATA_DIR>/bootstrap-token`, and prints it to its log; the wizard asks for it.
`FINPANEL_BOOTSTRAP_TOKEN` in the environment takes precedence for operators who prefer to
choose it themselves.
"""

from __future__ import annotations

import os
import secrets
from pathlib import Path

from finpanel.core.config import Settings

FILENAME = "bootstrap-token"


def token_path(settings: Settings) -> Path:
    return settings.data_dir / FILENAME


def _write(path: Path) -> str:
    path.parent.mkdir(parents=True, exist_ok=True)
    token = secrets.token_urlsafe(24)
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w") as f:
        f.write(token + "\n")
    return token


def resolve(settings: Settings) -> str:
    """The effective setup token: the environment's, else the stored one, else a new one."""
    if settings.bootstrap_token is not None and settings.bootstrap_token.get_secret_value():
        return settings.bootstrap_token.get_secret_value()
    path = token_path(settings)
    if path.exists():
        stored = path.read_text().strip()
        if stored:
            return stored
    return _write(path)


def current(settings: Settings, started_with: str) -> str:
    """The token in force now, read on every use: `reset-account` rotates the file while the
    api runs, and the old token (printed to the api log at the first start) must stop working
    at once, not at the next restart. Never writes: with the file gone, the token the api
    started with stands."""
    if settings.bootstrap_token is not None and settings.bootstrap_token.get_secret_value():
        return settings.bootstrap_token.get_secret_value()
    try:
        stored = token_path(settings).read_text().strip()
    except OSError:
        stored = ""
    return stored or started_with


def accepts(settings: Settings, started_with: str, given: str | None) -> bool:
    """Whether `given` is the token in force, compared in constant time as bytes (any text,
    non-ASCII included, is simply refused)."""
    if not given:
        return False
    expected = current(settings, started_with)
    return secrets.compare_digest(given.strip().encode(), expected.encode())


def rotate(settings: Settings) -> str:
    """Replace the stored token (used after `reset-account`, which reopens bootstrap).

    An environment-provided token cannot be rotated from here; it is returned unchanged so the
    caller can still tell the operator which token applies.
    """
    if settings.bootstrap_token is not None and settings.bootstrap_token.get_secret_value():
        return settings.bootstrap_token.get_secret_value()
    return _write(token_path(settings))


def announce(token: str, public_url: str) -> str:
    """The message printed to the api log while the instance has no login yet."""
    return (
        "\n"
        "==================================================================\n"
        "  finpanel has no login yet. Open the setup wizard at\n"
        f"    {public_url}/setup\n"
        "  and enter this setup token when it asks for one:\n"
        f"    {token}\n"
        "  (also stored in the api container at /data/bootstrap-token)\n"
        "==================================================================\n"
    )
