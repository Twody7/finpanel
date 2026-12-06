"""Operator commands, run inside the api container:

    docker compose exec api python -m finpanel.cli reset-account
    docker compose exec api python -m finpanel.cli unlock <username>

They need the same environment as the API (DATABASE_URL, FINPANEL_*), which the container has.
"""

from __future__ import annotations

import argparse
import asyncio
import sys
from collections.abc import Sequence

from finpanel.core import bootstrap_token
from finpanel.core.config import get_settings
from finpanel.core.db import make_engine, make_session_factory
from finpanel.modules.auth.service import reset_account, unlock


def _confirm(prompt: str) -> bool:
    if not sys.stdin.isatty():
        return False
    return input(prompt).strip().lower() in {"y", "yes"}


async def _reset_account() -> list[str]:
    settings = get_settings()
    engine = make_engine(settings.database_url.get_secret_value())
    try:
        async with make_session_factory(engine)() as session:
            removed = await reset_account(session)
            await session.commit()
            return removed
    finally:
        await engine.dispose()


def cmd_reset_account(args: argparse.Namespace) -> int:
    if not args.yes and not _confirm(
        "This removes the login (and its two-factor setup) but keeps every other record. "
        "Continue? [y/N] "
    ):
        print("Aborted. Pass --yes to skip the prompt.", file=sys.stderr)
        return 2
    removed = asyncio.run(_reset_account())
    settings = get_settings()
    public_url = settings.public_url.rstrip("/")
    # Bootstrap is open again, so it gets a fresh token. The running api reads the file on
    # every setup request, so the old token stops working now, without a restart.
    token = bootstrap_token.rotate(settings)
    if not removed:
        print(f"No account to remove. Open {public_url}/setup to create one.")
    else:
        print(f"Removed account(s): {', '.join(removed)}. Household data was kept.")
    print(bootstrap_token.announce(token, public_url))
    if settings.bootstrap_token is not None and settings.bootstrap_token.get_secret_value():
        print(
            "WARNING: FINPANEL_BOOTSTRAP_TOKEN is set, so the setup token can't change: anyone "
            "who has seen it can create the new login. Set a new value (or remove it to get a "
            "generated one), then restart the api: docker compose up -d api",
            file=sys.stderr,
        )
    return 0


async def _unlock(username: str) -> str | None:
    settings = get_settings()
    engine = make_engine(settings.database_url.get_secret_value())
    try:
        async with make_session_factory(engine)() as session:
            found = await unlock(session, username)
            await session.commit()
            return found
    finally:
        await engine.dispose()


def cmd_unlock(args: argparse.Namespace) -> int:
    found = asyncio.run(_unlock(args.username))
    if found is None:
        print(f"Nobody signs in as {args.username}.", file=sys.stderr)
        return 1
    print(f"Unlocked {found}: they can sign in again now.")
    return 0


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog="python -m finpanel.cli")
    sub = parser.add_subparsers(dest="command", required=True)
    reset = sub.add_parser(
        "reset-account",
        help="delete the login so the setup wizard can create a new one; keeps all other data",
    )
    reset.add_argument("--yes", action="store_true", help="do not ask for confirmation")
    reset.set_defaults(func=cmd_reset_account)
    unlock_cmd = sub.add_parser(
        "unlock",
        help="lift a person's sign-in lock after too many failed attempts; changes nothing else",
    )
    unlock_cmd.add_argument("username")
    unlock_cmd.set_defaults(func=cmd_unlock)
    return parser


def main(argv: Sequence[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    result: int = args.func(args)
    return result


if __name__ == "__main__":
    sys.exit(main())
