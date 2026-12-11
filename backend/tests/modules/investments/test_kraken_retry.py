"""Syncing a Kraken account again after a failed sync: the row's Sync (`POST
/accounts/{id}/sync`, through `external_sync`), and the automatic retries of a sync Kraken
didn't answer (`investments.kraken_retry`).

Kraken is the suite's fake (`fake_exchange`); keys and figures are invented. The accounts hold
fiat only, so no coin is looked up.
"""

from __future__ import annotations

import uuid
from datetime import UTC, datetime, timedelta
from typing import Any

import httpx
import pytest
from fastapi import FastAPI
from sqlalchemy import func, select, update

from finpanel.core.errors import NotFound
from finpanel.core.registry import JobRegistry, job_registry
from finpanel.modules.banking import service as banking
from finpanel.modules.banking.models import Account
from finpanel.modules.investments.exchange import jobs as exchange_jobs
from finpanel.modules.investments.exchange import service as exchange
from finpanel.modules.investments.exchange.provider import (
    ExchangeAuthError,
    ExchangeRateLimited,
    ExchangeUnavailable,
)
from finpanel.modules.investments.models import ExchangeConnection
from finpanel.modules.jobs import service as jobs_service
from finpanel.modules.jobs.models import JobRun
from finpanel.modules.settings.service import SettingsService
from finpanel.worker import runner
from finpanel.worker.runner import JobContext
from tests.conftest import FakeExchange
from tests.modules.investments.test_exchange_service import (
    BASE,
    KEY,
    _committed,
    _connected,
    _csrf,
    _put_key,
    balances,
)

SYNC = "investments.kraken_sync"
RETRY = "investments.kraken_retry"
T0 = datetime(2026, 11, 20, 4, 0, tzinfo=UTC)


class Clock:
    """`exchange._now`, moved by hand."""

    def __init__(self, monkeypatch: pytest.MonkeyPatch) -> None:
        self.now = T0
        monkeypatch.setattr(exchange, "_now", lambda: self.now)

    def at(self, minutes: float) -> datetime:
        self.now = T0 + timedelta(minutes=minutes)
        return self.now


@pytest.fixture
def clock(monkeypatch: pytest.MonkeyPatch) -> Clock:
    return Clock(monkeypatch)


def _ctx(app: FastAPI) -> JobContext:
    return JobContext(app.state.session_factory, app.state.settings, app.state.data_keys)


async def _sync(app: FastAPI, account_id: str, *, retry: bool = False) -> dict[str, Any]:
    payload: dict[str, Any] = {"account_id": account_id}
    if retry:
        payload["retry"] = True
    return await exchange_jobs.kraken_sync(_ctx(app), payload)


async def _series(app: FastAPI, account_id: str) -> tuple[int, datetime | None]:
    async with _committed(app) as s:
        row = (
            await s.execute(
                select(ExchangeConnection.retry_attempts, ExchangeConnection.retry_at).where(
                    ExchangeConnection.account_id == uuid.UUID(account_id)
                )
            )
        ).one()
    return int(row.retry_attempts), row.retry_at


async def _runs(app: FastAPI, job_name: str = SYNC) -> list[dict[str, Any]]:
    async with _committed(app) as s:
        rows = (
            await s.execute(
                select(JobRun).where(JobRun.job_name == job_name).order_by(JobRun.created_at)
            )
        ).scalars()
        return [r.payload for r in rows]


async def _finish_runs(app: FastAPI, job_name: str = SYNC) -> None:
    """The queued runs of a job, ended as the worker would have."""
    async with _committed(app) as s:
        await s.execute(
            update(JobRun)
            .where(JobRun.job_name == job_name, JobRun.status.in_(("queued", "running")))
            .values(status="success", finished_at=datetime.now(UTC))
        )


async def _ready(app: FastAPI, client: httpx.AsyncClient, **kw: Any) -> str:
    """A Kraken account connected and synced once, its connect's run ended."""
    account_id = await _connected(app, client, **kw)
    await _finish_runs(app)
    return account_id


async def _sync_one(client: httpx.AsyncClient, account_id: str) -> httpx.Response:
    return await client.post(f"/api/v1/accounts/{account_id}/sync", headers=await _csrf(client))


async def _listed(client: httpx.AsyncClient, account_id: str) -> dict[str, Any]:
    for a in (await client.get("/api/v1/accounts", params={"include_archived": True})).json():
        if a["id"] == account_id:
            return dict(a)
    raise AssertionError("account not listed")


# The row's Sync


async def test_a_failed_kraken_row_syncs_again_through_its_own_job(
    app: FastAPI, logged_in: httpx.AsyncClient, fake_exchange: FakeExchange
) -> None:
    fake_exchange.balances = balances(ZEUR="10")
    account_id = await _ready(app, logged_in)
    fake_exchange.error = ExchangeUnavailable("no answer")
    await _sync(app, account_id)

    r = await _sync_one(logged_in, account_id)
    assert r.status_code == 202, r.text
    body = r.json()
    assert body["account_id"] == account_id
    assert body["run"]["job_name"] == SYNC and body["run"]["status"] == "queued"
    assert body["run"]["payload"] == {"account_id": account_id}

    # A second click follows the run on its way, never a second one.
    again = await _sync_one(logged_in, account_id)
    assert again.status_code == 202 and again.json()["run"]["id"] == body["run"]["id"]
    # So does Sync all.
    everything = await logged_in.post("/api/v1/accounts/sync", headers=await _csrf(logged_in))
    assert [x["run"]["id"] for x in everything.json()["runs"]] == [body["run"]["id"]]
    assert await _runs(app) == [{"account_id": account_id}] * 2  # the connect's, then this one


async def test_a_rate_limited_kraken_row_may_sync_again(
    app: FastAPI, logged_in: httpx.AsyncClient, fake_exchange: FakeExchange
) -> None:
    """Kraken's limit (or a crossed nonce) clears in minutes: no `rate_limited` 409 here."""
    fake_exchange.balances = balances(ZEUR="10")
    account_id = await _ready(app, logged_in)
    fake_exchange.error = ExchangeRateLimited()
    await _sync(app, account_id)
    assert (await _listed(logged_in, account_id))["last_sync_status"] == "rate_limited"

    r = await _sync_one(logged_in, account_id)
    assert r.status_code == 202, r.text
    assert r.json()["run"]["job_name"] == SYNC


async def test_a_kraken_row_that_cant_sync_says_why(
    app: FastAPI, logged_in: httpx.AsyncClient, fake_exchange: FakeExchange
) -> None:
    fake_exchange.balances = balances(ZEUR="10")
    refused = await _ready(app, logged_in, name="Refused")
    fake_exchange.error = ExchangeAuthError("Kraken refused the key")
    await _sync(app, refused)
    fake_exchange.error = None
    gone = await _ready(app, logged_in, key=KEY + "2", name="Gone", another=True)
    await logged_in.delete(f"{BASE}/kraken/{gone}", headers=await _csrf(logged_in))
    archived = await _ready(app, logged_in, key=KEY + "3", name="Archived", another=True)
    async with _committed(app) as s:
        await s.execute(
            update(Account)
            .where(Account.id == uuid.UUID(archived))
            .values(archived_at=datetime.now(UTC))
        )
    before = len(await _runs(app))

    r = await _sync_one(logged_in, refused)
    assert r.status_code == 409, r.text
    assert r.json()["reason"] == "replace_key"
    assert r.json()["detail"] == (
        "Kraken refused this account's key: replace it on Integrations first."
    )
    for account_id in (gone, archived):
        r = await _sync_one(logged_in, account_id)
        assert r.status_code == 409, r.text
        assert r.json()["reason"] == "not_syncable"
        assert r.json()["detail"] == "This account doesn't sync."
    assert len(await _runs(app)) == before


async def test_another_households_kraken_account_is_not_found(
    app: FastAPI, logged_in: httpx.AsyncClient, fake_exchange: FakeExchange
) -> None:
    """The household is a singleton, so over HTTP only an unknown id; the service checks the
    household itself."""
    fake_exchange.balances = balances(ZEUR="10")
    account_id = await _ready(app, logged_in)
    r = await _sync_one(logged_in, str(uuid.uuid4()))
    assert r.status_code == 404
    async with _committed(app) as s:
        with pytest.raises(NotFound):
            await banking.sync_one_target(s, uuid.uuid4(), uuid.UUID(account_id))


# Retries of a sync Kraken didn't answer


async def test_a_sync_kraken_didnt_answer_is_tried_again_three_times(
    app: FastAPI, logged_in: httpx.AsyncClient, fake_exchange: FakeExchange, clock: Clock
) -> None:
    fake_exchange.balances = balances(ZEUR="10")
    account_id = await _ready(app, logged_in)
    assert await _series(app, account_id) == (0, None)

    fake_exchange.error = ExchangeUnavailable("no answer")
    out = await _sync(app, account_id)
    assert out["failures"] == [{"account_id": account_id, "status": "error"}]
    assert await _series(app, account_id) == (0, T0 + timedelta(minutes=10))
    listed = await _listed(logged_in, account_id)
    # The client adds the next step (Sync on the row, or the retry's time).
    assert listed["last_sync_error"] == "Kraken isn't answering."
    assert listed["sync_retry_at"] is not None
    assert datetime.fromisoformat(listed["sync_retry_at"]) == T0 + timedelta(minutes=10)

    # Another run that fails the same way before the try leaves the series as it is.
    clock.at(5)
    await _sync(app, account_id)
    assert await _series(app, account_id) == (0, T0 + timedelta(minutes=10))

    # Each try is spaced from the one before: 15, then 20 minutes; after the third, none.
    at = clock.at(10)
    await _sync(app, account_id, retry=True)
    assert await _series(app, account_id) == (1, at + timedelta(minutes=15))
    at = clock.at(25)
    await _sync(app, account_id, retry=True)
    assert await _series(app, account_id) == (2, at + timedelta(minutes=20))
    clock.at(45)
    await _sync(app, account_id, retry=True)
    assert await _series(app, account_id) == (0, None)
    assert (await _listed(logged_in, account_id))["sync_retry_at"] is None


async def test_an_overdue_try_made_by_another_run_counts_as_the_try(
    app: FastAPI, logged_in: httpx.AsyncClient, fake_exchange: FakeExchange, clock: Clock
) -> None:
    """The 6-hourly run (or Sync) asking Kraken after the try was due takes its place: the
    series goes on from it rather than waiting for a try that was skipped for it."""
    fake_exchange.balances = balances(ZEUR="10")
    account_id = await _ready(app, logged_in)
    fake_exchange.error = ExchangeUnavailable("no answer")
    await _sync(app, account_id)
    at = clock.at(12)
    await _sync(app, account_id)
    assert await _series(app, account_id) == (1, at + timedelta(minutes=15))


async def test_a_retry_run_whose_try_another_run_took_leaves_the_series(
    app: FastAPI, logged_in: httpx.AsyncClient, fake_exchange: FakeExchange, clock: Clock
) -> None:
    """The six-hourly run fails the due try (try 1); the retry run queued for that same try
    fails seconds later: it is not a second try."""
    fake_exchange.balances = balances(ZEUR="10")
    account_id = await _ready(app, logged_in)
    fake_exchange.error = ExchangeUnavailable("no answer")
    await _sync(app, account_id)
    at = clock.at(12)
    await _sync(app, account_id)
    assert await _series(app, account_id) == (1, at + timedelta(minutes=15))
    clock.at(12.5)
    await _sync(app, account_id, retry=True)
    assert await _series(app, account_id) == (1, at + timedelta(minutes=15))


async def _set_runs(app: FastAPI, job_name: str, status: str) -> None:
    async with _committed(app) as s:
        await s.execute(
            update(JobRun)
            .where(JobRun.job_name == job_name, JobRun.status.in_(("queued", "running")))
            .values(status=status, finished_at=datetime.now(UTC))
        )


async def test_a_try_cut_short_is_queued_again(
    app: FastAPI, logged_in: httpx.AsyncClient, fake_exchange: FakeExchange, clock: Clock
) -> None:
    """A try whose sync never finished (a worker restarted mid-run) leaves its time in the
    past: once no sync of the account is on its way, the retry job is due again, and the try
    it queues still counts as one."""
    fake_exchange.balances = balances(ZEUR="10")
    account_id = await _ready(app, logged_in)
    reg = JobRegistry()
    reg.register(job_registry.get(RETRY))
    ctx = _ctx(app)
    real = datetime.now(UTC)
    # Tries timed from the real clock: the worker compares them with its runs' creation.
    clock.now = real - timedelta(minutes=11)
    fake_exchange.error = ExchangeUnavailable("no answer")
    await _sync(app, account_id)
    clock.now = real

    def later() -> datetime:
        return datetime.now(UTC) + timedelta(seconds=1)

    assert await runner.enqueue_due(ctx, later(), reg) == [RETRY]
    out = await exchange_jobs.kraken_retry(ctx, {})
    assert out["queued"] == [account_id]
    await _set_runs(app, RETRY, "success")
    # Its sync is on its way: nothing more to queue.
    assert await runner.enqueue_due(ctx, later(), reg) == []
    # The worker stopped before that sync ran (`fail_interrupted`): the try is due again.
    await _set_runs(app, SYNC, "failed")
    trigger = await _trigger(app)
    assert trigger is not None and datetime.fromisoformat(trigger["run_date"]) <= later()
    assert await runner.enqueue_due(ctx, later(), reg) == [RETRY]
    await _set_runs(app, RETRY, "success")

    # A whole run on its way covers the account: not due until it has ended.
    async with _committed(app) as s:
        await jobs_service.enqueue(s, SYNC)
    assert await runner.enqueue_due(ctx, later(), reg) == []
    await _set_runs(app, SYNC, "success")
    assert await runner.enqueue_due(ctx, later(), reg) == [RETRY]

    # The try it queues counts: no loop.
    await _sync(app, account_id, retry=True)
    assert await _series(app, account_id) == (1, real + timedelta(minutes=15))


@pytest.mark.parametrize("outcome", ["ok", "rate_limited", "credentials", "crash"])
async def test_any_other_outcome_ends_the_series(
    app: FastAPI,
    logged_in: httpx.AsyncClient,
    fake_exchange: FakeExchange,
    clock: Clock,
    monkeypatch: pytest.MonkeyPatch,
    outcome: str,
) -> None:
    fake_exchange.balances = balances(ZEUR="10")
    account_id = await _ready(app, logged_in)
    fake_exchange.error = ExchangeUnavailable("no answer")
    await _sync(app, account_id)
    assert (await _series(app, account_id))[1] is not None

    fake_exchange.error = {
        "ok": None,
        "rate_limited": ExchangeRateLimited(),
        "credentials": ExchangeAuthError("Kraken refused the key"),
        "crash": None,
    }[outcome]
    if outcome == "crash":

        async def broken(*_a: Any, **_k: Any) -> Any:
            raise RuntimeError("a bug")

        monkeypatch.setattr(exchange, "apply_balances", broken)
    clock.at(10)
    out = await _sync(app, account_id, retry=True)
    assert out["by_status"] == {"error" if outcome == "crash" else outcome: 1}
    assert await _series(app, account_id) == (0, None)
    if outcome == "crash":
        listed = await _listed(logged_in, account_id)
        assert listed["last_sync_error"] == "finpanel couldn't finish syncing Kraken."


async def test_a_replaced_key_ends_the_series(
    app: FastAPI, logged_in: httpx.AsyncClient, fake_exchange: FakeExchange, clock: Clock
) -> None:
    fake_exchange.balances = balances(ZEUR="10")
    account_id = await _ready(app, logged_in)
    fake_exchange.error = ExchangeUnavailable("no answer")
    await _sync(app, account_id)
    fake_exchange.error = None
    assert (await _put_key(logged_in, account_id, key=KEY + "new")).status_code == 202
    assert await _series(app, account_id) == (0, None)


async def test_the_overview_says_when_kraken_is_tried_again(
    app: FastAPI, logged_in: httpx.AsyncClient, fake_exchange: FakeExchange, clock: Clock
) -> None:
    fake_exchange.balances = balances(ZEUR="10")
    account_id = await _ready(app, logged_in)

    async def exchange_out() -> dict[str, Any]:
        (only,) = (await logged_in.get(f"{BASE}/overview")).json()["exchanges"]
        return dict(only)

    assert (await exchange_out())["retry_at"] is None
    fake_exchange.error = ExchangeUnavailable("no answer")
    await _sync(app, account_id)
    out = await exchange_out()
    assert out["account_id"] == account_id
    assert datetime.fromisoformat(out["retry_at"]) == T0 + timedelta(minutes=10)


# The retry job


async def _trigger(app: FastAPI) -> dict[str, Any] | None:
    async with _committed(app) as s:
        return await exchange.retry_trigger(SettingsService(s, app.state.data_keys))


async def test_the_retry_job_is_due_at_the_earliest_try(
    app: FastAPI, logged_in: httpx.AsyncClient, fake_exchange: FakeExchange, clock: Clock
) -> None:
    fake_exchange.balances = balances(ZEUR="10")
    first = await _ready(app, logged_in, name="First")
    second = await _ready(app, logged_in, key=KEY + "2", name="Second", another=True)
    assert job_registry.get(RETRY).schedule is exchange.retry_trigger
    assert await _trigger(app) is None

    fake_exchange.error = ExchangeUnavailable("no answer")
    clock.at(3)
    await _sync(app, second)
    clock.at(5)
    await _sync(app, first)
    assert await _trigger(app) == {
        "trigger": "date",
        "run_date": (T0 + timedelta(minutes=13)).isoformat(),
    }


async def test_the_retry_job_queues_each_due_try_once(
    app: FastAPI, logged_in: httpx.AsyncClient, fake_exchange: FakeExchange, clock: Clock
) -> None:
    fake_exchange.balances = balances(ZEUR="10")
    due = await _ready(app, logged_in, name="Due")
    busy = await _ready(app, logged_in, key=KEY + "2", name="Busy", another=True)
    later = await _ready(app, logged_in, key=KEY + "3", name="Later", another=True)
    fake_exchange.error = ExchangeUnavailable("no answer")
    await _sync(app, due)
    await _sync(app, busy)
    clock.at(5)
    await _sync(app, later)
    await _finish_runs(app)
    # The row's Sync for one of them, still waiting in the queue.
    assert (await _sync_one(logged_in, busy)).status_code == 202

    clock.at(11)
    out = await exchange_jobs.kraken_retry(_ctx(app), {})
    assert out["queued"] == [due] and out["skipped"] == [busy]
    assert {"account_id": due, "retry": True} in await _runs(app)
    assert {"account_id": later, "retry": True} not in await _runs(app)

    # A whole run on its way covers every account: nothing is queued beside it.
    await _finish_runs(app)
    async with _committed(app) as s:
        await jobs_service.enqueue(s, SYNC)
    clock.at(16)
    out = await exchange_jobs.kraken_retry(_ctx(app), {})
    assert out["queued"] == [] and sorted(out["skipped"]) == sorted([due, busy, later])


async def test_the_worker_queues_the_retry_job_when_a_try_is_due(
    app: FastAPI, logged_in: httpx.AsyncClient, fake_exchange: FakeExchange, clock: Clock
) -> None:
    fake_exchange.balances = balances(ZEUR="10")
    account_id = await _ready(app, logged_in)
    reg = JobRegistry()
    reg.register(job_registry.get(RETRY))
    ctx = _ctx(app)
    real = datetime.now(UTC)
    # Tries timed from the real clock: the worker compares them with its runs' creation.
    clock.now = real
    fake_exchange.error = ExchangeUnavailable("no answer")
    await _sync(app, account_id)

    assert await runner.enqueue_due(ctx, real + timedelta(minutes=9), reg) == []
    assert await runner.enqueue_due(ctx, real + timedelta(minutes=11), reg) == [RETRY]
    # Once per try.
    assert await runner.enqueue_due(ctx, real + timedelta(minutes=12), reg) == []
    async with _committed(app) as s:
        count = (
            await s.execute(
                select(func.count()).select_from(JobRun).where(JobRun.job_name == RETRY)
            )
        ).scalar_one()
    assert count == 1


async def test_a_disconnected_or_archived_account_has_no_tries(
    app: FastAPI, logged_in: httpx.AsyncClient, fake_exchange: FakeExchange, clock: Clock
) -> None:
    """Disconnect and archive delete the key's row: its tries go with it."""
    fake_exchange.balances = balances(ZEUR="10")
    account_id = await _ready(app, logged_in)
    fake_exchange.error = ExchangeUnavailable("no answer")
    await _sync(app, account_id)
    assert await _trigger(app) is not None
    await logged_in.delete(f"{BASE}/kraken/{account_id}", headers=await _csrf(logged_in))
    assert await _trigger(app) is None
    assert (await _listed(logged_in, account_id))["sync_retry_at"] is None


async def test_a_manual_account_has_no_retry_time(logged_in: httpx.AsyncClient) -> None:
    r = await logged_in.post(
        "/api/v1/accounts",
        headers=await _csrf(logged_in),
        json={"display_name": "Cash", "manual_kind": "cash", "currency": "EUR", "amount": "1"},
    )
    assert r.status_code == 201, r.text
    assert r.json()["sync_retry_at"] is None
