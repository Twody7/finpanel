from __future__ import annotations

import uuid

from fastapi import APIRouter, Depends, Query, Response, status
from sqlalchemy.ext.asyncio import AsyncSession

from finpanel.core.db import get_session
from finpanel.core.deps import current_user, require_csrf, settings_service
from finpanel.core.errors import NotFound
from finpanel.core.registry import external_sync
from finpanel.modules.auth.models import User
from finpanel.modules.banking import service
from finpanel.modules.banking.jobs import JOB_NAME
from finpanel.modules.banking.models import AccountBalance
from finpanel.modules.banking.schemas import (
    AccountDeletionOut,
    AccountOut,
    AccountPatch,
    AccountSyncRunOut,
    AccountSyncSkippedOut,
    BalanceIn,
    BalanceOut,
    DeletionItemOut,
    ManualAccountIn,
    SyncAllOut,
)
from finpanel.modules.household import service as household_service
from finpanel.modules.jobs import service as jobs_service
from finpanel.modules.jobs.schemas import JobRunOut
from finpanel.modules.settings.service import SettingsService

router = APIRouter(prefix="/accounts", tags=["accounts"])


def _balance_out(row: AccountBalance | None) -> BalanceOut | None:
    if row is None:
        return None
    return BalanceOut(
        amount=row.amount,
        currency=row.currency,
        balance_type=row.balance_type,
        reference_date=row.reference_date,
        source=row.source,
        captured_at=row.captured_at,
    )


def _account_out(row: service.AccountRow) -> AccountOut:
    a = row.account
    return AccountOut(
        id=a.id,
        kind=a.kind,
        connection_id=a.connection_id,
        aspsp_name=row.connection.aspsp_name if row.connection else None,
        connection_status=row.connection.status if row.connection else None,
        display_name=a.display_name,
        provider_name=a.provider_name,
        product=a.product,
        # Only the tail: enough to tell two "Current account" rows apart, and nothing more.
        iban_tail=a.iban[-4:] if a.iban else None,
        currency=a.currency,
        manual_kind=a.manual_kind,
        in_expenses=a.in_expenses,
        owner_child_id=a.owner_child_id,
        sync_interval_hours=a.sync_interval_hours,
        history_days=a.history_days,
        last_synced_at=a.last_synced_at,
        last_sync_status=a.last_sync_status,
        last_sync_error=a.last_sync_error,
        archived_at=a.archived_at,
        transaction_count=row.transaction_count,
        balance=_balance_out(row.balance),
    )


async def account_out(
    db: AsyncSession, household_id: uuid.UUID, account_id: uuid.UUID
) -> AccountOut:
    """Re-read through the list projection so a mutation answers with the same shape a GET does."""
    for row in await service.list_accounts(db, household_id, include_archived=True):
        if row.account.id == account_id:
            return _account_out(row)
    raise NotFound("Account not found")


@router.get("", response_model=list[AccountOut])
async def list_(
    include_archived: bool = False,
    user: User = Depends(current_user),
    db: AsyncSession = Depends(get_session),
) -> list[AccountOut]:
    rows = await service.list_accounts(db, user.household_id, include_archived=include_archived)
    return [_account_out(r) for r in rows]


@router.post(
    "",
    response_model=AccountOut,
    status_code=status.HTTP_201_CREATED,
    dependencies=[Depends(require_csrf)],
)
async def create(
    body: ManualAccountIn,
    user: User = Depends(current_user),
    db: AsyncSession = Depends(get_session),
) -> AccountOut:
    account = await service.create_manual_account(
        db,
        household_id=user.household_id,
        actor_id=user.id,
        display_name=body.display_name,
        manual_kind=body.manual_kind,
        currency=body.currency,
        amount=body.amount,
    )
    await db.commit()
    return await account_out(db, user.household_id, account.id)


@router.patch("/{account_id}", response_model=AccountOut, dependencies=[Depends(require_csrf)])
async def patch(
    account_id: uuid.UUID,
    body: AccountPatch,
    user: User = Depends(current_user),
    db: AsyncSession = Depends(get_session),
    settings: SettingsService = Depends(settings_service),
) -> AccountOut:
    fields = body.model_dump(exclude_none=True)
    fields.pop("owner_child_id", None)
    if fields or "owner_child_id" not in body.model_fields_set:
        await service.update_account(db, user.id, account_id, user.household_id, **fields)
    # Null is a value here (back to the household): only a field left out means no change.
    if "owner_child_id" in body.model_fields_set:
        await service.set_owner(
            db,
            user.id,
            account_id,
            user.household_id,
            body.owner_child_id,
            children_on=await household_service.children_on(
                db, settings, user.household_id, locking=body.owner_child_id is not None
            ),
        )
    await db.commit()
    return await account_out(db, user.household_id, account_id)


@router.put(
    "/{account_id}/balance", response_model=BalanceOut, dependencies=[Depends(require_csrf)]
)
async def set_balance(
    account_id: uuid.UUID,
    body: BalanceIn,
    user: User = Depends(current_user),
    db: AsyncSession = Depends(get_session),
) -> BalanceOut:
    row = await service.set_manual_balance(db, user.id, account_id, user.household_id, body.amount)
    await db.commit()
    out = _balance_out(row)
    assert out is not None
    return out


@router.post(
    "/{account_id}/archive",
    status_code=status.HTTP_204_NO_CONTENT,
    dependencies=[Depends(require_csrf)],
)
async def archive(
    account_id: uuid.UUID,
    user: User = Depends(current_user),
    db: AsyncSession = Depends(get_session),
) -> Response:
    await service.archive_account(db, user.id, account_id, user.household_id)
    await db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.get("/{account_id}/deletion", response_model=AccountDeletionOut)
async def deletion(
    account_id: uuid.UUID,
    user: User = Depends(current_user),
    db: AsyncSession = Depends(get_session),
) -> AccountDeletionOut:
    """What deleting the account would remove, counted, for the confirmation dialog."""
    found = await service.account_deletion(db, account_id, user.household_id)
    return AccountDeletionOut(
        account_id=found.account.id,
        display_name=found.account.display_name,
        items=[DeletionItemOut(key=k, count=n) for k, n in found.items],
    )


@router.delete(
    "/{account_id}", status_code=status.HTTP_204_NO_CONTENT, dependencies=[Depends(require_csrf)]
)
async def delete(
    account_id: uuid.UUID,
    confirm_name: str = Query(max_length=200),
    user: User = Depends(current_user),
    db: AsyncSession = Depends(get_session),
) -> Response:
    """Delete the account and everything tied to it. Cannot be undone.

    `confirm_name` is the account's display name as the person typed it (trimmed, any case);
    anything else is a 422. Archiving is `POST /{account_id}/archive`.
    """
    await service.delete_account(
        db, user.id, account_id, user.household_id, confirm_name=confirm_name
    )
    await db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.post(
    "/{account_id}/restore", response_model=AccountOut, dependencies=[Depends(require_csrf)]
)
async def restore(
    account_id: uuid.UUID,
    user: User = Depends(current_user),
    db: AsyncSession = Depends(get_session),
) -> AccountOut:
    await service.restore_account(db, user.id, account_id, user.household_id)
    await db.commit()
    return await account_out(db, user.household_id, account_id)


@router.post(
    "/sync",
    response_model=SyncAllOut,
    status_code=status.HTTP_202_ACCEPTED,
    dependencies=[Depends(require_csrf)],
)
async def sync_all(
    user: User = Depends(current_user),
    db: AsyncSession = Depends(get_session),
) -> SyncAllOut:
    """Queue a sync for every bank account that can sync now, and every account another
    module syncs (`external_sync`: Kraken's): one targeted run each.

    An account whose sync is already queued or running gets that run back rather than a
    second one, so a second click (another tab, a reload) follows it instead of asking the
    bank twice. Two requests at once queue nothing twice: the second waits for the first's
    commit (a transaction lock per household) and then finds its runs. Accounts left
    waiting are listed with why (`rate_limited`, `reconnect`); manual, archived and
    disconnected accounts are not mentioned.
    """
    await service.lock_sync_all(db, user.household_id)
    targets = await service.sync_all_targets(db, user.household_id)
    active = await jobs_service.active_runs_by(db, JOB_NAME, "account_id")
    runs: list[AccountSyncRunOut] = []
    for account in targets.accounts:
        run = active.get(str(account.id))
        if run is None:
            run = await jobs_service.enqueue(db, JOB_NAME, {"account_id": str(account.id)})
        runs.append(AccountSyncRunOut(account_id=account.id, run=jobs_service.run_out(run)))
    # Accounts another module syncs (Kraken's), each through its own job, the same way.
    others: dict[str, dict[str, JobRunOut]] = {}
    for job_name, account_id in await external_sync.targets(db, user.household_id):
        if job_name not in others:
            waiting = await jobs_service.active_runs_by(db, job_name, "account_id")
            others[job_name] = {k: jobs_service.run_out(r) for k, r in waiting.items()}
        out = others[job_name].get(str(account_id))
        if out is None:
            queued = await jobs_service.enqueue(db, job_name, {"account_id": str(account_id)})
            out = others[job_name][str(account_id)] = jobs_service.run_out(queued)
        runs.append(AccountSyncRunOut(account_id=account_id, run=out))
    await db.commit()
    return SyncAllOut(
        runs=runs,
        skipped=[
            AccountSyncSkippedOut(account_id=account.id, reason=reason)
            for account, reason in targets.skipped
        ],
    )
