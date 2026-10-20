"""Restoring from the browser: Admin → Backups (session, CSRF, password, typed confirmation)
and a fresh install's first screen (setup token, only while no login exists).

The restore runs in a task of its own, which the request awaits through `asyncio.shield`: a
browser that goes away, or a proxy that cuts the request, cancels the wait, never the restore.
That one then finishes (or refuses) on its own, audits its refusal, removes its temp dir and,
when it put the backup in place, restarts the api all the same."""

from __future__ import annotations

import asyncio
import functools
import logging
import secrets
import uuid
from collections.abc import Callable
from typing import Literal

from fastapi import (
    APIRouter,
    BackgroundTasks,
    Depends,
    FastAPI,
    File,
    Form,
    Request,
    UploadFile,
    status,
)
from sqlalchemy.ext.asyncio import AsyncSession

from finpanel.core.audit import record as audit
from finpanel.core.db import get_session
from finpanel.core.deps import current_user, require_csrf
from finpanel.core.errors import BadRequest, Conflict, Forbidden, ServerError
from finpanel.core.security import client_ip
from finpanel.modules.auth import service as auth_service
from finpanel.modules.auth.passwords import PASSWORD_MAX_LENGTH
from finpanel.modules.backup import restore, uploads
from finpanel.modules.backup.deps import restarter, safety, worker_gate
from finpanel.modules.backup.schemas import RestoreOut
from finpanel.modules.household import service as household_service
from finpanel.modules.settings.service import DataKeyProvider

router = APIRouter(tags=["backup"])
log = logging.getLogger("finpanel.backup")

CONFIRM = "replace everything"
CONFIRM_MISSING = 'Type "replace everything" to confirm that the backup replaces all your data.'
# S105: copy for the page, not a password.
WRONG_PASSWORD = "That isn't your current password, so nothing was restored. Type it again."  # noqa: S105
SETUP_DONE = "This finpanel is already set up. Sign in and restore from Admin → Backups."
# Anything but a refusal: a key file that can't be written, a migration or a rename that
# failed. The restore puts the live database back on its way out; the log has the cause.
FAILED = (
    "The restore stopped on an unexpected error. The api's log has the reason (docker compose "
    "logs api): fix it, then restore again."
)

# Restores whose requests may have gone: a reference keeps each task alive until it ends.
_RUNNING: set[asyncio.Task[restore.Outcome]] = set()


def running() -> list[asyncio.Task[restore.Outcome]]:
    """The restores still running."""
    return list(_RUNNING)


async def _refused(app: FastAPI, reason: str, actor: uuid.UUID | None, ip: str | None) -> None:
    try:
        async with app.state.session_factory() as s:
            await audit(
                s,
                "backup.restore_refused",
                actor_user_id=actor,
                target_type="backup",
                target_id=None,
                metadata={"reason": reason},
                ip=ip,
            )
            await s.commit()
    except Exception:  # noqa: BLE001 - the refusal is what the person needs to see
        log.warning("could not audit a refused restore", exc_info=True)


async def _restore(
    app: FastAPI,
    files: restore.RestoreFiles,
    key: str,
    *,
    gate: restore.Gate,
    safety_step: restore.Safety | None,
    via: Literal["admin", "setup"],
    actor: uuid.UUID | None,
    ip: str | None,
) -> restore.Outcome:
    """The restore and what follows it, request or not."""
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
        )
    except restore.RestoreRefused as exc:
        await _refused(app, exc.reason, actor, ip)
        raise
    except Exception:
        # Its text may name paths or SQL: the log only, never the page.
        log.exception("the restore stopped on an unexpected error", extra={"via": via})
        raise ServerError(FAILED, extra={"reason": "failed"}) from None
    finally:
        uploads.discard(files)
    if outcome.state == "restart_required":
        # The old database's data key may be cached: the restored one has its own.
        app.state.data_keys = DataKeyProvider(app.state.master_key.key)
    return outcome


def _restart_once_done(restart: Callable[[], None], task: asyncio.Task[restore.Outcome]) -> None:
    """For a restore whose request went away: the restart its response would have led to."""
    if task.cancelled() or task.exception() is not None:
        return
    if task.result().state == "restarting":
        log.info("a restore finished after its request went away: restarting")
        restart()


async def _run(
    request: Request,
    background: BackgroundTasks,
    backup: UploadFile,
    sidecar: UploadFile,
    key: str,
    *,
    gate: restore.Gate,
    safety_step: restore.Safety | None,
    restart: Callable[[], None],
    via: Literal["admin", "setup"],
    actor: uuid.UUID | None,
) -> RestoreOut:
    app = request.app
    ip = client_ip(request)
    try:
        files = await uploads.receive(backup, sidecar)
    except restore.RestoreRefused as exc:
        await _refused(app, exc.reason, actor, ip)
        raise exc.as_app_error() from None
    # No await between the copy and the task: from here the task owns the files.
    task = asyncio.ensure_future(
        _restore(app, files, key, gate=gate, safety_step=safety_step, via=via, actor=actor, ip=ip)
    )
    _RUNNING.add(task)
    task.add_done_callback(_RUNNING.discard)
    try:
        outcome = await asyncio.shield(task)
    except asyncio.CancelledError:
        task.add_done_callback(functools.partial(_restart_once_done, restart))
        raise
    except restore.RestoreRefused as exc:
        raise exc.as_app_error() from None
    if outcome.state == "restarting":
        background.add_task(restart)
    return RestoreOut(state=outcome.state, key_source=outcome.key_source, boot_id=app.state.boot_id)


@router.post(
    "/backup/restore",
    response_model=RestoreOut,
    status_code=status.HTTP_202_ACCEPTED,
    dependencies=[Depends(current_user), Depends(require_csrf)],
)
async def admin_restore(
    request: Request,
    background: BackgroundTasks,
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
        background,
        backup,
        sidecar,
        key,
        gate=gate,
        safety_step=safety_step,
        restart=restart,
        via="admin",
        actor=actor,
    )


@router.post("/setup/restore", response_model=RestoreOut, status_code=status.HTTP_202_ACCEPTED)
async def setup_restore(
    request: Request,
    background: BackgroundTasks,
    backup: UploadFile = File(...),
    sidecar: UploadFile = File(...),
    key: str = Form(..., max_length=500),
    setup_token: str = Form("", max_length=200),
    db: AsyncSession = Depends(get_session),
    gate: restore.Gate = Depends(worker_gate),
    safety_step: restore.Safety = Depends(safety),
    restart: Callable[[], None] = Depends(restarter),
) -> RestoreOut:
    """Public, like /setup/bootstrap, and gated the same way: the setup token, only while no
    login exists, and 5 tries an hour per address (main.py)."""
    expected: str = request.app.state.bootstrap_token
    if not secrets.compare_digest(setup_token.strip().encode(), expected.encode()):
        raise Forbidden("Setup token required")
    if await household_service.has_users(db):
        raise Conflict(SETUP_DONE, extra={"reason": "setup_done"})
    # reset-account keeps every record: copy them before they are replaced.
    keep_safe = await household_service.get_household(db) is not None
    await db.close()
    return await _run(
        request,
        background,
        backup,
        sidecar,
        key,
        gate=gate,
        safety_step=safety_step if keep_safe else None,
        restart=restart,
        via="setup",
        actor=None,
    )
