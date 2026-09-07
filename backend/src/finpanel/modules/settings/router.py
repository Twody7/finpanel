from __future__ import annotations

from fastapi import APIRouter, Depends, Response, status
from sqlalchemy.ext.asyncio import AsyncSession

from finpanel.core.db import get_session
from finpanel.core.deps import current_user, require_csrf, settings_service
from finpanel.core.errors import BadRequest, NotFound
from finpanel.core.registry import settings_registry
from finpanel.modules.auth.models import User
from finpanel.modules.settings.schemas import ProbeOut, SettingValueIn, SettingViewOut
from finpanel.modules.settings.service import SettingsService, SettingView

router = APIRouter(prefix="/settings", tags=["settings"])


def _out(v: SettingView) -> SettingViewOut:
    return SettingViewOut(**v.__dict__)


@router.get("/schema", response_model=list[SettingViewOut])
async def schema(
    _: User = Depends(current_user), svc: SettingsService = Depends(settings_service)
) -> list[SettingViewOut]:
    return [_out(v) for v in await svc.describe()]


@router.put("/{key}", response_model=SettingViewOut, dependencies=[Depends(require_csrf)])
async def put(
    key: str,
    body: SettingValueIn,
    user: User = Depends(current_user),
    svc: SettingsService = Depends(settings_service),
    db: AsyncSession = Depends(get_session),
) -> SettingViewOut:
    try:
        await svc.set(key, body.value, user.id)
    except KeyError:
        raise NotFound("Unknown setting") from None
    except ValueError as exc:
        raise BadRequest(str(exc)) from None
    await db.commit()
    return _out(next(v for v in await svc.describe() if v.key == key))


@router.delete(
    "/{key}", status_code=status.HTTP_204_NO_CONTENT, dependencies=[Depends(require_csrf)]
)
async def delete(
    key: str,
    user: User = Depends(current_user),
    svc: SettingsService = Depends(settings_service),
    db: AsyncSession = Depends(get_session),
) -> Response:
    try:
        await svc.unset(key, user.id)
    except KeyError:
        raise NotFound("Unknown setting") from None
    await db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.post("/probe/{group}", response_model=ProbeOut, dependencies=[Depends(require_csrf)])
async def probe(
    group: str,
    _: User = Depends(current_user),
    svc: SettingsService = Depends(settings_service),
) -> ProbeOut:
    fn = settings_registry.get_probe(group)
    if fn is None:
        raise NotFound("Unknown integration")
    res = await fn(svc)
    return ProbeOut(status=res.status, detail=res.detail)
