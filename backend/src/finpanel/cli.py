"""Operator commands, run inside the api container:

    docker compose exec api python -m finpanel.cli reset-account

They need the same environment as the API (DATABASE_URL, FINPANEL_*), which the container has.
"""

from __future__ import annotations

import argparse
import asyncio
import sys
from collections.abc import Sequence

from finpanel.core.config import get_settings
from finpanel.core.db import make_engine, make_session_factory
from finpanel.modules.auth.service import reset_account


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
    public_url = get_settings().public_url.rstrip("/")
    if not removed:
        print(f"No account to remove. Open {public_url}/setup to create one.")
        return 0
    print(f"Removed account(s): {', '.join(removed)}.")
    print(f"Open {public_url}/setup to create a new one. Household data was kept.")
    print(
        "Until you do, anyone who can reach the server can claim the instance; "
        "set FINPANEL_BOOTSTRAP_TOKEN in .env if it is exposed.",
        file=sys.stderr,
    )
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
    return parser


def main(argv: Sequence[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    result: int = args.func(args)
    return result


if __name__ == "__main__":
    sys.exit(main())
