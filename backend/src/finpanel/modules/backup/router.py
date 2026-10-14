from __future__ import annotations

from datetime import UTC, datetime

from fastapi import APIRouter, Depends
from sqlalchemy.ext.asyncio import AsyncSession

from finpanel.core.db import get_session
from finpanel.core.deps import current_user, settings_service
from finpanel.modules.backup import service
from finpanel.modules.backup.schemas import BackupStatusOut
from finpanel.modules.settings.service import SettingsService

router = APIRouter(prefix="/backup", tags=["backup"])


# current_user as a route dependency: modules/backup imports no other module's models.
@router.get("/status", response_model=BackupStatusOut, dependencies=[Depends(current_user)])
async def get_status(
    db: AsyncSession = Depends(get_session),
    svc: SettingsService = Depends(settings_service),
) -> BackupStatusOut:
    """Read-only. The schedule is written through PUT /settings/{key}; a backup is started
    through POST /jobs/backup.run/run."""
    return await service.status(db, svc, datetime.now(UTC))
