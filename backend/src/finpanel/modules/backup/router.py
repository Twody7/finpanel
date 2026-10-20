from __future__ import annotations

import logging
from datetime import UTC, datetime

from fastapi import APIRouter, Depends
from sqlalchemy.ext.asyncio import AsyncSession

from finpanel.core import restore_gate
from finpanel.core.config import Settings
from finpanel.core.db import get_session
from finpanel.core.deps import app_settings, current_user, settings_service
from finpanel.modules.backup import service
from finpanel.modules.backup.schemas import BackupStatusOut
from finpanel.modules.backup.slot import SLOT
from finpanel.modules.settings.service import SettingsService

router = APIRouter(prefix="/backup", tags=["backup"])
log = logging.getLogger("finpanel.backup")


def _flag_raised(settings: Settings) -> bool:
    """The bell polls the status on every page: a flag that can't be read never fails it."""
    try:
        return restore_gate.is_raised(settings.data_dir)
    except OSError:
        log.warning(
            "could not read the restore-in-progress flag: shown as not paused", exc_info=True
        )
        return False


# current_user as a route dependency: modules/backup imports no other module's models.
@router.get("/status", response_model=BackupStatusOut, dependencies=[Depends(current_user)])
async def get_status(
    db: AsyncSession = Depends(get_session),
    svc: SettingsService = Depends(settings_service),
    settings: Settings = Depends(app_settings),
) -> BackupStatusOut:
    """Read-only. The schedule is written through PUT /settings/{key}; a backup is started
    through POST /jobs/backup.run/run."""
    # The restore-in-progress flag outlives a restore only after restart_required (see
    # startup.settle_flag); while a restore runs here it is that restore's, for minutes.
    paused = _flag_raised(settings) and not SLOT.busy()
    return await service.status(db, svc, datetime.now(UTC), paused=paused)
