from __future__ import annotations

from decimal import Decimal

import httpx
from fastapi import FastAPI
from sqlalchemy import select

from finpanel.core.audit import AuditLog
from finpanel.modules.banking.models import Account
from finpanel.modules.expenses import rules
from finpanel.modules.expenses.schemas import RuleIn, Schedule
from finpanel.modules.household.models import Household
from tests.modules.plan.conftest import (
    NOW,
    balance,
    bank_account,
    category,
    committed,
    csrf,
    manual_account,
    role,
)


async def test_roles_round_trip_and_shares_add_up(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    async with committed(app) as s:
        joint = await bank_account(household, s, name="Joint")
        saving = await bank_account(household, s, name="Saving", uid="u2")
        crypto = await manual_account(household, s, name="Crypto")
        usd = await manual_account(household, s, name="Travel", currency="USD")
    h = await csrf(logged_in)
    put = lambda a, body: logged_in.put(  # noqa: E731
        f"/api/v1/plan/settings/accounts/{a.id}", headers=h, json=body
    )
    actions = ("plan.account_set", "plan.account_removed")

    async def role_logs() -> list[AuditLog]:
        async with committed(app) as s:
            return list(
                (await s.execute(select(AuditLog).where(AuditLog.action.in_(actions))))
                .scalars()
                .all()
            )

    logged_before = len(await role_logs())
    assert (await put(joint, {"role": "everyday", "buffer": "100"})).status_code == 204
    assert (await put(saving, {"role": "savings", "share": "50"})).status_code == 204
    assert (
        await put(crypto, {"role": "investing", "share": "25", "match_text": "  Exchange X  "})
    ).status_code == 204
    # Another currency can't take part yet; a bank account never needs match text.
    assert (await put(usd, {"role": "savings", "share": "25"})).status_code == 409
    assert (
        await put(saving, {"role": "savings", "share": "50", "match_text": "x"})
    ).status_code == 422
    # A destination without a share keeps what is stored (none yet: 0); a buffer is still refused.
    assert (await put(saving, {"role": "investing"})).status_code == 204
    assert (await put(saving, {"role": "savings", "buffer": "5"})).status_code == 422
    assert (await put(saving, {"role": "savings", "share": "50"})).status_code == 204
    # A field that belongs to another role is refused before it reaches the database.
    assert (await put(joint, {"role": "everyday", "share": "10"})).status_code == 422

    body = (await logged_in.get("/api/v1/plan/settings")).json()
    by_name = {a["display_name"]: a for a in body["accounts"]}
    assert by_name["Joint"]["role"] == "everyday"
    assert Decimal(by_name["Joint"]["buffer"]) == Decimal("100")
    assert by_name["Crypto"]["match_text"] == "Exchange X"
    assert by_name["Travel"]["eligible"] is False
    assert Decimal(body["shares_total"]) == Decimal("75")
    assert body["rounding_step"] == "none" and body["currency"] == "EUR"

    assert (
        await logged_in.delete(f"/api/v1/plan/settings/accounts/{crypto.id}", headers=h)
    ).status_code == 204
    body = (await logged_in.get("/api/v1/plan/settings")).json()
    assert Decimal(body["shares_total"]) == Decimal("50")

    # One entry per write that went through (six), none with the match text.
    logs = await role_logs()
    assert len(logs) - logged_before == 6
    assert all("match_text" not in log.metadata_ for log in logs)


async def test_a_role_alone_keeps_what_can_be_kept(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    async with committed(app) as s:
        fund = await manual_account(household, s, name="Fund")
        joint = await bank_account(household, s, name="Joint")
    h = await csrf(logged_in)

    async def put(account: Account, body: dict[str, str | None]) -> None:
        r = await logged_in.put(
            f"/api/v1/plan/settings/accounts/{account.id}", headers=h, json=body
        )
        assert r.status_code == 204, r.text

    async def stored(account: Account) -> tuple[str | None, str | None, str | None, str | None]:
        listed = (await logged_in.get("/api/v1/plan/settings")).json()["accounts"]
        a = next(x for x in listed if x["account_id"] == str(account.id))
        num = lambda v: None if v is None else str(Decimal(v).quantize(Decimal(1)))  # noqa: E731
        return a["role"], num(a["buffer"]), num(a["share"]), a["match_text"]

    await put(fund, {"role": "savings", "share": "40", "match_text": "Fund top-up"})
    await put(fund, {"role": "investing"})
    assert await stored(fund) == ("investing", None, "40", "Fund top-up")
    await put(fund, {"role": "savings"})
    assert await stored(fund) == ("savings", None, "40", "Fund top-up")

    # Leaving for everyday drops the destination fields; coming back starts from 0.
    await put(fund, {"role": "everyday"})
    assert await stored(fund) == ("everyday", "0", None, None)
    await put(fund, {"role": "savings"})
    assert await stored(fund) == ("savings", None, "0", None)

    await put(joint, {"role": "everyday", "buffer": "100"})
    await put(joint, {"role": "everyday"})
    assert await stored(joint) == ("everyday", "100", None, None)
    await put(joint, {"role": "savings"})
    assert await stored(joint) == ("savings", None, "0", None)
    await put(joint, {"role": "everyday"})
    assert await stored(joint) == ("everyday", "0", None, None)

    # The Undo sends everything it had, and gets it back as it was.
    await put(fund, {"role": "savings", "share": "40", "match_text": "Fund top-up"})
    assert await stored(fund) == ("savings", None, "40", "Fund top-up")
    await put(joint, {"role": "everyday", "buffer": "100"})
    assert await stored(joint) == ("everyday", "100", None, None)

    # An explicit buffer or share still wins over what is stored.
    await put(joint, {"role": "everyday", "buffer": "0"})
    assert await stored(joint) == ("everyday", "0", None, None)
    await put(fund, {"role": "investing", "share": "10"})
    assert await stored(fund) == ("investing", None, "10", "Fund top-up")


async def test_an_explicit_null_buffer_or_share_means_not_given(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    async with committed(app) as s:
        fund = await manual_account(household, s, name="Fund")
        joint = await bank_account(household, s, name="Joint")
    h = await csrf(logged_in)

    async def put(account: Account, body: dict[str, str | None]) -> None:
        r = await logged_in.put(
            f"/api/v1/plan/settings/accounts/{account.id}", headers=h, json=body
        )
        assert r.status_code == 204, r.text

    async def stored(account: Account) -> tuple[str | None, str | None]:
        listed = (await logged_in.get("/api/v1/plan/settings")).json()["accounts"]
        a = next(x for x in listed if x["account_id"] == str(account.id))
        num = lambda v: None if v is None else str(Decimal(v).quantize(Decimal(1)))  # noqa: E731
        return num(a["buffer"]), num(a["share"])

    await put(joint, {"role": "everyday", "buffer": "100"})
    await put(joint, {"role": "everyday", "buffer": None})
    assert await stored(joint) == ("100", None)
    await put(fund, {"role": "savings", "share": "40"})
    await put(fund, {"role": "savings", "share": None})
    assert await stored(fund) == (None, "40")
    # Across roles the role's default applies.
    await put(joint, {"role": "savings", "share": None})
    assert await stored(joint) == (None, "0")
    await put(fund, {"role": "everyday", "buffer": None})
    assert await stored(fund) == ("0", None)


async def test_an_explicit_null_match_text_still_clears_it(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    async with committed(app) as s:
        fund = await manual_account(household, s, name="Fund")
    h = await csrf(logged_in)
    url = f"/api/v1/plan/settings/accounts/{fund.id}"
    body = {"role": "savings", "share": "40", "match_text": "Fund top-up"}
    assert (await logged_in.put(url, headers=h, json=body)).status_code == 204
    cleared = {"role": "savings", "match_text": None}
    assert (await logged_in.put(url, headers=h, json=cleared)).status_code == 204
    listed = (await logged_in.get("/api/v1/plan/settings")).json()["accounts"]
    a = next(x for x in listed if x["account_id"] == str(fund.id))
    assert a["match_text"] is None
    assert Decimal(a["share"]) == Decimal("40")
    # Blank text is the same as none.
    assert (await logged_in.put(url, headers=h, json=body)).status_code == 204
    blank = {"role": "savings", "match_text": "   "}
    assert (await logged_in.put(url, headers=h, json=blank)).status_code == 204
    listed = (await logged_in.get("/api/v1/plan/settings")).json()["accounts"]
    assert next(x for x in listed if x["account_id"] == str(fund.id))["match_text"] is None


async def test_the_rounding_step_is_a_validated_setting(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    h = await csrf(logged_in)
    bad = await logged_in.put("/api/v1/settings/plan.rounding_step", headers=h, json={"value": "7"})
    assert bad.status_code == 400  # the settings API answers a failed validator with 400
    ok = await logged_in.put("/api/v1/settings/plan.rounding_step", headers=h, json={"value": "50"})
    assert ok.status_code == 200
    assert (await logged_in.get("/api/v1/plan/settings")).json()["rounding_step"] == "50"


async def test_a_new_role_decides_whether_the_account_shows_in_expenses(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    async with committed(app) as s:
        joint = await bank_account(household, s, name="Joint")
        saving = await bank_account(household, s, name="Saving", uid="u2")
    h = await csrf(logged_in)

    async def put(account: Account, body: dict[str, str]) -> None:
        r = await logged_in.put(
            f"/api/v1/plan/settings/accounts/{account.id}", headers=h, json=body
        )
        assert r.status_code == 204, r.text

    async def shown() -> dict[str, bool]:
        listed = (await logged_in.get("/api/v1/accounts")).json()
        return {a["display_name"]: a["in_expenses"] for a in listed}

    assert await shown() == {"Joint": True, "Saving": True}
    await put(joint, {"role": "everyday", "buffer": "100"})
    await put(saving, {"role": "savings", "share": "50"})
    assert await shown() == {"Joint": True, "Saving": False}

    # The person shows it again; editing the same role's share keeps their choice.
    r = await logged_in.patch(
        f"/api/v1/accounts/{saving.id}", headers=h, json={"in_expenses": True}
    )
    assert r.status_code == 200
    await put(saving, {"role": "savings", "share": "60"})
    assert (await shown())["Saving"] is True
    await put(saving, {"role": "savings"})
    assert (await shown())["Saving"] is True

    # Another role decides again; leaving the routine keeps whatever it was.
    await put(saving, {"role": "investing"})
    assert (await shown())["Saving"] is False
    await put(saving, {"role": "everyday"})
    assert (await shown())["Saving"] is True
    await put(saving, {"role": "savings", "share": "60"})
    assert (await shown())["Saving"] is False

    # Removing the role leaves the switch alone, whether it is on or off.
    r = await logged_in.patch(
        f"/api/v1/accounts/{saving.id}", headers=h, json={"in_expenses": True}
    )
    assert r.status_code == 200
    assert (
        await logged_in.delete(f"/api/v1/plan/settings/accounts/{saving.id}", headers=h)
    ).status_code == 204
    assert (await shown())["Saving"] is True
    await put(saving, {"role": "savings", "share": "60"})
    assert (await shown())["Saving"] is False
    assert (
        await logged_in.delete(f"/api/v1/plan/settings/accounts/{saving.id}", headers=h)
    ).status_code == 204
    assert (await shown())["Saving"] is False

    async with committed(app) as s:
        logs = (
            (
                await s.execute(
                    select(AuditLog)
                    .where(AuditLog.action == "plan.account_set")
                    .order_by(AuditLog.id)
                )
            )
            .scalars()
            .all()
        )
    assert [log.metadata_["in_expenses"] for log in logs] == [
        True,
        False,
        None,
        None,
        False,
        True,
        False,
        False,
    ]


async def test_everyday_cash_sums_the_everyday_accounts_in_the_household_currency(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    async with committed(app) as s:
        joint = await bank_account(household, s, name="Joint")
        fresh = await bank_account(household, s, name="Fresh", uid="u2")  # no balance yet
        saving = await bank_account(household, s, name="Saving", uid="u3")
        closed = await bank_account(household, s, name="Closed", uid="u4")
        travel = await manual_account(household, s, name="Travel", amount="50", currency="USD")
        await balance(s, joint, "1200.50")
        await balance(s, saving, "9000")
        await balance(s, closed, "300")
        closed.archived_at = NOW
        await role(s, household, joint, "everyday", buffer="200")
        await role(s, household, fresh, "everyday", buffer="50.25")
        await role(s, household, saving, "savings", share="100")
        await role(s, household, closed, "everyday", buffer="10")
        # Written directly: the API refuses another currency, the read must not count it.
        await role(s, household, travel, "everyday", buffer="10")
    r = await logged_in.get("/api/v1/plan/everyday")
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["currency"] == "EUR" and body["accounts"] == 2
    assert Decimal(body["total"]) == Decimal("1200.50")
    assert Decimal(body["buffers"]) == Decimal("250.25")
    assert Decimal(body["after_buffers"]) == Decimal("950.25")
    # Which accounts those are, so Home can say how fresh their balances are.
    assert sorted(body["account_ids"]) == sorted([str(joint.id), str(fresh.id)])


async def test_everyday_cash_with_no_everyday_account_is_empty_and_can_go_negative(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    body = (await logged_in.get("/api/v1/plan/everyday")).json()
    assert body["accounts"] == 0 and Decimal(body["total"]) == 0
    assert body["account_ids"] == []
    async with committed(app) as s:
        joint = await bank_account(household, s, name="Joint")
        await balance(s, joint, "80")
        await role(s, household, joint, "everyday", buffer="100")
    body = (await logged_in.get("/api/v1/plan/everyday")).json()
    assert Decimal(body["after_buffers"]) == Decimal("-20")


async def test_everyday_cash_leaves_out_an_account_in_a_childs_name(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    """Ruling 57: Home's everyday cell is the household's money, as Cash available is."""
    from finpanel.modules.household.models import HouseholdChild

    async with committed(app) as s:
        child = HouseholdChild(household_id=household.id, name="Kiddo")
        s.add(child)
        await s.flush()
        joint = await bank_account(household, s, name="Joint")
        theirs = await bank_account(household, s, name="Kiddo current", uid="u2")
        theirs.owner_child_id = child.id
        await balance(s, joint, "100")
        await balance(s, theirs, "40")
        await role(s, household, joint, "everyday", buffer="10")
        await role(s, household, theirs, "everyday", buffer="5")
    body = (await logged_in.get("/api/v1/plan/everyday")).json()
    assert body["accounts"] == 1 and body["account_ids"] == [str(joint.id)]
    assert Decimal(body["total"]) == Decimal("100")
    assert Decimal(body["buffers"]) == Decimal("10")


async def test_shares_total_counts_only_the_plans_currency(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    async with committed(app) as s:
        saving = await bank_account(household, s, name="Saving")
        travel = await manual_account(household, s, name="Travel", currency="USD")
        await role(s, household, saving, "savings", share="60")
        # Written directly: the API refuses another currency, so must the total.
        await role(s, household, travel, "savings", share="40")
    body = (await logged_in.get("/api/v1/plan/settings")).json()
    assert Decimal(body["shares_total"]) == Decimal("60")


async def test_admin_lists_every_recurring_bill_with_its_schedule(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    async with committed(app) as s:
        cat = await category(s, household, "Insurance")
        await rules.create_rule(
            s,
            household.id,
            household.id,
            RuleIn(
                pattern="insurer example sa",
                action="categorise",
                category_ids=[cat],
                is_recurring=True,
                schedule=Schedule(frequency="yearly", due_month=3),
            ),
        )
    body = (await logged_in.get("/api/v1/plan/settings")).json()
    (e,) = body["expectations"]
    assert e["schedule"] == {"frequency": "yearly", "due_month": 3, "months": None}
    assert (e["basis"], e["planned"], e["planned_amount"]) == ("none", False, None)
