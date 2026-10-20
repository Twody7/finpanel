from __future__ import annotations

import secrets
from datetime import UTC, datetime, timedelta

from fastapi import APIRouter, Depends, Request, Response
from sqlalchemy.ext.asyncio import AsyncSession

from finpanel.core.audit import record as audit
from finpanel.core.config import Settings
from finpanel.core.db import get_session
from finpanel.core.deps import (
    app_settings,
    current_user,
    data_keys,
    require_csrf,
    set_session_cookie,
)
from finpanel.core.errors import Conflict, Forbidden
from finpanel.core.master_key import MasterKey
from finpanel.core.security import client_ip
from finpanel.modules.auth.models import User
from finpanel.modules.auth.schemas import LoginResponse
from finpanel.modules.backup import slot as restore_slot
from finpanel.modules.household import service
from finpanel.modules.household.models import Household
from finpanel.modules.household.schemas import (
    BootstrapRequest,
    EncryptionKeyOut,
    HouseholdOut,
    HouseholdPatch,
    SetupProgressIn,
    SetupStatus,
)
from finpanel.modules.settings.service import DataKeyProvider

RESTORE_RUNNING = (
    "A backup is being restored on this finpanel. Wait for it to finish, then reload this page."
)

router = APIRouter(tags=["household"])


def _out(h: Household) -> HouseholdOut:
    return HouseholdOut(
        id=h.id,
        name=h.name,
        base_currency=h.base_currency,
        locale=h.locale,
        number_format=h.number_format,
        setup_completed=h.setup_completed,
        setup_progress=h.setup_progress,
    )


@router.get("/setup/status", response_model=SetupStatus)
async def setup_status(db: AsyncSession = Depends(get_session)) -> SetupStatus:
    h = await service.get_household(db)
    return SetupStatus(
        needs_bootstrap=not await service.has_users(db),
        setup_completed=bool(h and h.setup_completed),
        bootstrap_token_required=True,
    )


@router.post("/setup/bootstrap", response_model=LoginResponse)
async def bootstrap(
    body: BootstrapRequest,
    request: Request,
    response: Response,
    db: AsyncSession = Depends(get_session),
    settings: Settings = Depends(app_settings),
    keys: DataKeyProvider = Depends(data_keys),
) -> LoginResponse:
    # Always required: generated on first start when the operator set none (see
    # core/bootstrap_token.py), so the first visitor cannot claim the instance.
    expected: str = request.app.state.bootstrap_token
    if not (body.bootstrap_token and secrets.compare_digest(body.bootstrap_token, expected)):
        raise Forbidden("Setup token required")
    if restore_slot.SLOT.busy():
        # A restore from the first screen is running: its swap would replace this login.
        raise Conflict(RESTORE_RUNNING, extra={"reason": "running"})
    created = await service.bootstrap(
        db,
        username=body.username,
        password=body.password,
        ip=client_ip(request),
        user_agent=request.headers.get("User-Agent"),
        settings=settings,
        keys=keys,
    )
    await db.commit()
    set_session_cookie(response, created.token, created.expires_at)
    return LoginResponse(status="ok")


@router.get("/household", response_model=HouseholdOut)
async def get_household_route(
    _: User = Depends(current_user), db: AsyncSession = Depends(get_session)
) -> HouseholdOut:
    h = await service.require_household(db)
    return _out(h)


@router.patch("/household", response_model=HouseholdOut, dependencies=[Depends(require_csrf)])
async def patch_household(
    body: HouseholdPatch,
    user: User = Depends(current_user),
    db: AsyncSession = Depends(get_session),
) -> HouseholdOut:
    h = await service.update_household(db, user.id, **body.model_dump(exclude_none=True))
    await db.commit()
    return _out(h)


def _master_key(request: Request) -> MasterKey:
    mk: MasterKey = request.app.state.master_key
    return mk


# A generated key is shown only during the wizard: not after setup is finished, and not more
# than this long after the account was created. Past that, the owner reads it on the server.
REVEAL_WINDOW = timedelta(hours=24)


def _reveal_expired(h: Household, user: User) -> bool:
    return h.setup_completed or user.created_at < datetime.now(UTC) - REVEAL_WINDOW


def _encryption_key_out(mk: MasterKey, h: Household, user: User) -> EncryptionKeyOut:
    acknowledged = h.master_key_acknowledged_at is not None
    expired = mk.source == "generated" and not acknowledged and _reveal_expired(h, user)
    # Only a key finpanel generated is ever sent to the browser, only until the owner has
    # confirmed saving a copy, and only inside the reveal window. Keys the operator provided
    # are theirs to keep already.
    reveal = mk.source == "generated" and not acknowledged and not expired
    return EncryptionKeyOut(
        source=mk.source,
        acknowledged=acknowledged,
        key=mk.encoded if reveal else None,
        expired=expired,
    )


@router.get("/setup/encryption-key", response_model=EncryptionKeyOut)
async def encryption_key(
    request: Request,
    mk: MasterKey = Depends(_master_key),
    user: User = Depends(current_user),
    db: AsyncSession = Depends(get_session),
) -> EncryptionKeyOut:
    h = await service.require_household(db)
    out = _encryption_key_out(mk, h, user)
    if out.key is not None:
        # The key is the root of every secret: each time it leaves the server is on record.
        await audit(
            db,
            "setup.master_key_revealed",
            actor_user_id=user.id,
            target_type="household",
            target_id=str(h.id),
            metadata={},
            ip=client_ip(request),
        )
        await db.commit()
    return out


@router.post(
    "/setup/encryption-key/ack",
    response_model=EncryptionKeyOut,
    dependencies=[Depends(require_csrf)],
)
async def acknowledge_encryption_key(
    mk: MasterKey = Depends(_master_key),
    user: User = Depends(current_user),
    db: AsyncSession = Depends(get_session),
) -> EncryptionKeyOut:
    h = await service.acknowledge_master_key(db, user.id)
    await db.commit()
    return _encryption_key_out(mk, h, user)


@router.put("/setup/progress", response_model=HouseholdOut, dependencies=[Depends(require_csrf)])
async def set_setup_progress_route(
    body: SetupProgressIn,
    user: User = Depends(current_user),
    db: AsyncSession = Depends(get_session),
) -> HouseholdOut:
    h = await service.set_setup_progress(db, user.id, {k: v for k, v in body.steps.items()})
    await db.commit()
    return _out(h)


@router.post("/setup/complete", response_model=HouseholdOut, dependencies=[Depends(require_csrf)])
async def complete_setup_route(
    user: User = Depends(current_user), db: AsyncSession = Depends(get_session)
) -> HouseholdOut:
    h = await service.complete_setup(db, user.id)
    await db.commit()
    return _out(h)
