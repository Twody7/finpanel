from __future__ import annotations

import uuid
from datetime import UTC, date, datetime, timedelta
from decimal import Decimal

import httpx
import pytest
from fastapi import FastAPI
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from finpanel.core.audit import AuditLog
from finpanel.core.registry import SyncHookContext, sync_hooks
from finpanel.modules.expenses.models import ExpenseImport, ImportedMonthTotal
from finpanel.modules.household.models import Household
from tests.modules.expenses.conftest import add_tx, bank_account, category, committed, csrf

BASE = "/api/v1/transactions"


def today() -> date:
    """Read at each use, not once at import: a run that crosses midnight would otherwise
    compare yesterday's date with the server's today."""
    return date.today()


async def _setup(app: FastAPI, household: Household) -> dict[str, uuid.UUID]:
    async with committed(app) as s:
        bank = await bank_account(household, s, name="Everyday", uid="u1")
        food = await category(s, household, "Food")
        return {"bank": bank.id, "food": food}


async def _bakery_rule(client: httpx.AsyncClient, headers: dict[str, str], food: uuid.UUID) -> None:
    rule = {"pattern": "corner bakery", "action": "categorise", "category_ids": [str(food)]}
    assert (await client.post("/api/v1/rules", headers=headers, json=rule)).status_code == 201


def _entry(account: uuid.UUID, **over: object) -> dict[str, object]:
    return {
        "account_id": str(account),
        "effective_date": today().isoformat(),
        "amount": "-3.50",
        "description": "  Corner Bakery ",
        **over,
    }


async def test_add_an_entry_by_hand_with_its_category(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    ids = await _setup(app, household)
    h = await csrf(logged_in)
    r = await logged_in.post(
        BASE, headers=h, json=_entry(ids["bank"], category_id=str(ids["food"]))
    )
    assert r.status_code == 201
    body = r.json()
    assert Decimal(body["amount"]) == Decimal("-3.5")
    assert (body["source"], body["description"], body["status"], body["currency"]) == (
        "manual",
        "Corner Bakery",
        "booked",
        "EUR",
    )
    assert (body["classification"], body["category_id"], body["triage_source"]) == (
        "categorised",
        str(ids["food"]),
        "manual",
    )
    listed = (await logged_in.get(BASE, params={"month": today().strftime("%Y-%m")})).json()
    assert [i["id"] for i in listed["items"]] == [body["id"]]
    async with app.state.session_factory() as s:
        audit = (
            await s.execute(select(AuditLog).where(AuditLog.action == "transaction.added"))
        ).scalar_one()
    assert "Corner" not in str(audit.metadata_) and "3.5" not in str(audit.metadata_)


async def test_a_rule_decides_an_entry_added_without_a_category(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    ids = await _setup(app, household)
    h = await csrf(logged_in)
    await _bakery_rule(logged_in, h, ids["food"])
    r = await logged_in.post(BASE, headers=h, json=_entry(ids["bank"]))
    assert (r.json()["triage_source"], r.json()["category_id"]) == ("rule", str(ids["food"]))


async def test_refusals_for_dates_amounts_text_and_accounts(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    ids = await _setup(app, household)
    async with committed(app) as s:
        old = await bank_account(household, s, name="Old", uid="u2")
        old.archived_at = datetime.now(UTC)
    h = await csrf(logged_in)

    async def post(**over: object) -> int:
        return (await logged_in.post(BASE, headers=h, json=_entry(ids["bank"], **over))).status_code

    # Tomorrow by server time is today somewhere east of it; the day after is the future.
    assert await post(effective_date=(today() + timedelta(days=1)).isoformat()) == 201
    assert await post(effective_date=(today() + timedelta(days=2)).isoformat()) == 422
    assert await post(amount="0") == 422
    assert await post(amount="-3.505") == 422
    assert await post(description="   ") == 422
    assert await post(account_id=str(uuid.uuid4())) == 404
    assert await post(account_id=str(old.id)) == 409
    assert await post(category_id=str(uuid.uuid4())) == 404


async def test_no_entry_lands_in_a_month_a_spreadsheet_import_covers(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    ids = await _setup(app, household)
    async with committed(app) as s:
        imp = ExpenseImport(household_id=household.id, file_name="invented.xlsx", year=2025)
        s.add(imp)
        await s.flush()
        s.add(
            ImportedMonthTotal(
                import_id=imp.id,
                household_id=household.id,
                month=date(2025, 12, 1),
                category_id=ids["food"],
                amount=Decimal("-100"),
                currency="EUR",
            )
        )
    h = await csrf(logged_in)
    r = await logged_in.post(BASE, headers=h, json=_entry(ids["bank"], effective_date="2025-12-15"))
    assert r.status_code == 422
    assert "spreadsheet" in r.json()["detail"]


async def test_edit_then_undo_an_entry_added_by_hand(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    ids = await _setup(app, household)
    h = await csrf(logged_in)
    await _bakery_rule(logged_in, h, ids["food"])
    added = (await logged_in.post(BASE, headers=h, json=_entry(ids["bank"]))).json()
    assert added["triage_source"] == "rule"
    edited = await logged_in.patch(
        f"{BASE}/{added['id']}",
        headers=h,
        json={"description": "Village Butcher", "amount": "-12.00"},
    )
    assert edited.status_code == 200
    out = edited.json()
    # The rule's choice rested on the old text: the entry is to categorise again.
    assert (out["entry"]["description"], out["entry"]["classification"]) == (
        "Village Butcher",
        None,
    )
    assert out["before"]["description"] == "Corner Bakery"
    assert Decimal(out["before"]["amount"]) == Decimal("-3.5")
    assert [p["triage_source"] for p in out["previous"]] == ["rule"]
    # Undo: the old fields, then the outcome the edit cleared.
    back = await logged_in.patch(f"{BASE}/{added['id']}", headers=h, json=out["before"])
    assert back.json()["entry"]["description"] == "Corner Bakery"
    restored = await logged_in.post(
        f"{BASE}/triage/restore", headers=h, json={"previous": out["previous"]}
    )
    assert restored.status_code == 204
    (row,) = (await logged_in.get(BASE, params={"month": today().strftime("%Y-%m")})).json()[
        "items"
    ]
    assert (row["triage_source"], row["category_id"]) == ("rule", str(ids["food"]))


async def test_entries_from_the_bank_cannot_be_edited_or_deleted(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    async with committed(app) as s:
        a = await bank_account(household, s)
        synced = await add_tx(s, a, "-3.50", date(2026, 9, 2), counterparty="Corner Bakery")
    h = await csrf(logged_in)
    edit = await logged_in.patch(f"{BASE}/{synced.id}", headers=h, json={"description": "x"})
    assert edit.status_code == 409
    assert (await logged_in.delete(f"{BASE}/{synced.id}", headers=h)).status_code == 409
    missing = await logged_in.patch(f"{BASE}/{uuid.uuid4()}", headers=h, json={"description": "x"})
    assert missing.status_code == 404
    empty = await logged_in.patch(f"{BASE}/{synced.id}", headers=h, json={})
    assert empty.status_code == 422


async def test_delete_and_undo_put_a_paired_transfer_back(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    async with committed(app) as s:
        everyday = await bank_account(household, s, name="Everyday", uid="u1")
        savings = await bank_account(household, s, name="Savings", uid="u2")
        into = await add_tx(
            s, savings, "50.00", today(), counterparty=None, remittance="TRANSFER IN"
        )
    h = await csrf(logged_in)
    added = (
        await logged_in.post(
            BASE, headers=h, json=_entry(everyday.id, amount="-50.00", description="To savings")
        )
    ).json()
    # The transfer matcher pairs it with the savings side, as a sync would have.
    assert added["triage_source"] == "transfer_match"
    assert added["transfer_peer"]["id"] == str(into.id)
    deleted = await logged_in.delete(f"{BASE}/{added['id']}", headers=h)
    assert deleted.status_code == 200
    body = deleted.json()
    assert body["entry"]["description"] == "To savings"
    month = today().strftime("%Y-%m")
    left = (await logged_in.get(BASE, params={"month": month})).json()["items"]
    assert [(i["id"], i["classification"]) for i in left] == [(str(into.id), None)]
    back = await logged_in.post(f"{BASE}/undelete", headers=h, json=body)
    assert back.status_code == 201
    assert (back.json()["id"], back.json()["transfer_peer"]["id"]) == (added["id"], str(into.id))
    assert (await logged_in.post(f"{BASE}/undelete", headers=h, json=body)).status_code == 409
    # Ids only in the audit trail: never the description or the amount.
    async with app.state.session_factory() as s:
        trail = (
            (await s.execute(select(AuditLog).where(AuditLog.target_id == added["id"])))
            .scalars()
            .all()
        )
    assert sorted(a.action for a in trail) == [
        "transaction.added",
        "transaction.deleted",
        "transaction.restored",
    ]
    assert all("savings" not in str(a.metadata_) and "50" not in str(a.metadata_) for a in trail)


# --- Beyond the brief: the hooks run on an add and on an edit that changes something. ---


async def test_an_edit_is_decided_again_by_rules_and_transfer_pairing(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    ids = await _setup(app, household)
    async with committed(app) as s:
        savings = await bank_account(household, s, name="Savings", uid="u2")
        into = await add_tx(
            s, savings, "50.00", today(), counterparty=None, remittance="TRANSFER IN"
        )
    h = await csrf(logged_in)
    await _bakery_rule(logged_in, h, ids["food"])
    # Nothing decides "Village Butcher" when it is added; the edit's new text is the rule's.
    first = (
        await logged_in.post(
            BASE, headers=h, json=_entry(ids["bank"], description="Village Butcher")
        )
    ).json()
    assert first["classification"] is None
    ruled = await logged_in.patch(
        f"{BASE}/{first['id']}", headers=h, json={"description": "Corner Bakery"}
    )
    assert (ruled.json()["entry"]["triage_source"], ruled.json()["entry"]["category_id"]) == (
        "rule",
        str(ids["food"]),
    )
    assert ruled.json()["previous"] == []
    # An amount nothing matches, then the savings side's: the transfer matcher pairs it.
    second = (
        await logged_in.post(
            BASE, headers=h, json=_entry(ids["bank"], amount="-49.00", description="To savings")
        )
    ).json()
    assert second["classification"] is None
    paired = await logged_in.patch(f"{BASE}/{second['id']}", headers=h, json={"amount": "-50.00"})
    assert paired.json()["entry"]["triage_source"] == "transfer_match"
    assert paired.json()["entry"]["transfer_peer"]["id"] == str(into.id)


async def test_an_edit_that_changes_nothing_leaves_a_cleared_entry_alone(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    ids = await _setup(app, household)
    h = await csrf(logged_in)
    await _bakery_rule(logged_in, h, ids["food"])
    added = (await logged_in.post(BASE, headers=h, json=_entry(ids["bank"]))).json()
    assert added["triage_source"] == "rule"
    assert (await logged_in.delete(f"{BASE}/{added['id']}/triage", headers=h)).status_code == 200
    # The person cleared the rule's choice; re-deciding an unchanged entry would undo that.
    same = await logged_in.patch(
        f"{BASE}/{added['id']}", headers=h, json={"description": "Corner Bakery"}
    )
    assert same.status_code == 200
    assert (same.json()["entry"]["classification"], same.json()["previous"]) == (None, [])


async def test_the_hooks_see_the_new_or_edited_entry_and_a_failing_one_costs_nothing(
    app: FastAPI,
    household: Household,
    logged_in: httpx.AsyncClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    ids = await _setup(app, household)
    seen: list[SyncHookContext] = []

    async def spy(session: AsyncSession, ctx: SyncHookContext) -> None:
        seen.append(ctx)

    async def boom(session: AsyncSession, ctx: SyncHookContext) -> None:
        raise RuntimeError("hook failed")

    monkeypatch.setattr(sync_hooks, "_items", {"spy": spy, "boom": boom})
    h = await csrf(logged_in)
    r = await logged_in.post(BASE, headers=h, json=_entry(ids["bank"]))
    assert r.status_code == 201
    entry = uuid.UUID(r.json()["id"])
    assert r.json()["classification"] is None
    assert [(c.household_id, c.account_id, c.transaction_ids) for c in seen] == [
        (household.id, ids["bank"], (entry,))
    ]
    edited = await logged_in.patch(f"{BASE}/{entry}", headers=h, json={"amount": "-4.00"})
    assert edited.status_code == 200
    assert [c.transaction_ids for c in seen] == [(entry,), (entry,)]
    # A category the person chose at add is final: no hook is asked.
    chosen = await logged_in.post(
        BASE, headers=h, json=_entry(ids["bank"], category_id=str(ids["food"]))
    )
    assert chosen.status_code == 201
    assert len(seen) == 2


async def test_edits_keep_to_the_same_dates_and_the_account_never_changes(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    ids = await _setup(app, household)
    h = await csrf(logged_in)
    added = (await logged_in.post(BASE, headers=h, json=_entry(ids["bank"]))).json()
    url = f"{BASE}/{added['id']}"
    future = (today() + timedelta(days=2)).isoformat()
    assert (
        await logged_in.patch(url, headers=h, json={"effective_date": future})
    ).status_code == 422
    assert (await logged_in.patch(url, headers=h, json={"amount": "0"})).status_code == 422
    assert (await logged_in.patch(url, headers=h, json={"description": " "})).status_code == 422
    moved = await logged_in.patch(
        url, headers=h, json={"description": "Corner Bakery", "account_id": str(uuid.uuid4())}
    )
    assert moved.status_code == 200
    assert moved.json()["entry"]["account_id"] == str(ids["bank"])


async def test_an_undelete_puts_back_only_the_entry_and_its_own_pair(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    ids = await _setup(app, household)
    async with committed(app) as s:
        other = await add_tx(
            s, await bank_account(household, s, name="Spare", uid="u3"), "-9.00", today()
        )
    h = await csrf(logged_in)
    added = (
        await logged_in.post(
            BASE, headers=h, json=_entry(ids["bank"], category_id=str(ids["food"]))
        )
    ).json()
    body = (await logged_in.delete(f"{BASE}/{added['id']}", headers=h)).json()
    assert [p["id"] for p in body["previous"]] == [added["id"]]
    stranger = {**body["previous"][0], "id": str(other.id)}
    r = await logged_in.post(
        f"{BASE}/undelete", headers=h, json={**body, "previous": [*body["previous"], stranger]}
    )
    assert r.status_code == 422
    assert (await logged_in.post(f"{BASE}/undelete", headers=h, json=body)).status_code == 201


def _months_back(day: date, n: int) -> date:
    index = day.year * 12 + day.month - 1 - n
    return date(index // 12, index % 12 + 1, 1)


async def test_a_new_date_a_year_away_drops_the_persons_month_and_undo_brings_it_back(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    ids = await _setup(app, household)
    h = await csrf(logged_in)
    added = (
        await logged_in.post(
            BASE, headers=h, json=_entry(ids["bank"], category_id=str(ids["food"]))
        )
    ).json()
    url = f"{BASE}/{added['id']}"
    earlier = _months_back(today(), 1).strftime("%Y-%m")
    put = await logged_in.put(f"{url}/month", headers=h, json={"month": earlier})
    assert put.status_code == 200

    # Twelve months from the person's month: it stays.
    near = _months_back(today(), 13).isoformat()
    out = (await logged_in.patch(url, headers=h, json={"effective_date": near})).json()
    assert (out["entry"]["counts_in_month"], out["entry"]["counts_in_source"]) == (
        earlier,
        "manual",
    )
    assert out["previous"] == []

    # Thirteen: the entry counts in its booked month again.
    far = _months_back(today(), 14).isoformat()
    out = (await logged_in.patch(url, headers=h, json={"effective_date": far})).json()
    assert (out["entry"]["counts_in_month"], out["entry"]["counts_in_source"]) == (
        far[:7],
        None,
    )
    assert out["entry"]["category_id"] == str(ids["food"])  # a person's category stays
    (snap,) = out["previous"]
    assert (snap["counts_in_month"], snap["counts_in_source"]) == (f"{earlier}-01", "manual")

    # Undo: the old date, then the snapshot.
    back = await logged_in.patch(url, headers=h, json=out["before"])
    assert back.status_code == 200
    restored = await logged_in.post(
        f"{BASE}/triage/restore", headers=h, json={"previous": out["previous"]}
    )
    assert restored.status_code == 204
    (row,) = (await logged_in.get(BASE, params={"month": earlier})).json()["items"]
    assert (row["counts_in_month"], row["counts_in_source"]) == (earlier, "manual")
    assert row["category_id"] == str(ids["food"])
