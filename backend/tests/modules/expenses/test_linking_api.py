"""Linking a bill added by hand to the payment that settles it: the bill becomes a rule."""

from __future__ import annotations

import uuid
from datetime import date
from decimal import Decimal
from typing import Any

import httpx
import pytest
from fastapi import FastAPI
from sqlalchemy import select

from finpanel.core.audit import AuditLog
from finpanel.core.errors import NotFound
from finpanel.modules.banking.models import Account, BankTransaction
from finpanel.modules.expenses import linking, rules, service
from finpanel.modules.expenses.models import CategorisationRule
from finpanel.modules.expenses.schemas import (
    BillLinkUndo,
    MonthShift,
    RuleIn,
    RulePatch,
    RuleSnapshot,
)
from finpanel.modules.household.models import Household
from finpanel.modules.plan import months
from tests.modules.expenses.conftest import add_tx, bank_account, category, committed, csrf
from tests.modules.plan.conftest import balance, role

BILL = {
    "label": "Car insurance",
    "amount": "480.00",
    "schedule": {"frequency": "yearly", "due_month": 3},
}
INSURER = "INSURER EXAMPLE SA"


async def _bill(client: httpx.AsyncClient, **over: Any) -> str:
    r = await client.post("/api/v1/rules/bills", headers=await csrf(client), json={**BILL, **over})
    assert r.status_code == 201, r.json()
    return str(r.json()["id"])


def _body(tx_id: uuid.UUID, cat: uuid.UUID, **over: Any) -> dict[str, Any]:
    return {
        "transaction_id": str(tx_id),
        "pattern": "insurer example",
        "category_ids": [str(cat)],
        "label": "Car insurance",
        "schedule": {"frequency": "yearly", "due_month": 3},
        **over,
    }


async def _link(client: httpx.AsyncClient, bill: str, body: dict[str, Any]) -> httpx.Response:
    return await client.post(
        f"/api/v1/rules/bills/{bill}/link", headers=await csrf(client), json=body
    )


async def _state(app: FastAPI, tx_id: uuid.UUID) -> tuple[Any, ...]:
    async with app.state.session_factory() as s:
        t = await s.get(BankTransaction, tx_id)
        assert t is not None
        return (t.classification, t.category_id, t.triage_source, t.rule_id)


async def _entry(
    app: FastAPI, household: Household, amount: str = "-487.30", day: date = date(2027, 3, 4)
) -> tuple[uuid.UUID, uuid.UUID]:
    """An insurer's payment and an expense category; returns (entry id, category id)."""
    async with committed(app) as s:
        a = await bank_account(household, s)
        cat = await category(s, household, "Insurance")
        row = await add_tx(s, a, amount, day, counterparty=INSURER)
        return row.id, cat


async def test_candidates_are_the_months_money_out_closest_amount_first(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    bill = await _bill(logged_in)
    async with committed(app) as s:
        a = await bank_account(household, s)
        for amount, day in (
            ("-96.40", date(2027, 3, 8)),
            ("-452.10", date(2027, 3, 20)),
            ("-487.30", date(2027, 3, 4)),
            ("500.00", date(2027, 3, 12)),
            ("-480.00", date(2027, 4, 3)),
        ):
            await add_tx(s, a, amount, day, counterparty=INSURER)
    r = await logged_in.get(f"/api/v1/rules/bills/{bill}/candidates", params={"month": "2027-03"})
    assert r.status_code == 200, r.json()
    assert [Decimal(i["amount"]) for i in r.json()] == [
        Decimal("-487.30"),
        Decimal("-452.10"),
        Decimal("-96.40"),
    ]


async def test_candidates_leave_out_what_is_no_bills_payment(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    bill = await _bill(logged_in)
    async with committed(app) as s:
        a = await bank_account(household, s)
        hidden = await bank_account(household, s, name="Hidden", uid="uid-2")
        hidden.in_expenses = False
        food = await category(s, household, "Food")
        power = await category(s, household, "Power")
        keep = await add_tx(s, a, "-470.00", date(2027, 3, 2))
        # Booked in February, counting in March: a candidate. Booked in March, counting in
        # April: not one.
        moved_in = await add_tx(
            s,
            a,
            "-475.00",
            date(2027, 2, 27),
            counts_in_month=date(2027, 3, 1),
            counts_in_source="manual",
        )
        await add_tx(
            s,
            a,
            "-478.00",
            date(2027, 3, 30),
            counts_in_month=date(2027, 4, 1),
            counts_in_source="manual",
        )
        await add_tx(s, a, "-480.00", date(2027, 3, 3), status="pending")
        await add_tx(s, hidden, "-480.00", date(2027, 3, 3))
        await add_tx(
            s, a, "-480.00", date(2027, 3, 5), classification="transfer", triage_source="manual"
        )
        await add_tx(
            s, a, "-480.00", date(2027, 3, 6), classification="excluded", triage_source="manual"
        )
        sorted_by_hand = await add_tx(
            s,
            a,
            "-495.00",
            date(2027, 3, 7),
            classification="categorised",
            category_id=food,
            triage_source="manual",
        )
        await add_tx(s, a, "-481.00", date(2027, 3, 9), counterparty="VOLT CO")
        await rules.create_rule(
            s,
            household.id,
            household.id,
            RuleIn(pattern="volt co", action="categorise", category_ids=[power], is_recurring=True),
        )
    r = await logged_in.get(f"/api/v1/rules/bills/{bill}/candidates", params={"month": "2027-03"})
    assert [i["id"] for i in r.json()] == [str(moved_in.id), str(keep.id), str(sorted_by_hand.id)]


async def test_candidates_need_an_unlinked_bill_and_a_month(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    bill = await _bill(logged_in)
    async with committed(app) as s:
        food = await category(s, household, "Food")
        rule, _ = await rules.create_rule(
            s,
            household.id,
            household.id,
            RuleIn(pattern="corner grocer", action="categorise", category_ids=[food]),
        )
    for target in (uuid.uuid4(), rule.id):
        r = await logged_in.get(
            f"/api/v1/rules/bills/{target}/candidates", params={"month": "2027-03"}
        )
        assert r.status_code == 404
    r = await logged_in.get(f"/api/v1/rules/bills/{bill}/candidates", params={"month": "2027-3"})
    assert r.status_code == 422


async def test_linking_makes_the_bill_a_rule_and_categorises_the_entry(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    bill = await _bill(logged_in)
    tx_id, cat = await _entry(app, household)
    r = await _link(logged_in, bill, _body(tx_id, cat))
    assert r.status_code == 200, r.json()
    saved = r.json()["saved"]["rule"]
    assert saved["id"] == bill and saved["pattern"] == "insurer example"
    assert saved["label"] == "Car insurance" and saved["is_recurring"] is True
    assert saved["schedule"] == {"frequency": "yearly", "due_month": 3, "months": None}
    assert saved["category_ids"] == [str(cat)]
    assert await _state(app, tx_id) == ("categorised", cat, "rule", uuid.UUID(bill))
    assert (await logged_in.get("/api/v1/rules/bills")).json() == []
    async with committed(app) as s:
        account = (await s.execute(select(Account))).scalar_one()
        later = await add_tx(s, account, "-492.00", date(2028, 3, 3), counterparty=INSURER)
        await rules.apply_rules(s, household.id, ids=[later.id])
        assert (later.classification, later.rule_id) == ("categorised", uuid.UUID(bill))
        (bill_now,) = await service.recurring_expectations(s, household.id, date(2027, 3, 1))
        assert bill_now.planned is False and bill_now.settled == Decimal("487.30")
        (next_year,) = await service.recurring_expectations(s, household.id, date(2028, 3, 1))
        assert (next_year.planned, next_year.basis) == (False, "last_payment")
        assert next_year.estimate == Decimal("487.30")
        logged = (
            await s.execute(select(AuditLog).where(AuditLog.action == "rule.bill_linked"))
        ).scalar_one()
        assert logged.target_id == bill


async def test_linking_overrides_a_manual_choice_on_the_chosen_entry(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    bill = await _bill(logged_in)
    async with committed(app) as s:
        a = await bank_account(household, s)
        cat = await category(s, household, "Insurance")
        food = await category(s, household, "Food")
        row = await add_tx(
            s,
            a,
            "-487.30",
            date(2027, 3, 4),
            counterparty=INSURER,
            classification="categorised",
            category_id=food,
            triage_source="manual",
        )
        # A hand-sorted one the person didn't pick stays theirs.
        other = await add_tx(
            s,
            a,
            "-470.00",
            date(2026, 3, 4),
            counterparty=INSURER,
            classification="categorised",
            category_id=food,
            triage_source="manual",
        )
    r = await _link(logged_in, bill, _body(row.id, cat))
    assert r.status_code == 200, r.json()
    assert await _state(app, row.id) == ("categorised", cat, "rule", uuid.UUID(bill))
    assert await _state(app, other.id) == ("categorised", food, "manual", None)
    (entry,) = r.json()["undo"]["entries"]
    assert entry["id"] == str(row.id)
    assert (entry["classification"], entry["category_id"], entry["triage_source"]) == (
        "categorised",
        str(food),
        "manual",
    )


async def test_linking_into_the_rule_that_already_categorised_the_entry_merges(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    bill = await _bill(logged_in)
    tx_id, cat = await _entry(app, household)
    async with committed(app) as s:
        rule, _ = await rules.create_rule(
            s,
            household.id,
            household.id,
            RuleIn(pattern="insurer example", action="categorise", category_ids=[cat]),
        )
    assert (await _state(app, tx_id))[3] == rule.id
    r = await _link(logged_in, bill, _body(tx_id, cat, rule_id=str(rule.id)))
    assert r.status_code == 200, r.json()
    saved = r.json()["saved"]["rule"]
    assert saved["id"] == str(rule.id) and saved["is_recurring"] is True
    assert saved["label"] == "Car insurance"
    assert saved["schedule"] == {"frequency": "yearly", "due_month": 3, "months": None}
    undo = r.json()["undo"]
    assert undo["bill"]["id"] == bill and undo["bill"]["pattern"] is None
    merged = undo["merged_into"]
    assert merged["id"] == str(rule.id) and merged["pattern"] == "insurer example"
    assert (merged["is_recurring"], merged["label"]) == (False, None)
    assert merged["category_ids"] == [str(cat)]
    assert await _state(app, tx_id) == ("categorised", cat, "rule", rule.id)
    async with committed(app) as s:
        assert await s.get(CategorisationRule, uuid.UUID(bill)) is None
        (only,) = await service.recurring_expectations(s, household.id, date(2027, 3, 1))
        assert only.rule_id == rule.id
    assert (await logged_in.get("/api/v1/rules/bills")).json() == []


async def test_linking_into_another_recurring_bill_is_refused(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    bill = await _bill(logged_in)
    tx_id, cat = await _entry(app, household)
    async with committed(app) as s:
        named, _ = await rules.create_rule(
            s,
            household.id,
            household.id,
            RuleIn(
                pattern="insurer example",
                action="categorise",
                category_ids=[cat],
                is_recurring=True,
                label="Home cover",
            ),
        )
    r = await _link(logged_in, bill, _body(tx_id, cat, rule_id=str(named.id)))
    assert r.status_code == 409
    assert r.json()["detail"] == "Already the recurring bill Home cover"
    async with committed(app) as s:
        await rules.update_rule(s, household.id, household.id, named.id, RulePatch(label=None))
    r = await _link(logged_in, bill, _body(tx_id, cat, rule_id=str(named.id)))
    assert r.json()["detail"] == "Already the recurring bill insurer example"
    assert len((await logged_in.get("/api/v1/rules/bills")).json()) == 1


async def test_a_merge_target_must_be_the_entrys_own_rule(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    bill = await _bill(logged_in)
    other_bill = await _bill(logged_in, label="Quarterly tax")
    tx_id, cat = await _entry(app, household)
    async with committed(app) as s:
        unrelated, _ = await rules.create_rule(
            s,
            household.id,
            household.id,
            RuleIn(pattern="corner grocer", action="categorise", category_ids=[cat]),
        )
    for target in (unrelated.id, uuid.UUID(bill), uuid.UUID(other_bill), uuid.uuid4()):
        r = await _link(logged_in, bill, _body(tx_id, cat, rule_id=str(target)))
        assert r.status_code == 422, (target, r.json())
    assert len((await logged_in.get("/api/v1/rules/bills")).json()) == 2


async def test_a_merge_target_must_categorise(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    bill = await _bill(logged_in)
    tx_id, cat = await _entry(app, household)
    async with committed(app) as s:
        excluding, _ = await rules.create_rule(
            s,
            household.id,
            household.id,
            RuleIn(pattern="insurer example", action="exclude"),
        )
    assert (await _state(app, tx_id))[3] == excluding.id
    r = await _link(logged_in, bill, _body(tx_id, cat, rule_id=str(excluding.id)))
    assert r.status_code == 422


async def test_linking_needs_one_category(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    bill = await _bill(logged_in)
    tx_id, cat = await _entry(app, household)
    async with committed(app) as s:
        other = await category(s, household, "Car")
    for ids in ([], [str(cat), str(other)]):
        r = await _link(logged_in, bill, _body(tx_id, cat, category_ids=ids))
        assert r.status_code == 422


@pytest.mark.parametrize(
    "fields", [{"amount": "487.30"}, {"status": "pending"}], ids=["money in", "pending"]
)
async def test_only_a_booked_payment_can_be_linked(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient, fields: dict[str, str]
) -> None:
    bill = await _bill(logged_in)
    async with committed(app) as s:
        a = await bank_account(household, s)
        cat = await category(s, household, "Insurance")
        row = await add_tx(
            s,
            a,
            fields.get("amount", "-487.30"),
            date(2027, 3, 4),
            counterparty=INSURER,
            status=fields.get("status", "booked"),
        )
    r = await _link(logged_in, bill, _body(row.id, cat))
    assert r.status_code == 422
    assert len((await logged_in.get("/api/v1/rules/bills")).json()) == 1


async def test_linking_needs_this_households_bill_and_entry(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    bill = await _bill(logged_in)
    tx_id, cat = await _entry(app, household)
    assert (await _link(logged_in, str(uuid.uuid4()), _body(tx_id, cat))).status_code == 404
    assert (await _link(logged_in, bill, _body(uuid.uuid4(), cat))).status_code == 404
    async with committed(app) as s:
        rule, _ = await rules.create_rule(
            s,
            household.id,
            household.id,
            RuleIn(pattern="corner grocer", action="categorise", category_ids=[cat]),
        )
    # A rule with a pattern is no bill to link.
    assert (await _link(logged_in, str(rule.id), _body(tx_id, cat))).status_code == 404


async def test_a_taken_pattern_is_a_conflict(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    bill = await _bill(logged_in)
    tx_id, cat = await _entry(app, household)
    async with committed(app) as s:
        await rules.create_rule(
            s,
            household.id,
            household.id,
            RuleIn(pattern="insurer example", action="categorise", category_ids=[cat], apply=False),
        )
    r = await _link(logged_in, bill, _body(tx_id, cat))
    assert r.status_code == 409
    (still,) = (await logged_in.get("/api/v1/rules/bills")).json()
    assert still["id"] == bill
    assert await _state(app, tx_id) == (None, None, None, None)


async def test_linking_works_on_a_confirmed_plan_and_keeps_its_frozen_bills(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    this = months.of(date.today())
    async with committed(app) as s:
        joint = await bank_account(household, s, name="Joint")
        saving = await bank_account(household, s, name="Saving", uid="u2")
        await balance(s, joint, "1500")
        await role(s, household, joint, "everyday", buffer="100")
        await role(s, household, saving, "savings", share="100")
        cat = await category(s, household, "Insurance")
    bill = await _bill(logged_in, schedule={"frequency": "yearly", "due_month": this.month})
    h = await csrf(logged_in)
    text = months.text(this)
    confirmed = await logged_in.post(
        f"/api/v1/plan/{text}/confirm", headers=h, json={"acknowledge_open_previous": True}
    )
    assert confirmed.status_code == 200, confirmed.json()
    frozen = confirmed.json()["bills"]
    assert [(b["planned"], b["label"]) for b in frozen] == [(True, "Car insurance")]
    async with committed(app) as s:
        joint = await s.get(Account, joint.id)
        assert joint is not None
        row = await add_tx(s, joint, "-487.30", this, counterparty=INSURER)
    r = await _link(
        logged_in,
        bill,
        _body(row.id, cat, schedule={"frequency": "yearly", "due_month": this.month}),
    )
    assert r.status_code == 200, r.json()
    view = (await logged_in.get(f"/api/v1/plan/{text}")).json()
    assert view["status"] == "planned"
    assert view["bills"] == frozen


async def test_link_returns_an_undo_snapshot(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    bill = await _bill(logged_in)
    async with committed(app) as s:
        a = await bank_account(household, s)
        cat = await category(s, household, "Insurance")
        chosen = await add_tx(s, a, "-487.30", date(2027, 3, 4), counterparty=INSURER)
        older = await add_tx(s, a, "-470.00", date(2026, 3, 4), counterparty=INSURER)
    r = await _link(logged_in, bill, _body(chosen.id, cat))
    assert r.status_code == 200, r.json()
    undo = r.json()["undo"]
    assert undo["merged_into"] is None
    assert undo["bill"] == {
        "id": bill,
        "pattern": None,
        "label": "Car insurance",
        "is_recurring": True,
        "enabled": True,
        "schedule": {"frequency": "yearly", "due_month": 3, "months": None},
        "category_ids": [],
        "month_shift": {"months_earlier": 0, "next_month_from_day": None},
        "amount": None,
        "planned_amount": undo["bill"]["planned_amount"],
        "planned_currency": household.base_currency,
    }
    assert Decimal(undo["bill"]["planned_amount"]) == Decimal("480")
    unsorted = {
        "classification": None,
        "category_id": None,
        "triage_source": None,
        "rule_id": None,
        "suggested_rule_id": None,
        "transfer_peer_id": None,
        "counts_in_month": None,
        "counts_in_source": None,
    }
    # Each entry once, as it was before the link: the chosen one was sorted by the rule's
    # apply first, then written again; its first state is the one undo needs.
    assert sorted(undo["entries"], key=lambda e: e["id"]) == sorted(
        [{"id": str(chosen.id), **unsorted}, {"id": str(older.id), **unsorted}],
        key=lambda e: e["id"],
    )
    assert await _state(app, older.id) == ("categorised", cat, "rule", uuid.UUID(bill))
    assert r.json()["saved"]["applied"] >= 1


async def test_too_many_changed_entries_offer_no_undo(
    app: FastAPI,
    household: Household,
    logged_in: httpx.AsyncClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(linking, "UNDO_ENTRIES", 2)
    bill = await _bill(logged_in)
    async with committed(app) as s:
        a = await bank_account(household, s)
        cat = await category(s, household, "Insurance")
        chosen = await add_tx(s, a, "-487.30", date(2027, 3, 4), counterparty=INSURER)
        for year in (2024, 2025, 2026):
            await add_tx(s, a, "-470.00", date(year, 3, 4), counterparty=INSURER)
    r = await _link(logged_in, bill, _body(chosen.id, cat))
    assert r.status_code == 200, r.json()
    assert r.json()["undo"] is None


async def test_merging_into_a_disabled_rule_turns_it_on(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    bill = await _bill(logged_in)
    tx_id, cat = await _entry(app, household)
    async with committed(app) as s:
        rule, _ = await rules.create_rule(
            s,
            household.id,
            household.id,
            RuleIn(pattern="insurer example", action="categorise", category_ids=[cat]),
        )
        await rules.update_rule(
            s, household.id, household.id, rule.id, RulePatch(enabled=False, apply=False)
        )
    r = await _link(logged_in, bill, _body(tx_id, cat, rule_id=str(rule.id)))
    assert r.status_code == 200, r.json()
    assert r.json()["saved"]["rule"]["enabled"] is True
    assert r.json()["undo"]["merged_into"]["enabled"] is False
    assert r.json()["undo"]["bill"]["enabled"] is True
    async with committed(app) as s:
        (only,) = await service.recurring_expectations(s, household.id, date(2027, 3, 1))
        assert only.rule_id == rule.id


async def test_the_pattern_must_match_the_payment(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    bill = await _bill(logged_in)
    tx_id, cat = await _entry(app, household)
    r = await _link(logged_in, bill, _body(tx_id, cat, pattern="corner grocer"))
    assert r.status_code == 422
    assert r.json()["detail"] == "The pattern doesn't match this payment"
    (still,) = (await logged_in.get("/api/v1/rules/bills")).json()
    assert still["id"] == bill
    assert await _state(app, tx_id) == (None, None, None, None)


@pytest.mark.parametrize("classification", ["transfer", "excluded"])
async def test_a_transfer_or_an_excluded_entry_cannot_be_linked(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient, classification: str
) -> None:
    bill = await _bill(logged_in)
    async with committed(app) as s:
        a = await bank_account(household, s)
        cat = await category(s, household, "Insurance")
        row = await add_tx(
            s,
            a,
            "-487.30",
            date(2027, 3, 4),
            counterparty=INSURER,
            classification=classification,
            triage_source="manual",
        )
    r = await _link(logged_in, bill, _body(row.id, cat))
    assert r.status_code == 422
    assert len((await logged_in.get("/api/v1/rules/bills")).json()) == 1
    assert await _state(app, row.id) == (classification, None, "manual", None)


async def _unlink(client: httpx.AsyncClient, undo: dict[str, Any]) -> httpx.Response:
    return await client.post("/api/v1/rules/bills/unlink", headers=await csrf(client), json=undo)


async def _months(app: FastAPI, tx_id: uuid.UUID) -> tuple[Any, ...]:
    async with app.state.session_factory() as s:
        t = await s.get(BankTransaction, tx_id)
        assert t is not None
        return (t.counts_in_month, t.counts_in_source, t.suggested_rule_id, t.transfer_peer_id)


async def test_undo_puts_the_bill_and_the_entry_back(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    bill = await _bill(logged_in)
    before = (await logged_in.get("/api/v1/rules/bills")).json()
    async with committed(app) as s:
        a = await bank_account(household, s)
        cat = await category(s, household, "Insurance")
        food = await category(s, household, "Food")
        chosen = await add_tx(
            s,
            a,
            "-487.30",
            date(2027, 3, 4),
            counterparty=INSURER,
            classification="categorised",
            category_id=food,
            triage_source="manual",
            counts_in_month=date(2027, 2, 1),
            counts_in_source="manual",
        )
        older = await add_tx(s, a, "-470.00", date(2026, 3, 4), counterparty=INSURER)
    r = await _link(logged_in, bill, _body(chosen.id, cat, month_shift={"months_earlier": 1}))
    assert r.status_code == 200, r.json()
    assert await _months(app, older.id) == (date(2026, 2, 1), "rule", None, None)
    undo = r.json()["undo"]

    r = await _unlink(logged_in, undo)
    assert r.status_code == 204, r.text
    assert (await logged_in.get("/api/v1/rules/bills")).json() == before
    assert await _state(app, chosen.id) == ("categorised", food, "manual", None)
    assert await _months(app, chosen.id) == (date(2027, 2, 1), "manual", None, None)
    assert await _state(app, older.id) == (None, None, None, None)
    assert await _months(app, older.id) == (None, None, None, None)
    assert all(
        rule["pattern"] != "insurer example"
        for rule in (await logged_in.get("/api/v1/rules")).json()
    )
    async with committed(app) as s:
        row = await s.get(CategorisationRule, uuid.UUID(bill))
        assert row is not None
        assert (row.pattern, row.months_earlier, row.next_month_from_day) == (None, 0, None)
        assert await rules.rule_snapshot(s, row) == RuleSnapshot.model_validate(undo["bill"])
        (bill_now,) = await service.recurring_expectations(s, household.id, date(2027, 3, 1))
        assert (bill_now.rule_id, bill_now.planned, bill_now.settled) == (
            uuid.UUID(bill),
            True,
            None,
        )
        logged = (
            await s.execute(select(AuditLog).where(AuditLog.action == "rule.bill_unlinked"))
        ).scalar_one()
        assert logged.target_id == bill
        assert logged.metadata_ == {"rule_id": bill, "merged": False, "entries": 2}


async def test_undo_twice_finds_no_bill_and_writes_nothing(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    bill = await _bill(logged_in)
    tx_id, cat = await _entry(app, household)
    undo = (await _link(logged_in, bill, _body(tx_id, cat))).json()["undo"]
    assert (await _unlink(logged_in, undo)).status_code == 204
    # Sorted by hand since: a second undo must leave it alone.
    async with committed(app) as s:
        row = await s.get(BankTransaction, tx_id)
        assert row is not None
        row.classification, row.category_id, row.triage_source = "categorised", cat, "manual"
    r = await _unlink(logged_in, undo)
    assert r.status_code == 404
    assert r.json()["detail"] == "Bill not found"
    assert await _state(app, tx_id) == ("categorised", cat, "manual", None)


async def test_undo_of_a_merge_restores_the_rule_and_the_bill(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    bill = await _bill(logged_in)
    async with committed(app) as s:
        a = await bank_account(household, s)
        cat = await category(s, household, "Insurance")
        car = await category(s, household, "Car")
        chosen = await add_tx(s, a, "-487.30", date(2027, 3, 4), counterparty=INSURER)
        late = await add_tx(s, a, "-470.00", date(2026, 3, 28), counterparty=INSURER)
        rule, _ = await rules.create_rule(
            s,
            household.id,
            household.id,
            RuleIn(
                pattern="insurer",
                action="categorise",
                category_ids=[cat],
                month_shift=MonthShift(next_month_from_day=25),
            ),
        )
        await rules.update_rule(
            s, household.id, household.id, rule.id, RulePatch(enabled=False, apply=False)
        )
    assert await _months(app, late.id) == (date(2026, 4, 1), "rule", None, None)
    rules_before = (await logged_in.get("/api/v1/rules")).json()
    bills_before = (await logged_in.get("/api/v1/rules/bills")).json()
    r = await _link(
        logged_in,
        bill,
        _body(
            chosen.id,
            car,
            rule_id=str(rule.id),
            pattern="insurer example",
            month_shift={"months_earlier": 1},
        ),
    )
    assert r.status_code == 200, r.json()
    assert await _state(app, late.id) == ("categorised", car, "rule", rule.id)
    assert await _months(app, late.id) == (date(2026, 2, 1), "rule", None, None)

    r = await _unlink(logged_in, r.json()["undo"])
    assert r.status_code == 204, r.text
    (after,) = (await logged_in.get("/api/v1/rules")).json()
    assert [after] == rules_before
    assert (after["label"], after["is_recurring"], after["enabled"]) == (None, False, False)
    assert after["schedule"] == {"frequency": "monthly", "due_month": None, "months": None}
    assert after["category_ids"] == [str(cat)]
    assert after["month_shift"] == {"months_earlier": 0, "next_month_from_day": 25}
    assert (await logged_in.get("/api/v1/rules/bills")).json() == bills_before
    assert bills_before[0]["id"] == bill
    assert await _state(app, chosen.id) == ("categorised", cat, "rule", rule.id)
    assert await _state(app, late.id) == ("categorised", cat, "rule", rule.id)
    assert await _months(app, late.id) == (date(2026, 4, 1), "rule", None, None)
    assert await _months(app, chosen.id) == (None, None, None, None)
    async with committed(app) as s:
        logged = (
            await s.execute(select(AuditLog).where(AuditLog.action == "rule.bill_unlinked"))
        ).scalar_one()
        assert logged.metadata_["merged"] is True
        assert logged.metadata_["rule_id"] == str(rule.id)


async def test_undo_of_a_merge_whose_bill_is_back_is_a_conflict(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    bill = await _bill(logged_in)
    tx_id, cat = await _entry(app, household)
    async with committed(app) as s:
        rule, _ = await rules.create_rule(
            s,
            household.id,
            household.id,
            RuleIn(pattern="insurer example", action="categorise", category_ids=[cat]),
        )
    undo = (await _link(logged_in, bill, _body(tx_id, cat, rule_id=str(rule.id)))).json()["undo"]
    assert (await _unlink(logged_in, undo)).status_code == 204
    async with committed(app) as s:
        await rules.update_rule(s, household.id, household.id, rule.id, RulePatch(label="Kept"))
    r = await _unlink(logged_in, undo)
    assert r.status_code == 409
    (kept,) = (await logged_in.get("/api/v1/rules")).json()
    assert kept["label"] == "Kept"


async def test_undo_detaches_entries_sorted_after_the_link(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    bill = await _bill(logged_in)
    tx_id, cat = await _entry(app, household)
    r = await _link(logged_in, bill, _body(tx_id, cat, month_shift={"months_earlier": 1}))
    assert r.status_code == 200, r.json()
    async with committed(app) as s:
        account = (await s.execute(select(Account))).scalar_one()
        later = await add_tx(s, account, "-492.00", date(2028, 3, 3), counterparty=INSURER)
        await rules.apply_rules(s, household.id, ids=[later.id])
        await rules.refresh_rule_months(s, household.id, ids=[later.id])
    assert await _state(app, later.id) == ("categorised", cat, "rule", uuid.UUID(bill))
    assert await _months(app, later.id) == (date(2028, 2, 1), "rule", None, None)

    assert (await _unlink(logged_in, r.json()["undo"])).status_code == 204
    # It keeps its category and its month, now as the person's own choice.
    assert await _state(app, later.id) == ("categorised", cat, "manual", None)
    assert await _months(app, later.id) == (date(2028, 2, 1), "manual", None, None)
    assert await _state(app, tx_id) == (None, None, None, None)
    (still,) = (await logged_in.get("/api/v1/rules/bills")).json()
    assert still["id"] == bill
    async with committed(app) as s:
        (bill_now,) = await service.recurring_expectations(s, household.id, date(2028, 3, 1))
        assert (bill_now.planned, bill_now.basis, bill_now.settled) == (True, "entered", None)


async def test_undo_refuses_another_households_ids(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    bill = await _bill(logged_in)
    tx_id, cat = await _entry(app, household)
    undo = (await _link(logged_in, bill, _body(tx_id, cat))).json()["undo"]
    async with committed(app) as s:
        rule, _ = await rules.create_rule(
            s,
            household.id,
            household.id,
            RuleIn(pattern="corner grocer", action="categorise", category_ids=[cat]),
        )
    # The household is a singleton, so another household is one whose id is not ours: from
    # there, our linked bill and our rule belong to someone else. A merge's undo looks the rule
    # up before the bill, so `stray` stops at the rule: the branch where the rule is found and
    # the bill's id is another household's would need a second household, and is not covered.
    merge = {**undo, "merged_into": {**undo["bill"], "id": str(rule.id), "pattern": "x"}}
    stray = {
        **undo,
        "bill": {**undo["bill"], "id": str(rule.id)},
        "merged_into": {**undo["bill"], "id": str(uuid.uuid4()), "pattern": "x"},
    }
    for bad in (undo, merge, stray):
        async with app.state.session_factory() as s:
            with pytest.raises(NotFound):
                await linking.unlink(
                    s, uuid.uuid4(), household.id, BillLinkUndo.model_validate(bad)
                )
    # Over HTTP: an id nobody has, a merge into a rule nobody has, an unknown category.
    unknown_entry = {
        **undo["entries"][0],
        "classification": "categorised",
        "category_id": str(uuid.uuid4()),
        "triage_source": "manual",
    }
    for bad in (
        {**undo, "bill": {**undo["bill"], "id": str(uuid.uuid4())}},
        {**undo, "merged_into": {**undo["bill"], "id": str(uuid.uuid4()), "pattern": "x"}},
        {**undo, "entries": [unknown_entry]},
    ):
        r = await _unlink(logged_in, bad)
        assert r.status_code == 404, (bad, r.json())
    # Nothing was written: the bill is still linked and the entry still its.
    assert await _state(app, tx_id) == ("categorised", cat, "rule", uuid.UUID(bill))
    assert (await logged_in.get("/api/v1/rules/bills")).json() == []


async def test_undo_puts_back_an_adopted_entry(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    bill = await _bill(logged_in)
    async with committed(app) as s:
        a = await bank_account(household, s)
        cat = await category(s, household, "Insurance")
        chosen = await add_tx(s, a, "-487.30", date(2027, 3, 4), counterparty=INSURER)
        # Sorted by hand into the rule's own category: the month shift lets the rule adopt it.
        adopted = await add_tx(
            s,
            a,
            "-470.00",
            date(2026, 3, 4),
            counterparty=INSURER,
            classification="categorised",
            category_id=cat,
            triage_source="manual",
        )
    r = await _link(
        logged_in,
        bill,
        _body(chosen.id, cat, month_shift={"months_earlier": 1}, adopt_ids=[str(adopted.id)]),
    )
    assert r.status_code == 200, r.json()
    assert await _state(app, adopted.id) == ("categorised", cat, "rule", uuid.UUID(bill))
    assert await _months(app, adopted.id) == (date(2026, 2, 1), "rule", None, None)

    assert (await _unlink(logged_in, r.json()["undo"])).status_code == 204
    assert await _state(app, adopted.id) == ("categorised", cat, "manual", None)
    assert await _months(app, adopted.id) == (None, None, None, None)


async def test_undo_refuses_a_label_too_long(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    bill = await _bill(logged_in)
    tx_id, cat = await _entry(app, household)
    undo = (await _link(logged_in, bill, _body(tx_id, cat))).json()["undo"]
    r = await _unlink(logged_in, {**undo, "bill": {**undo["bill"], "label": "x" * 81}})
    assert r.status_code == 422
    assert await _state(app, tx_id) == ("categorised", cat, "rule", uuid.UUID(bill))


async def test_undo_refuses_a_schedule_on_a_rule_that_is_no_bill(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    bill = await _bill(logged_in)
    tx_id, cat = await _entry(app, household)
    async with committed(app) as s:
        rule, _ = await rules.create_rule(
            s,
            household.id,
            household.id,
            RuleIn(pattern="insurer example", action="categorise", category_ids=[cat]),
        )
    undo = (await _link(logged_in, bill, _body(tx_id, cat, rule_id=str(rule.id)))).json()["undo"]
    forged = {
        **undo,
        "merged_into": {
            **undo["merged_into"],
            "schedule": {"frequency": "yearly", "due_month": 3},
        },
    }
    r = await _unlink(logged_in, forged)
    assert r.status_code == 422
    (still,) = (await logged_in.get("/api/v1/rules")).json()
    assert (still["is_recurring"], still["label"]) == (True, "Car insurance")


async def test_undo_of_a_link_needs_a_linked_bill(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    bill = await _bill(logged_in)
    tx_id, cat = await _entry(app, household)
    undo = (await _link(logged_in, bill, _body(tx_id, cat))).json()["undo"]
    async with committed(app) as s:
        food = await category(s, household, "Food")
        ordinary, _ = await rules.create_rule(
            s,
            household.id,
            household.id,
            RuleIn(pattern="corner grocer", action="categorise", category_ids=[food]),
        )
    before = (await logged_in.get("/api/v1/rules")).json()
    r = await _unlink(logged_in, {**undo, "bill": {**undo["bill"], "id": str(ordinary.id)}})
    assert r.status_code == 404
    assert r.json()["detail"] == "Bill not found"
    assert (await logged_in.get("/api/v1/rules")).json() == before


async def test_a_payment_another_recurring_bill_sorted_is_refused_without_a_merge(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    bill = await _bill(logged_in)
    tx_id, cat = await _entry(app, household)
    async with committed(app) as s:
        await rules.create_rule(
            s,
            household.id,
            household.id,
            RuleIn(
                pattern="insurer",
                action="categorise",
                category_ids=[cat],
                is_recurring=True,
                label="Home cover",
            ),
        )
    r = await _link(logged_in, bill, _body(tx_id, cat))
    assert r.status_code == 409
    assert r.json()["detail"] == "Already the recurring bill Home cover"
    assert len((await logged_in.get("/api/v1/rules/bills")).json()) == 1


async def test_a_payment_a_rule_sorted_links_only_into_that_rule(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    bill = await _bill(logged_in)
    tx_id, cat = await _entry(app, household)
    async with committed(app) as s:
        rule, _ = await rules.create_rule(
            s,
            household.id,
            household.id,
            RuleIn(pattern="insurer", action="categorise", category_ids=[cat]),
        )
    r = await _link(logged_in, bill, _body(tx_id, cat))
    assert r.status_code == 422
    assert r.json()["detail"] == "This payment is categorised by a rule: link it into that rule"
    assert await _state(app, tx_id) == ("categorised", cat, "rule", rule.id)
    assert len((await logged_in.get("/api/v1/rules/bills")).json()) == 1


async def test_a_merge_drops_the_rules_exact_amount_until_undone(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    bill = await _bill(logged_in)
    tx_id, cat = await _entry(app, household)
    async with committed(app) as s:
        rule, _ = await rules.create_rule(
            s,
            household.id,
            household.id,
            RuleIn(
                pattern="insurer example",
                action="categorise",
                category_ids=[cat],
                amount={"value": "-487.30", "currency": household.base_currency},
            ),
        )
    assert (await _state(app, tx_id))[3] == rule.id
    r = await _link(logged_in, bill, _body(tx_id, cat, rule_id=str(rule.id)))
    assert r.status_code == 200, r.json()
    assert r.json()["saved"]["rule"]["amount"] is None
    (merged,) = (await logged_in.get("/api/v1/rules")).json()
    assert merged["amount"] is None

    assert (await _unlink(logged_in, r.json()["undo"])).status_code == 204
    (back,) = (await logged_in.get("/api/v1/rules")).json()
    assert Decimal(back["amount"]["value"]) == Decimal("-487.30")
    assert back["amount"]["currency"] == household.base_currency


async def test_a_merge_keeps_the_bills_planned_amount_until_undone(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    bill = await _bill(logged_in)
    tx_id, cat = await _entry(app, household)
    async with committed(app) as s:
        rule, _ = await rules.create_rule(
            s,
            household.id,
            household.id,
            RuleIn(pattern="insurer example", action="categorise", category_ids=[cat]),
        )
    r = await _link(logged_in, bill, _body(tx_id, cat, rule_id=str(rule.id)))
    assert r.status_code == 200, r.json()
    async with committed(app) as s:
        # March 2026 is due and before the first payment: the bill's own amount stands.
        (before_paid,) = await service.recurring_expectations(s, household.id, date(2026, 3, 1))
        assert (before_paid.rule_id, before_paid.basis) == (rule.id, "entered")
        assert before_paid.estimate == Decimal("480.00")

    assert (await _unlink(logged_in, r.json()["undo"])).status_code == 204
    async with committed(app) as s:
        row = await s.get(CategorisationRule, rule.id)
        assert row is not None
        assert (row.planned_amount, row.planned_currency) == (None, None)


async def test_candidates_leave_out_a_trackers_own_account(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    """A tracker's own account takes no household category, so no bill's payment sits there,
    even while its spending counts in Expenses."""
    from finpanel.modules.trackers.models import Tracker

    bill = await _bill(logged_in)
    async with committed(app) as s:
        a = await bank_account(household, s)
        own = await bank_account(household, s, name="Cabin account", uid="uid-cabin")
        counted = await category(s, household, "Home")
        t = Tracker(household_id=household.id, name="Cabin build", kind="out")
        s.add(t)
        await s.flush()
        t.spending_counted_in = counted
        own.tracker_id = t.id
        own.in_expenses = False
        keep = await add_tx(s, a, "-470.00", date(2027, 3, 2))
        await add_tx(s, own, "-480.00", date(2027, 3, 3))
    r = await logged_in.get(f"/api/v1/rules/bills/{bill}/candidates", params={"month": "2027-03"})
    assert [i["id"] for i in r.json()] == [str(keep.id)]
