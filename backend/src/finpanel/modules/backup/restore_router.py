"""Restoring from the browser: Admin → Backups (session, CSRF, password, typed confirmation)
and a fresh install's first screen (the setup token in `X-Setup-Token`, only while no login
exists).

`guard.py` checks who may send a restore before its body is read, and takes the one restore
slot (`slot.py`). Each route checks again, copies the files, and hands the slot to the restore's
own task, which the request awaits through `asyncio.shield`: a browser that goes away, or a
proxy that cuts the request, cancels the wait, never the restore. The task finishes (or
refuses) on its own: it audits the outcome and removes its temp dir. When the api must restart,
it schedules that restart itself, whether anyone is still waiting or not, and keeps the slot
until the process goes; otherwise it gives the slot back."""

from __future__ import annotations

import asyncio
import logging
import uuid
from collections.abc import Callable
from typing import Literal

from fastapi import (
    APIRouter,
    Depends,
    FastAPI,
    File,
    Form,
    Header,
    Request,
    UploadFile,
    status,
)
from sqlalchemy.ext.asyncio import AsyncSession

from finpanel.core import bootstrap_token
from finpanel.core.audit import record as audit
from finpanel.core.db import get_session
from finpanel.core.deps import current_user, require_csrf
from finpanel.core.errors import BadRequest, Conflict, Forbidden, ServerError
from finpanel.core.security import client_ip
from finpanel.modules.auth import service as auth_service
from finpanel.modules.auth.passwords import PASSWORD_MAX_LENGTH
from finpanel.modules.backup import restore, uploads
from finpanel.modules.backup.deps import restarter, safety, setup_safety, worker_gate
from finpanel.modules.backup.guard import SETUP_DONE, SETUP_TOKEN_HEADER
from finpanel.modules.backup.schemas import RestoreOut
from finpanel.modules.backup.slot import SLOT, Ticket
from finpanel.modules.household import service as household_service
from finpanel.modules.settings.service import DataKeyProvider

router = APIRouter(tags=["backup"])
log = logging.getLogger("finpanel.backup")

CONFIRM = "replace everything"
CONFIRM_MISSING = 'Type "replace everything" to confirm that the backup replaces all your data.'
# S105: copy for the page, not a password.
WRONG_PASSWORD = "That isn't your current password, so nothing was restored. Type it again."  # noqa: S105
# Anything but a refusal: a key file that can't be written, a migration or a rename that
# failed. The restore puts the live database back on its way out; the log has the cause.
FAILED = (
    "The restore stopped on an unexpected error. The api's log has the reason (docker compose "
    "logs api): fix it, then restore again."
)
# The upload couldn't be copied into the api's temp space: nothing was restored.
NO_ROOM = (
    "finpanel couldn't hold the uploaded backup (its temp space is full). Try again, or restore "
    "with docker compose run --rm restore instead (docs/guides/backups.md)."
)
# The swap could neither finish nor be undone: the restart completes it (restore.RestoreStuck).
FINISHING = (
    "The restore couldn't finish in one go, so finpanel is restarting to complete it. Wait for "
    "it to come back, then sign in."
)
# Long enough for the response to go out first. A response still going when the signal comes
# is finished anyway: uvicorn's shutdown waits for the requests in hand.
RESTART_DELAY_S = 1.0

# Restores whose requests may have gone: a reference keeps each task alive until it ends.
_RUNNING: set[asyncio.Task[restore.Outcome]] = set()


def running() -> list[asyncio.Task[restore.Outcome]]:
    """The restores still running."""
    return list(_RUNNING)


async def _audit(
    app: FastAPI, action: str, reason: str, actor: uuid.UUID | None, ip: str | None
) -> None:
    try:
        async with app.state.session_factory() as s:
            await audit(
                s,
                action,
                actor_user_id=actor,
                target_type="backup",
                target_id=None,
                metadata={"reason": reason},
                ip=ip,
            )
            await s.commit()
    except Exception:  # noqa: BLE001 - the outcome is what the person needs to see
        log.warning("could not audit a restore's outcome", exc_info=True)


def _restart_soon(restart: Callable[[], None]) -> None:
    asyncio.get_running_loop().call_later(RESTART_DELAY_S, restart)


async def _restore(
    app: FastAPI,
    files: restore.RestoreFiles,
    key: str,
    ticket: Ticket,
    *,
    gate: restore.Gate,
    safety_step: restore.Safety | None,
    restart: Callable[[], None],
    before_swap: restore.Check | None,
    via: Literal["admin", "setup"],
    actor: uuid.UUID | None,
    actor_name: str | None,
    ip: str | None,
) -> restore.Outcome:
    """The restore and what follows it, request or not. The slot comes back on every outcome
    but those that restart the api: that process is going, its key in memory the old one, and
    no other restore (nor a bootstrap) may start in it before it does."""
    restarts = False
    try:
        try:
            outcome = await restore.restore(
                files,
                key,
                settings=app.state.settings,
                current=app.state.master_key,
                engine=app.state.engine,
                gate=gate,
                safety=safety_step,
                via=via,
                before_swap=before_swap,
                by=restore.Actor(actor, actor_name, ip),
            )
            restarts = outcome.state == "restarting"
        except restore.RestoreRefused as exc:
            await _audit(app, "backup.restore_refused", exc.reason, actor, ip)
            raise
        except restore.RestoreStuck:
            # Logged critical by the engine. The next start puts master.key.new in place.
            restarts = True
            await _audit(app, "backup.restore_failed", "restart_needed", actor, ip)
            _restart_soon(restart)
            raise ServerError(FINISHING, extra={"reason": "restart_needed"}) from None
        except Exception:
            # Its text may name paths or SQL: the log only, never the page.
            log.exception("the restore stopped on an unexpected error", extra={"via": via})
            await _audit(app, "backup.restore_failed", "failed", actor, ip)
            raise ServerError(FAILED, extra={"reason": "failed"}) from None
    finally:
        uploads.discard(files)
        if not restarts:
            SLOT.release(ticket)
    if outcome.state == "restarting":
        _restart_soon(restart)
    else:
        # The old database's data key may be cached: the restored one has its own.
        app.state.data_keys = DataKeyProvider(app.state.master_key.key)
    return outcome


async def _run(
    request: Request,
    backup: UploadFile,
    sidecar: UploadFile,
    key: str,
    *,
    gate: restore.Gate,
    safety_step: restore.Safety | None,
    restart: Callable[[], None],
    before_swap: restore.Check | None,
    via: Literal["admin", "setup"],
    actor: uuid.UUID | None,
    actor_name: str | None = None,
) -> RestoreOut:
    app = request.app
    ip = client_ip(request)
    # Taken by guard.py before the body was read; given back by it unless handed over below.
    ticket: Ticket = request.state.restore_slot
    try:
        files = await uploads.receive(backup, sidecar)
    except restore.RestoreRefused as exc:
        await _audit(app, "backup.restore_refused", exc.reason, actor, ip)
        raise exc.as_app_error() from None
    except OSError:
        log.warning("could not copy a restore's upload into the temp space", exc_info=True)
        await _audit(app, "backup.restore_failed", "upload_failed", actor, ip)
        raise ServerError(NO_ROOM, extra={"reason": "upload_failed"}) from None
    # No await between the copy and the task: from here the task owns the files and the slot.
    task = asyncio.ensure_future(
        _restore(
            app,
            files,
            key,
            ticket,
            gate=gate,
            safety_step=safety_step,
            restart=restart,
            before_swap=before_swap,
            via=via,
            actor=actor,
            actor_name=actor_name,
            ip=ip,
        )
    )
    ticket.handed_over = True
    _RUNNING.add(task)
    task.add_done_callback(_RUNNING.discard)
    try:
        outcome = await asyncio.shield(task)
    except restore.RestoreRefused as exc:
        raise exc.as_app_error() from None
    return RestoreOut(state=outcome.state, key_source=outcome.key_source, boot_id=app.state.boot_id)


@router.post(
    "/backup/restore",
    response_model=RestoreOut,
    status_code=status.HTTP_202_ACCEPTED,
    dependencies=[Depends(current_user), Depends(require_csrf)],
)
async def admin_restore(
    request: Request,
    backup: UploadFile = File(...),
    sidecar: UploadFile = File(...),
    key: str = Form(..., max_length=500),
    password: str = Form(..., max_length=PASSWORD_MAX_LENGTH),
    confirm: str = Form("", max_length=64),
    db: AsyncSession = Depends(get_session),
    gate: restore.Gate = Depends(worker_gate),
    safety_step: restore.Safety = Depends(safety),
    restart: Callable[[], None] = Depends(restarter),
) -> RestoreOut:
    """Session and CSRF, checked before the body too (guard.py), then the password again and
    the typed confirmation. 5 tries an hour per person."""
    actor = uuid.UUID(request.state.user_id)
    if confirm.strip().lower() != CONFIRM:
        raise BadRequest(CONFIRM_MISSING, extra={"reason": "confirm"})
    if not await auth_service.verify_password_of(db, actor, password):
        await audit(
            db,
            "backup.restore_refused",
            actor_user_id=actor,
            target_type="backup",
            target_id=None,
            metadata={"reason": "password"},
            ip=client_ip(request),
        )
        await db.commit()
        raise BadRequest(WRONG_PASSWORD, extra={"reason": "password"})
    actor_name = await auth_service.username_of(db, actor)
    await audit(
        db,
        "backup.restore_started",
        actor_user_id=actor,
        target_type="backup",
        target_id=None,
        metadata={"via": "admin"},
        ip=client_ip(request),
    )
    await db.commit()
    # Nothing of this request may hold a connection to the database being replaced.
    await db.close()
    return await _run(
        request,
        backup,
        sidecar,
        key,
        gate=gate,
        safety_step=safety_step,
        restart=restart,
        before_swap=None,
        via="admin",
        actor=actor,
        actor_name=actor_name,
    )


@router.post("/setup/restore", response_model=RestoreOut, status_code=status.HTTP_202_ACCEPTED)
async def setup_restore(
    request: Request,
    backup: UploadFile = File(...),
    sidecar: UploadFile = File(...),
    key: str = Form(..., max_length=500),
    setup_token: str = Header("", alias=SETUP_TOKEN_HEADER, max_length=200),
    db: AsyncSession = Depends(get_session),
    gate: restore.Gate = Depends(worker_gate),
    safety_step: restore.Safety = Depends(setup_safety),
    restart: Callable[[], None] = Depends(restarter),
) -> RestoreOut:
    """Public, like /setup/bootstrap, and gated the same way: the setup token, only while no
    login exists, and 5 tries an hour per address (main.py). The token travels in a header, so
    guard.py checks it before the body is read; it is checked again here, and the "no login
    yet" once more right before the swap."""
    state = request.app.state
    if not bootstrap_token.accepts(state.settings, state.bootstrap_token, setup_token):
        raise Forbidden("Setup token required")
    if await household_service.has_users(db):
        raise Conflict(SETUP_DONE, extra={"reason": "setup_done"})
    # reset-account keeps every record: copy them before they are replaced.
    keep_safe = await household_service.get_household(db) is not None
    await db.close()
    factory = request.app.state.session_factory

    async def no_login_yet() -> None:
        # A /setup/bootstrap that finished while this restore ran would be swapped away.
        async with factory() as s:
            if await household_service.has_users(s):
                raise restore.RestoreRefused("setup_done", SETUP_DONE, 409)

    return await _run(
        request,
        backup,
        sidecar,
        key,
        gate=gate,
        safety_step=safety_step if keep_safe else None,
        restart=restart,
        before_swap=no_login_yet,
        via="setup",
        actor=None,
    )
