from __future__ import annotations

import uuid
from datetime import date
from decimal import Decimal

import httpx
import pytest
from fastapi import FastAPI
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from finpanel.core.audit import AuditLog
from finpanel.core.errors import Conflict, NotFound
from finpanel.modules.auth.models import User
from finpanel.modules.household.models import Household
from finpanel.modules.investments import valuation
from finpanel.modules.networth import service
from finpanel.modules.networth.models import NetWorthValue
from finpanel.modules.networth.schemas import ItemIn, ItemPatch, ValueIn

TODAY = date(2026, 11, 9)
URL = "/api/v1/networth/items"


@pytest.fixture(autouse=True)
def _clock(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(valuation, "today", lambda: TODAY)


async def _csrf(client: httpx.AsyncClient) -> dict[str, str]:
    return {"X-CSRF-Token": (await client.get("/api/v1/auth/session")).json()["csrf_token"]}


def _flat(**over: object) -> dict[str, object]:
    body: dict[str, object] = {
        "name": "Hillside flat",
        "kind": "property",
        "currency": "EUR",
        "value": "180000",
        "since": "2020-03-01",
    }
    body.update(over)
    return body


async def _add(client: httpx.AsyncClient, **over: object) -> dict[str, object]:
    r = await client.post(URL, headers=await _csrf(client), json=_flat(**over))
    assert r.status_code == 201, r.text
    out: dict[str, object] = r.json()
    return out


async def test_add_lists_and_reads_newest_value(logged_in: httpx.AsyncClient) -> None:
    h = await _csrf(logged_in)
    item = await _add(logged_in)
    r = await logged_in.post(
        f"{URL}/{item['id']}/values", headers=h, json={"day": "2026-06-30", "amount": "195000"}
    )
    assert r.status_code == 201
    [row] = (await logged_in.get(URL)).json()
    assert Decimal(row["value"]) == 195000
    assert row["value_day"] == "2026-06-30"
    assert row["since"] == "2020-03-01"
    assert row["side"] == "owned"
    assert row["liquid"] is False


async def test_lists_owned_first_then_by_name(logged_in: httpx.AsyncClient) -> None:
    await _add(logged_in, name="Bank loan", kind="loan", value="1000")
    await _add(logged_in, name="Blue hatchback", kind="vehicle", value="5000")
    await _add(logged_in, name="Attic fund", kind="other_asset", value="10")
    names = [i["name"] for i in (await logged_in.get(URL)).json()]
    assert names == ["Attic fund", "Blue hatchback", "Bank loan"]


async def test_debt_side_and_no_liquid(logged_in: httpx.AsyncClient) -> None:
    h = await _csrf(logged_in)
    r = await logged_in.post(URL, headers=h, json=_flat(name="Bank loan", kind="loan", liquid=True))
    assert r.status_code == 422
    item = await _add(logged_in, name="Bank loan", kind="loan")
    assert item["side"] == "owed"
    r = await logged_in.patch(f"{URL}/{item['id']}", headers=h, json={"liquid": True})
    assert r.status_code == 422


async def test_input_rules(logged_in: httpx.AsyncClient) -> None:
    h = await _csrf(logged_in)
    for bad in (
        {"name": "   "},
        {"currency": "eur"},
        {"value": "-1"},
        {"value": "1.23456"},
        {"since": "2026-11-10"},
        {"kind": "boat"},
    ):
        r = await logged_in.post(URL, headers=h, json=_flat(**bad))
        assert r.status_code == 422, bad


async def test_kind_stays_on_its_side(logged_in: httpx.AsyncClient) -> None:
    h = await _csrf(logged_in)
    item = await _add(logged_in)
    r = await logged_in.patch(f"{URL}/{item['id']}", headers=h, json={"kind": "loan"})
    assert r.status_code == 409
    r = await logged_in.patch(
        f"{URL}/{item['id']}",
        headers=h,
        json={"kind": "vehicle", "name": " Hatchback ", "liquid": True},
    )
    assert r.status_code == 200
    assert r.json()["kind"] == "vehicle"
    assert r.json()["name"] == "Hatchback"
    assert r.json()["liquid"] is True


async def test_value_rules(logged_in: httpx.AsyncClient) -> None:
    h = await _csrf(logged_in)
    item = await _add(logged_in)
    base = f"{URL}/{item['id']}/values"
    first = (await logged_in.get(base)).json()[0]
    dup = await logged_in.post(base, headers=h, json={"day": "2020-03-01", "amount": "1"})
    assert dup.status_code == 409
    future = await logged_in.post(base, headers=h, json={"day": "2026-11-10", "amount": "1"})
    assert future.status_code == 422
    neg = await logged_in.post(base, headers=h, json={"day": "2021-01-01", "amount": "-1"})
    assert neg.status_code == 422
    assert (await logged_in.delete(f"{base}/{first['id']}", headers=h)).status_code == 409

    later = await logged_in.post(base, headers=h, json={"day": "2022-01-01", "amount": "2"})
    assert later.status_code == 201
    # Newest first.
    assert [v["day"] for v in (await logged_in.get(base)).json()] == ["2022-01-01", "2020-03-01"]
    # Moving the first value past the later one changes `since`.
    moved = await logged_in.patch(
        f"{base}/{first['id']}", headers=h, json={"day": "2023-01-01", "amount": "180000"}
    )
    assert moved.status_code == 200
    [row] = (await logged_in.get(URL)).json()
    assert row["since"] == "2022-01-01"
    assert row["value_day"] == "2023-01-01"
    clash = await logged_in.patch(
        f"{base}/{first['id']}", headers=h, json={"day": "2022-01-01", "amount": "1"}
    )
    assert clash.status_code == 409
    assert (await logged_in.delete(f"{base}/{first['id']}", headers=h)).status_code == 204


async def test_delete_item_removes_values(app: FastAPI, logged_in: httpx.AsyncClient) -> None:
    h = await _csrf(logged_in)
    item = await _add(logged_in)
    assert (await logged_in.delete(f"{URL}/{item['id']}", headers=h)).status_code == 204
    assert (await logged_in.get(URL)).json() == []
    async with app.state.session_factory() as s:
        assert (await s.execute(select(NetWorthValue))).first() is None


async def test_another_household_gets_404(
    db: AsyncSession, household: Household, user: User
) -> None:
    # The database allows a single household, so "another" is an id that isn't ours: every
    # service call scopes by the household id it is given.
    mine = household.id
    item = await service.create_item(
        db,
        user.id,
        mine,
        ItemIn(
            name="Cabin", kind="property", currency="EUR", value=Decimal(1), since=date(2020, 1, 1)
        ),
    )
    [value] = await service.list_values(db, mine, item.id)
    stranger = uuid.uuid4()
    body = ValueIn(day=date(2021, 1, 1), amount=Decimal(2))
    calls = [
        service.list_values(db, stranger, item.id),
        service.update_item(db, user.id, stranger, item.id, ItemPatch(name="Mine")),
        service.delete_item(db, user.id, stranger, item.id),
        service.add_value(db, user.id, stranger, item.id, body),
        service.update_value(db, user.id, stranger, item.id, value.id, body),
        service.delete_value(db, user.id, stranger, item.id, value.id),
    ]
    for call in calls:
        with pytest.raises(NotFound):
            await call
    assert await service.list_items(db, stranger) == []
    assert len(await service.list_items(db, mine)) == 1
    # Nothing is committed; release the locks so the household fixture's truncate can run.
    await db.rollback()


async def test_a_value_of_another_item_gets_404(logged_in: httpx.AsyncClient) -> None:
    h = await _csrf(logged_in)
    one = await _add(logged_in)
    two = await _add(logged_in, name="Blue hatchback", kind="vehicle")
    value = (await logged_in.get(f"{URL}/{two['id']}/values")).json()[0]
    r = await logged_in.delete(f"{URL}/{one['id']}/values/{value['id']}", headers=h)
    assert r.status_code == 404
    r = await logged_in.delete(f"{URL}/{uuid.uuid4()}", headers=h)
    assert r.status_code == 404


async def test_writes_are_audited_without_names_or_amounts(
    app: FastAPI, logged_in: httpx.AsyncClient
) -> None:
    h = await _csrf(logged_in)
    item = await _add(logged_in)
    base = f"{URL}/{item['id']}"
    r = await logged_in.post(
        f"{base}/values", headers=h, json={"day": "2021-01-01", "amount": "190000"}
    )
    vid = r.json()["id"]
    await logged_in.patch(
        f"{base}/values/{vid}", headers=h, json={"day": "2021-02-01", "amount": "191000"}
    )
    await logged_in.delete(f"{base}/values/{vid}", headers=h)
    await logged_in.patch(base, headers=h, json={"name": "Hillside house"})
    await logged_in.delete(base, headers=h)
    async with app.state.session_factory() as s:
        rows = (
            (await s.execute(select(AuditLog).where(AuditLog.action.like("networth.%"))))
            .scalars()
            .all()
        )
    assert sorted(r.action for r in rows) == sorted(
        f"networth.{a}"
        for a in (
            "item_added",
            "value_added",
            "value_updated",
            "value_deleted",
            "item_updated",
            "item_deleted",
        )
    )
    for row in rows:
        assert row.target_type == "net_worth_item"
        assert set(row.metadata_) <= {"kind", "day"}
        text = str(row.metadata_)
        for secret in ("Hillside", "180000", "190000", "191000"):
            assert secret not in text


async def test_the_last_value_of_an_item_is_kept(
    db: AsyncSession, household: Household, user: User
) -> None:
    item = await service.create_item(
        db,
        user.id,
        household.id,
        ItemIn(
            name="Cabin", kind="property", currency="EUR", value=Decimal(1), since=date(2020, 1, 1)
        ),
    )
    later = await service.add_value(
        db, user.id, household.id, item.id, ValueIn(day=date(2021, 1, 1), amount=Decimal(2))
    )
    await service.delete_value(db, user.id, household.id, item.id, later.id)
    [last] = await service.list_values(db, household.id, item.id)
    with pytest.raises(Conflict):
        await service.delete_value(db, user.id, household.id, item.id, last.id)
    assert len(await service.list_values(db, household.id, item.id)) == 1
    await db.rollback()


async def test_a_day_taken_between_check_and_write_is_a_conflict(
    db: AsyncSession, household: Household, user: User, monkeypatch: pytest.MonkeyPatch
) -> None:
    item = await service.create_item(
        db,
        user.id,
        household.id,
        ItemIn(
            name="Cabin", kind="property", currency="EUR", value=Decimal(1), since=date(2020, 1, 1)
        ),
    )

    async def _never_taken(*_a: object, **_k: object) -> bool:
        return False

    # The pre-check misses the clash, as a concurrent write would make it; the unique index
    # still refuses and the caller hears a conflict, not a 500.
    monkeypatch.setattr(service, "_day_taken", _never_taken)
    with pytest.raises(Conflict):
        await service.add_value(
            db, user.id, household.id, item.id, ValueIn(day=date(2020, 1, 1), amount=Decimal(5))
        )
    await db.rollback()


@pytest.mark.parametrize("amount", ["1e-99999999", "0E-99999999"])
async def test_a_value_the_database_cannot_hold_is_a_422(
    logged_in: httpx.AsyncClient, amount: str
) -> None:
    """pydantic's decimal_places let 1e-99999999 through and asyncpg answered a 500 (I-5); a
    zero written with that exponent is stored as plain 0."""
    item = await _add(logged_in)
    r = await logged_in.post(
        f"{URL}/{item['id']}/values",
        headers=await _csrf(logged_in),
        json={"day": "2026-06-30", "amount": amount},
    )
    if amount.startswith("0E"):
        assert r.status_code < 300, r.text
    else:
        assert r.status_code == 422
