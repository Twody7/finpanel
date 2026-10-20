"""What a restore cut short can leave behind, put right when the api starts, before it serves.

At a start no restore is running: one api process runs them, and this is that process starting.
The lifespan (main.py) runs, in this order:
1. `recover_live`: a live database missing after a swap cut between its two renames is put back
   from the one `<live>_old_<stamp>` it was renamed to, and a live database a failed undo left
   closed to connections is opened again. The entrypoint runs this too, before the migrations,
   which would otherwise fail on the missing or closed database (`python -m` this module);
2. `settle_staged_key`: `master.key.new`, a key a restore staged, becomes `master.key` when it
   opens the live data and `master.key` doesn't (killed after the swap, before the commit),
   and goes otherwise;
then, once the master key is resolved:
3. `settle_flag`: the worker's restore-in-progress flag comes down, but only when that key
   opens the live data. After a `restart_required` restore, a start before the person set the
   key would otherwise let the worker run scheduled backups on a key that opens nothing;
4. `restore.drop_leftovers` drops what is left on the server, with that key.
None of it stops the api from starting: a step that fails is logged.
"""

from __future__ import annotations

import asyncio
import logging

from sqlalchemy.ext.asyncio import create_async_engine
from sqlalchemy.pool import NullPool

from finpanel.core import master_key, restore_gate
from finpanel.core.config import Settings, get_settings
from finpanel.core.db import make_session_factory
from finpanel.modules.backup import scratch
from finpanel.modules.settings import service as settings_service

log = logging.getLogger("finpanel.backup")


async def recover(settings: Settings) -> None:
    """Steps 1 and 2 of the module docstring: before the master key is resolved."""
    url = settings.database_url.get_secret_value()
    await recover_live(url)
    await settle_staged_key(settings)


async def recover_live(database_url: str) -> None:
    admin = scratch.admin_engine(database_url)
    try:
        live = scratch.live_name(database_url)
        if not await scratch.exists(admin, live):
            olds = [n for n in await scratch.leftovers(admin, live) if scratch.is_old(n)]
            if len(olds) != 1:
                log.critical(
                    "the live database is missing and no single database a restore replaced "
                    "can stand in for it: rename the right one back by hand",
                    extra={"live": live, "candidates": olds},
                )
                return
            await scratch.put_back(admin, olds[0], live)
            log.warning(
                "put back the live database a cut restore left under its old name",
                extra={"live": live, "was": olds[0]},
            )
            return
        if await scratch.reopen(admin, live):
            log.warning(
                "the live database refused connections after a failed restore: opened it again",
                extra={"live": live},
            )
    except Exception:  # noqa: BLE001 - the migrations or the first query report what's wrong
        log.warning("could not check the live database after a restore", exc_info=True)
    finally:
        await admin.dispose()


async def _opens(database_url: str, key: bytes) -> bool:
    engine = create_async_engine(database_url, poolclass=NullPool)
    try:
        async with make_session_factory(engine)() as s:
            return await settings_service.data_key_unwraps(s, key)
    finally:
        await engine.dispose()


def _read_key(settings: Settings, staged: bool) -> bytes | None:
    path = (
        master_key.staged_key_path(settings) if staged else master_key.generated_key_path(settings)
    )
    try:
        return master_key.parse(path.read_text())
    except (OSError, ValueError):
        return None


def _discard(settings: Settings) -> None:
    try:
        master_key.discard_staged(settings)
    except OSError:
        log.warning("could not remove the staged key file master.key.new", exc_info=True)


async def settle_staged_key(settings: Settings) -> None:
    if not master_key.staged_key_path(settings).exists():
        return
    generated = not (
        (settings.master_key is not None and settings.master_key.get_secret_value())
        or settings.master_key_file is not None
    )
    staged = _read_key(settings, staged=True)
    if not generated or staged is None:
        # FINPANEL_MASTER_KEY(_FILE) is the operator's: a staged key is never finpanel's to use.
        _discard(settings)
        return
    current = _read_key(settings, staged=False)
    url = settings.database_url.get_secret_value()
    try:
        staged_opens = await _opens(url, staged)
        current_opens = current is not None and await _opens(url, current)
    except Exception:  # noqa: BLE001 - unreadable: keep both files until a start that can tell
        log.warning(
            "could not tell which key opens the live database: keeping master.key.new",
            exc_info=True,
        )
        return
    if staged_opens and not current_opens:
        try:
            master_key.commit_staged(settings)
        except OSError:
            log.error(
                "the live data opens only with master.key.new, which could not replace "
                "master.key: move it in place by hand",
                exc_info=True,
            )
            return
        log.warning("a restore was cut short after its swap: its key is now master.key")
        return
    _discard(settings)


async def settle_flag(settings: Settings, key: bytes) -> None:
    """Step 3: with the master key this start resolved."""
    if not restore_gate.is_raised(settings.data_dir):
        return
    try:
        opens = await _opens(settings.database_url.get_secret_value(), key)
    except Exception:  # noqa: BLE001 - unreadable: nothing tells this key is the right one
        log.warning(
            "could not read the live database to check its key: the worker stays parked until "
            "the next api start",
            exc_info=True,
        )
        return
    if not opens:
        log.warning(
            "the master key doesn't open the live database: the worker stays parked until a "
            "start with the key that does (FINPANEL_MASTER_KEY or FINPANEL_MASTER_KEY_FILE)"
        )
        return
    lower_stale_flag(settings)


def lower_stale_flag(settings: Settings) -> None:
    try:
        restore_gate.lower_flag(settings.data_dir)
    except OSError:
        log.warning(
            "could not lower the restore-in-progress flag: the worker stays parked",
            exc_info=True,
        )


def main() -> None:
    """The entrypoint's step before the migrations: only the live database, no key."""
    from finpanel.core.logging import configure_logging

    settings = get_settings()
    configure_logging(settings.log_level)
    asyncio.run(recover_live(settings.database_url.get_secret_value()))


if __name__ == "__main__":
    main()
