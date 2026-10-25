from __future__ import annotations

from fastapi import APIRouter, Depends, Response, status
from sqlalchemy.ext.asyncio import AsyncSession
from starlette.concurrency import run_in_threadpool

from finpanel.core.db import get_session
from finpanel.core.deps import current_user, require_csrf, settings_service
from finpanel.core.errors import BadRequest, NotFound
from finpanel.core.registry import settings_registry
from finpanel.modules.auth.models import User
from finpanel.modules.household import service as household_service
from finpanel.modules.settings.descriptors import CHILDREN_PAGE
from finpanel.modules.settings.keypair import (
    certificate_pem_from_private,
    fingerprint,
    generate_rsa_private_key_pem,
)
from finpanel.modules.settings.schemas import (
    KeypairOut,
    ProbeGroupsOut,
    ProbeOut,
    SettingValueIn,
    SettingViewOut,
)
from finpanel.modules.settings.service import SettingsService, SettingView

ENABLE_BANKING_PRIVATE_KEY = "enable_banking.private_key"
ENABLED_PAGES = "navigation.enabled_pages"

router = APIRouter(prefix="/settings", tags=["settings"])


def _out(v: SettingView) -> SettingViewOut:
    return SettingViewOut(**v.__dict__)


def _public(key: str) -> None:
    """Internal keys (a module's own state) are not the settings API's to read or write."""
    if not settings_registry.has(key) or settings_registry.get(key).internal:
        raise NotFound("Unknown setting")


async def _keep_children_switch(
    svc: SettingsService, db: AsyncSession, user: User, key: str, value: object
) -> None:
    """Dropping the children page here (`value`, or the default for a reset) switches
    children's savings off: refused as the switch refuses it, while a child owns something
    (Ruling 55). Adding or dropping it is audited as the switch audits it. A value that isn't
    a list is left to the validator."""
    if key != ENABLED_PAGES or not isinstance(value, list):
        return
    will = CHILDREN_PAGE in value
    if not will:
        # Before reading the switch, as `household.service.set_children_enabled` does.
        await household_service.lock_children(db, user.household_id)
    current = await svc.get(key)
    was = isinstance(current, list) and CHILDREN_PAGE in current
    if was == will:
        return
    if not will:
        await household_service.refuse_children_off(db, user.household_id)
    await household_service.record_children_switch(db, user.id, user.household_id, will)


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
    _public(key)
    await _keep_children_switch(svc, db, user, key, body.value)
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
    _public(key)
    await _keep_children_switch(svc, db, user, key, settings_registry.get(key).default)
    try:
        await svc.unset(key, user.id)
    except KeyError:
        raise NotFound("Unknown setting") from None
    await db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.get("/probes", response_model=ProbeGroupsOut)
async def probes(_: User = Depends(current_user)) -> ProbeGroupsOut:
    return ProbeGroupsOut(groups=settings_registry.probe_groups())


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
    return ProbeOut(
        status=res.status,
        detail=res.detail,
        reason=res.reason,
        retry_after=res.retry_after,
        code=res.code,
    )


@router.post(
    "/enable-banking/keypair", response_model=KeypairOut, dependencies=[Depends(require_csrf)]
)
async def generate_enable_banking_keypair(
    user: User = Depends(current_user),
    svc: SettingsService = Depends(settings_service),
    db: AsyncSession = Depends(get_session),
) -> KeypairOut:
    """Generate a fresh RSA key pair for Enable Banking, store the private key (which
    `SettingsService.set` envelope-encrypts, since the descriptor marks it secret), and
    return only the derived self-signed certificate and its fingerprint. The private key
    never leaves this function.
    """
    # RSA-4096 generation takes seconds of CPU: keep it off the event loop.
    private_key_pem = await run_in_threadpool(generate_rsa_private_key_pem)
    await svc.set(ENABLE_BANKING_PRIVATE_KEY, private_key_pem, user.id)
    await db.commit()
    certificate_pem = certificate_pem_from_private(private_key_pem)
    return KeypairOut(certificate_pem=certificate_pem, fingerprint=fingerprint(certificate_pem))


@router.get("/enable-banking/certificate", response_model=KeypairOut)
async def get_enable_banking_certificate(
    _: User = Depends(current_user),
    svc: SettingsService = Depends(settings_service),
) -> KeypairOut:
    private_key_pem = await svc.get(ENABLE_BANKING_PRIVATE_KEY)
    if not private_key_pem:
        raise NotFound("No Enable Banking key pair stored")
    try:
        certificate_pem = certificate_pem_from_private(private_key_pem)
    except ValueError as exc:
        # A key stored before validation existed, or corrupted at rest: a problem detail,
        # not a 500 with a stack trace in the logs.
        raise BadRequest(f"The stored Enable Banking private key is unusable: {exc}") from exc
    return KeypairOut(certificate_pem=certificate_pem, fingerprint=fingerprint(certificate_pem))
