"""Rotate the master key: a new data key, every stored secret sealed again under it, and the
old wrapping deleted, in one database transaction (`settings.service.rotate_master_key`).

Run with the api and worker stopped, in a container of the api's image (`make
rotate-master-key`):

    docker compose stop api worker
    docker compose run --rm api python -m finpanel.rotate_key
    docker compose up -d

The old key is the one finpanel resolves now (`core/master_key.resolve`); neither key ever
travels on a command line.

- A generated key (`/data/master.key`): a new one is generated. It is staged as
  `master.key.new` before the transaction and put in place after it commits; a start that
  finds it still staged adopts it only when it alone opens the data (`backup/startup.py`).
  The replaced key is kept as `master.key.before-rotate-<timestamp>`: backups made before the
  rotation open only with it.
- `FINPANEL_MASTER_KEY` or `FINPANEL_MASTER_KEY_FILE`: the new key is read from stdin (asked
  twice on a terminal), and the operator puts it in `.env` (or the file) before starting again.
"""

from __future__ import annotations

import argparse
import asyncio
import getpass
import sys
from collections.abc import Callable, Sequence
from dataclasses import dataclass
from datetime import UTC, datetime

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from finpanel.core import crypto, master_key
from finpanel.core.config import Settings, get_settings
from finpanel.core.db import make_engine, make_session_factory
from finpanel.core.models_registry import import_all_models
from finpanel.modules.auth.rekey import SECRET_COLUMNS as AUTH_SECRETS
from finpanel.modules.banking.service import SECRET_COLUMNS as BANKING_SECRETS
from finpanel.modules.investments.exchange.service import SECRET_COLUMNS as KRAKEN_SECRETS
from finpanel.modules.settings.service import SecretColumns, rotate_master_key

# Every sealed column outside settings, by the module that owns it. A column no entry claims
# makes the rotation refuse before it changes anything (and a test fails).
SECRET_COLUMNS: tuple[SecretColumns, ...] = (AUTH_SECRETS, BANKING_SECRETS, KRAKEN_SECRETS)


class RotationRefusedError(Exception):
    """Nothing was changed; the message says why (it never quotes a key)."""


def read_new_key(stdin: Callable[[], str] | None = None) -> bytes:
    """The new key from stdin: asked twice on a terminal, else its whole input."""
    if stdin is None and sys.stdin.isatty():
        first = getpass.getpass("New encryption key (base64, 32 bytes): ")
        if getpass.getpass("Type it again: ") != first:
            raise RotationRefusedError("the two keys typed differ")
        text_in = first
    else:
        text_in = (stdin or sys.stdin.read)()
    try:
        return master_key.parse(text_in)
    except ValueError:
        raise RotationRefusedError(
            "the new key is not 32 random bytes as base64 (make one with: openssl rand -base64 32)"
        ) from None


@dataclass
class _Progress:
    """How far the database got: once COMMIT is sent, the outcome may be the new key even if
    no answer came back, so nothing may be thrown away after that point."""

    commit_sent: bool = False
    committed: bool = False


async def _compact(engine: AsyncEngine) -> None:
    """Best effort, after the commit: rewrite data_key's file so the deleted row (the data key
    the old master key wrapped) is not left in its dead tuples on the db volume."""
    try:
        async with engine.connect() as conn:
            await conn.execution_options(isolation_level="AUTOCOMMIT")
            await conn.execute(text("VACUUM FULL data_key"))
    except Exception:  # noqa: BLE001 - the rotation itself is done
        print("note: could not compact the data_key table (VACUUM FULL)", file=sys.stderr)


async def _rotate_database(
    settings: Settings, old: bytes, new: bytes, progress: _Progress | None = None
) -> None:
    progress = progress or _Progress()
    import_all_models()
    engine = make_engine(settings.database_url.get_secret_value())
    try:
        async with make_session_factory(engine)() as session:
            try:
                await rotate_master_key(session, old, new, SECRET_COLUMNS)
            except RuntimeError as exc:
                await session.rollback()
                raise RotationRefusedError(str(exc)) from None
            progress.commit_sent = True
            await session.commit()
            progress.committed = True
        await _compact(engine)
    finally:
        await engine.dispose()


UNKNOWN_GENERATED = (
    "The rotation stopped after the database was told to commit, so it may already use the "
    "new key. Both keys are kept: the new one in /data/master.key.new, the old one in "
    "/data/{kept}. Don't delete either. Start finpanel (docker compose up -d): it puts in "
    "place whichever key opens the data."
)
UNKNOWN_SET = (
    "The rotation stopped after the database was told to commit, so it may already use the "
    "new key. Keep both keys. Start finpanel with the new key; if it says the key does not "
    "match the data, start it with the old key instead."
)


def rotate(settings: Settings, read_key: Callable[[], bytes] = read_new_key) -> str:
    """Rotates and returns what the operator must do next. Raises RotationRefusedError (nothing
    changed) when the database refuses the keys."""
    current = master_key.resolve(settings, create=False)
    progress = _Progress()
    if current.source != "generated":
        new = read_key()
        try:
            asyncio.run(_rotate_database(settings, current.key, new, progress))
        except BaseException:
            if progress.commit_sent:
                print(UNKNOWN_SET, file=sys.stderr)
            raise
        where = "FINPANEL_MASTER_KEY" if current.source == "env" else "FINPANEL_MASTER_KEY_FILE"
        return (
            f"Every secret is now sealed under the new key. Put the new key in {where} "
            "(in .env, or the file it names), save a copy where you keep the old one, then "
            "start finpanel again (docker compose up -d). Backups made before now open only "
            "with the old key: keep it too."
        )

    new = crypto.generate_key()
    stamp = datetime.now(UTC).strftime("%Y%m%d-%H%M%S-%f")
    # Kept before anything changes: a volume that refuses this write refuses the rotation.
    kept = master_key.keep_generated(settings, stamp, master_key.ROTATED_PREFIX)
    try:
        master_key.stage(settings, new)
        asyncio.run(_rotate_database(settings, current.key, new, progress))
    except BaseException:
        if not progress.commit_sent:
            # Nothing changed: master.key is still the key, so neither copy is needed.
            master_key.discard_staged(settings)
            kept.unlink(missing_ok=True)
        elif progress.committed:
            # The data is sealed under the new key: it goes in place whatever came after.
            # A failure here leaves master.key.new for the api's next start to adopt.
            master_key.commit_staged(settings)
        else:
            # Committed or not, nobody knows: the next start keeps the key that opens the
            # data (backup/startup.settle_staged_key).
            print(UNKNOWN_GENERATED.format(kept=kept.name), file=sys.stderr)
        raise
    master_key.commit_staged(settings)
    return (
        "Every secret is now sealed under a new key, in /data/master.key. Start finpanel again "
        "(docker compose up -d), then save the new key where you keep the old one: "
        "docker compose exec api cat /data/master.key prints it. Backups made before now open "
        f"only with the old key, kept as /data/{kept.name}."
    )


def main(argv: Sequence[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        prog="python -m finpanel.rotate_key",
        description=(
            "Seal every stored secret under a new master key. Stop the api and worker first. "
            "A generated key is replaced by a new one; a key you set "
            "(FINPANEL_MASTER_KEY or _FILE) is replaced by the one read from stdin."
        ),
    )
    parser.parse_args(argv)
    try:
        print(rotate(get_settings()))
    except (RotationRefusedError, ValueError) as exc:
        print(f"Nothing was changed: {exc}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
