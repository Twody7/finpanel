from __future__ import annotations

import uuid
from datetime import UTC, datetime, timedelta

from fastapi import APIRouter, Depends, Request, Response, status
from sqlalchemy.ext.asyncio import AsyncSession

from finpanel.core import bootstrap_token
from finpanel.core.audit import record as audit
from finpanel.core.config import Settings
from finpanel.core.db import get_session
from finpanel.core.deps import (
    app_settings,
    current_user,
    data_keys,
    require_csrf,
    set_session_cookie,
    settings_service,
)
from finpanel.core.errors import Conflict, Forbidden
from finpanel.core.master_key import MasterKey
from finpanel.core.registry import child_dependents
from finpanel.core.security import client_ip
from finpanel.modules.auth import service as auth_service
from finpanel.modules.auth.models import User
from finpanel.modules.auth.schemas import LoginResponse
from finpanel.modules.backup import slot as restore_slot
from finpanel.modules.household import service
from finpanel.modules.household.models import Household, HouseholdChild
from finpanel.modules.household.schemas import (
    BootstrapRequest,
    ChildIn,
    ChildOut,
    ChildRemovedOut,
    ChildrenOut,
    ChildrenSwitchIn,
    EncryptionKeyOut,
    HouseholdOut,
    HouseholdPatch,
    MovedOut,
    SetupProgressIn,
    SetupStatus,
)
from finpanel.modules.settings.service import DataKeyProvider, SettingsService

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
    if not bootstrap_token.accepts(
        request.app.state.settings, request.app.state.bootstrap_token, body.bootstrap_token
    ):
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
# than this long after the household's first login was created. Past that, the owner reads it
# on the server. The window runs from that one moment, never from whoever asks: a person added
# later doesn't open it again.
REVEAL_WINDOW = timedelta(hours=24)


def _reveal_expired(h: Household, opened: datetime | None) -> bool:
    return h.setup_completed or opened is None or opened < datetime.now(UTC) - REVEAL_WINDOW


async def _encryption_key_out(db: AsyncSession, mk: MasterKey, h: Household) -> EncryptionKeyOut:
    acknowledged = h.master_key_acknowledged_at is not None
    opened = await auth_service.first_login_created_at(db, h.id)
    expired = mk.source == "generated" and not acknowledged and _reveal_expired(h, opened)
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
    out = await _encryption_key_out(db, mk, h)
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
    return await _encryption_key_out(db, mk, h)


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


# Children's savings


def _child_out(child: HouseholdChild, counts: dict[str, int]) -> ChildOut:
    return ChildOut(
        id=child.id,
        name=child.name,
        holdings=counts.get("holdings", 0),
        accounts=counts.get("accounts", 0),
    )


async def _children_out(
    db: AsyncSession, settings: SettingsService, household_id: uuid.UUID
) -> ChildrenOut:
    return ChildrenOut(
        enabled=await service.children_enabled(settings),
        children=[_child_out(c, n) for c, n in await service.list_children(db, household_id)],
    )


@router.get("/household/children", response_model=ChildrenOut)
async def list_children(
    user: User = Depends(current_user),
    db: AsyncSession = Depends(get_session),
    settings: SettingsService = Depends(settings_service),
) -> ChildrenOut:
    """Whether children's savings is on, and each child with what they own."""
    return await _children_out(db, settings, user.household_id)


@router.put(
    "/household/children/enabled",
    response_model=ChildrenOut,
    dependencies=[Depends(require_csrf)],
)
async def switch_children(
    body: ChildrenSwitchIn,
    user: User = Depends(current_user),
    db: AsyncSession = Depends(get_session),
    settings: SettingsService = Depends(settings_service),
) -> ChildrenOut:
    """Switch children's savings on or off (the children page with it). Off is refused (409)
    while a child owns holdings or accounts; the detail names the child and the counts."""
    await service.set_children_enabled(db, settings, user.id, user.household_id, body.enabled)
    await db.commit()
    return await _children_out(db, settings, user.household_id)


@router.post(
    "/household/children",
    response_model=ChildOut,
    status_code=status.HTTP_201_CREATED,
    dependencies=[Depends(require_csrf)],
)
async def add_child(
    body: ChildIn,
    user: User = Depends(current_user),
    db: AsyncSession = Depends(get_session),
) -> ChildOut:
    child = await service.add_child(db, user.id, user.household_id, body.name)
    await db.commit()
    return _child_out(child, {})


@router.patch(
    "/household/children/{child_id}",
    response_model=ChildOut,
    dependencies=[Depends(require_csrf)],
)
async def rename_child(
    child_id: uuid.UUID,
    body: ChildIn,
    user: User = Depends(current_user),
    db: AsyncSession = Depends(get_session),
) -> ChildOut:
    child = await service.rename_child(db, user.id, user.household_id, child_id, body.name)
    counts = await child_dependents.counts(db, user.household_id, child.id)
    await db.commit()
    return _child_out(child, counts)


@router.delete(
    "/household/children/{child_id}",
    response_model=ChildRemovedOut,
    dependencies=[Depends(require_csrf)],
)
async def remove_child(
    child_id: uuid.UUID,
    user: User = Depends(current_user),
    db: AsyncSession = Depends(get_session),
) -> ChildRemovedOut:
    """Remove a child. What they owned goes back to the household, and the answer says how
    much: their holdings in the household's accounts, and their accounts."""
    moved = await service.remove_child(db, user.id, user.household_id, child_id)
    await db.commit()
    return ChildRemovedOut(
        moved=MovedOut(holdings=moved.get("holdings", 0), accounts=moved.get("accounts", 0))
    )
