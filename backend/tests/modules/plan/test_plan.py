from __future__ import annotations

from datetime import date
from decimal import Decimal

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from finpanel.core.errors import Conflict
from finpanel.modules.banking import service as banking
from finpanel.modules.expenses import rules
from finpanel.modules.expenses.schemas import RuleAmount, RuleIn
from finpanel.modules.household.models import Household
from finpanel.modules.plan import accounts, service
from finpanel.modules.plan.errors import PreviousMonthOpen
from finpanel.modules.plan.schemas import LineIn, OneOffIn
from tests.modules.plan.conftest import (
    add_tx,
    balance,
    bank_account,
    category,
    ctx,
    manual_account,
    role,
)

D = Decimal
OCT = date(2026, 10, 1)
TODAY = ctx(date(2026, 10, 3))


async def _household_setup(household: Household, db: AsyncSession) -> dict[str, object]:
    """Joint (everyday, buffer 100, balance 3000); Saving 50%, Broker 25%, Crypto 25%;
    a salary averaging 2000 (not arrived in October) and a power bill averaging 60."""
    joint = await bank_account(household, db, name="Joint")
    saving = await bank_account(household, db, name="Saving", uid="u2")
    broker = await bank_account(household, db, name="Broker", uid="u3")
    crypto = await manual_account(household, db, name="Crypto")
    await balance(db, joint, "3000")
    await role(db, household, joint, "everyday", buffer="100")
    await role(db, household, saving, "savings", share="50")
    await role(db, household, broker, "investing", share="25")
    await role(db, household, crypto, "investing", share="25", match_text="crypto x")
    pay = await category(db, household, "Pay", kind="income")
    power = await category(db, household, "Power")
    for m in (7, 8, 9):
        await add_tx(
            db, joint, "2000", date(2026, m, 1), counterparty="ACME PAYROLL", remittance="W"
        )
        await add_tx(db, joint, "-60", date(2026, m, 10), counterparty="VOLT CO", remittance="B")
    for pattern, cat in (("acme payroll", pay), ("volt co", power)):
        await rules.create_rule(
            db,
            household.id,
            household.id,
            RuleIn(pattern=pattern, action="categorise", category_ids=[cat], is_recurring=True),
        )
    return {"joint": joint, "saving": saving, "crypto": crypto, "pay": pay, "power": power}


async def test_waiting_counts_the_expected_income_and_previews_the_split(
    household: Household, db: AsyncSession
) -> None:
    await _household_setup(household, db)
    view = await service.get_plan(db, household.id, OCT, TODAY)
    assert view.status == "waiting" and view.plannable and view.configured
    b = view.breakdown
    # 3000 - 60 bill - 100 buffer + 2000 expected
    assert (b.everyday_total, b.bills_to_come, b.buffers_total, b.incomes_expected) == (
        D("3000"),
        D("60.00"),
        D("100"),
        D("2000.00"),
    )
    assert b.available == D("4840.00")
    # Savings first, then investing by name: Saving 50%, Broker 25%, Crypto 25%.
    assert [(t.display_name, t.amount) for t in view.transfers] == [
        ("Saving", D("2420.00")),
        ("Broker", D("1210.00")),
        ("Crypto", D("1210.00")),
    ]
    assert all(t.id is None and t.state == "todo" for t in view.transfers)


async def test_ready_once_income_arrives_and_paid_or_unticked_bills_drop_out(
    household: Household, db: AsyncSession
) -> None:
    s = await _household_setup(household, db)
    await add_tx(
        db, s["joint"], "2000", date(2026, 10, 1), counterparty="ACME PAYROLL", remittance="W"
    )
    await rules.apply_rules(db, household.id)
    await balance(db, s["joint"], "5000")
    view = await service.get_plan(db, household.id, OCT, TODAY)
    assert view.status == "ready" and view.breakdown.incomes_expected == D("0")
    assert view.breakdown.available == D("4840.00")  # 5000 - 60 - 100
    await service.set_line(
        db, household.id, household.id, OCT, view.bills[0].rule_id, LineIn(amount=D("75")), TODAY
    )
    assert (await service.get_plan(db, household.id, OCT, TODAY)).breakdown.bills_to_come == D("75")
    await service.set_line(
        db, household.id, household.id, OCT, view.bills[0].rule_id, LineIn(included=False), TODAY
    )
    assert (await service.get_plan(db, household.id, OCT, TODAY)).breakdown.bills_to_come == D("0")
    await service.set_line(
        db, household.id, household.id, OCT, view.bills[0].rule_id, LineIn(), TODAY
    )  # back to the estimate
    await add_tx(db, s["joint"], "-61", date(2026, 10, 2), counterparty="VOLT CO", remittance="B")
    await rules.apply_rules(db, household.id)
    view = await service.get_plan(db, household.id, OCT, TODAY)
    assert view.bills[0].paid and view.breakdown.bills_to_come == D("0")


async def test_short_means_no_transfers(household: Household, db: AsyncSession) -> None:
    s = await _household_setup(household, db)
    await service.start_anyway(db, household.id, household.id, OCT, TODAY)
    await balance(db, s["joint"], "100")
    await service.add_one_off(
        db, household.id, household.id, OCT, OneOffIn(label="Car", amount=D("2040")), TODAY
    )
    view = await service.get_plan(db, household.id, OCT, TODAY)
    assert view.status == "ready"
    # 100 + 2000 still to arrive - 60 bill - 2040 one-off - 100 buffer
    assert view.breakdown.available == D("-100.00") and view.breakdown.short == D("100.00")
    assert view.transfers == []


async def test_start_anyway_keeps_counting_the_income_still_to_arrive(
    household: Household, db: AsyncSession
) -> None:
    s = await _household_setup(household, db)
    await service.start_anyway(db, household.id, household.id, OCT, TODAY)
    view = await service.get_plan(db, household.id, OCT, TODAY)
    assert view.status == "ready"
    # Still counted as an estimate: 3000 - 60 bill - 100 buffer + 2000 expected
    assert view.breakdown.incomes_expected == D("2000.00")
    assert view.breakdown.available == D("4840.00")
    (salary,) = view.incomes
    assert not salary.arrived and salary.counted_as_estimate
    # Once it arrives it is in the balance, no longer an estimate.
    await add_tx(
        db, s["joint"], "1950", date(2026, 10, 2), counterparty="ACME PAYROLL", remittance="W"
    )
    await rules.apply_rules(db, household.id)
    await balance(db, s["joint"], "4950")
    view = await service.get_plan(db, household.id, OCT, TODAY)
    (salary,) = view.incomes
    assert salary.arrived and not salary.counted_as_estimate
    assert view.breakdown.incomes_expected == D("0")
    assert view.breakdown.available == D("4790.00")  # 4950 - 60 - 100


async def test_a_confirmed_plan_keeps_its_estimate_and_shows_a_later_arrival(
    household: Household, db: AsyncSession
) -> None:
    s = await _household_setup(household, db)
    await service.start_anyway(db, household.id, household.id, OCT, TODAY)
    await service.confirm(
        db, household.id, household.id, OCT, TODAY, acknowledge_open_previous=True
    )
    before = await service.get_plan(db, household.id, OCT, TODAY)
    (salary,) = before.incomes
    assert salary.counted_as_estimate and not salary.arrived and salary.arrived_amount is None
    assert before.breakdown.incomes_expected == D("2000.00")
    await add_tx(
        db, s["joint"], "1950", date(2026, 10, 2), counterparty="ACME PAYROLL", remittance="W"
    )
    await rules.apply_rules(db, household.id)
    after = await service.get_plan(db, household.id, OCT, TODAY)
    (salary,) = after.incomes
    # The amount and how it was counted stay frozen; the arrival shows live.
    assert (salary.amount, salary.counted_as_estimate) == (D("2000.00"), True)
    assert salary.arrived and salary.arrived_amount == D("1950.00")
    assert after.breakdown == before.breakdown


async def test_a_plan_frozen_before_counted_as_estimate_still_reads(
    household: Household, db: AsyncSession
) -> None:
    await _household_setup(household, db)
    await service.start_anyway(db, household.id, household.id, OCT, TODAY)
    await service.confirm(
        db, household.id, household.id, OCT, TODAY, acknowledge_open_previous=True
    )
    plan = await service.plan_row(db, household.id, OCT)
    assert plan is not None and plan.frozen is not None
    old = dict(plan.frozen)
    old["incomes"] = [
        {k: v for k, v in i.items() if k != "counted_as_estimate"} for i in old["incomes"]
    ]
    plan.frozen = old
    await db.flush()
    (salary,) = (await service.get_plan(db, household.id, OCT, TODAY)).incomes
    # In the breakdown's incomes_expected, and not arrived: counted as an estimate.
    assert salary.counted_as_estimate and not salary.arrived


async def test_an_everyday_account_without_a_balance_counts_as_zero(
    household: Household, db: AsyncSession
) -> None:
    joint = await bank_account(household, db, name="Joint")
    await role(db, household, joint, "everyday")
    view = await service.get_plan(db, household.id, OCT, TODAY)
    assert view.status == "ready" and view.breakdown.everyday_total == D("0")


async def test_confirm_refuses_until_everything_is_in_place(
    household: Household, db: AsyncSession
) -> None:
    with pytest.raises(Conflict):  # no everyday account
        await service.confirm(
            db, household.id, household.id, OCT, TODAY, acknowledge_open_previous=True
        )
    s = await _household_setup(household, db)
    with pytest.raises(Conflict):  # still waiting for the salary
        await service.confirm(
            db, household.id, household.id, OCT, TODAY, acknowledge_open_previous=True
        )
    await service.start_anyway(db, household.id, household.id, OCT, TODAY)
    await role_share(db, s["saving"], "40")
    with pytest.raises(Conflict):  # 40 + 25 + 25 = 90
        await service.confirm(
            db, household.id, household.id, OCT, TODAY, acknowledge_open_previous=True
        )
    with pytest.raises(Conflict):  # two months ahead is not plannable
        await service.confirm(
            db, household.id, household.id, date(2026, 12, 1), TODAY, acknowledge_open_previous=True
        )


async def test_the_soft_gate_names_last_month_until_acknowledged(
    household: Household, db: AsyncSession
) -> None:
    s = await _household_setup(household, db)  # September has entries and isn't closed
    await service.start_anyway(db, household.id, household.id, OCT, TODAY)
    with pytest.raises(PreviousMonthOpen):
        await service.confirm(
            db, household.id, household.id, OCT, TODAY, acknowledge_open_previous=False
        )
    await service.confirm(
        db, household.id, household.id, OCT, TODAY, acknowledge_open_previous=True
    )
    view = await service.get_plan(db, household.id, OCT, TODAY)
    assert view.status == "planned" and view.previous_open == "2026-09"
    assert all(t.id is not None for t in view.transfers)
    assert s  # setup used


async def test_planning_next_month_never_gates_on_this_one(
    household: Household, db: AsyncSession
) -> None:
    """October can't be closed before 1 November: planning November in October is not held
    up by it, however much October already holds."""
    s = await _household_setup(household, db)
    await add_tx(db, s["joint"], "-12", date(2026, 10, 2), counterparty="CAFE", remittance="C")
    nov = date(2026, 11, 1)
    view = await service.get_plan(db, household.id, nov, TODAY)
    assert view.plannable and view.previous_open is None
    await service.start_anyway(db, household.id, household.id, nov, TODAY)
    await service.confirm(  # no gate to acknowledge
        db, household.id, household.id, nov, TODAY, acknowledge_open_previous=False
    )
    assert (await service.get_plan(db, household.id, nov, TODAY)).status == "planned"
    # This month still names last month until it is closed.
    assert (await service.get_plan(db, household.id, OCT, TODAY)).previous_open == "2026-09"
    # Once November has begun, October is last month and open.
    assert await service.previous_open(db, household.id, nov, date(2026, 11, 1)) == "2026-10"


async def test_the_confirmed_plan_says_when_it_was_confirmed(
    household: Household, db: AsyncSession
) -> None:
    await _household_setup(household, db)
    await service.start_anyway(db, household.id, household.id, OCT, TODAY)
    assert (await service.get_plan(db, household.id, OCT, TODAY)).confirmed_at is None
    await service.confirm(
        db, household.id, household.id, OCT, TODAY, acknowledge_open_previous=True
    )
    plan = await service.plan_row(db, household.id, OCT)
    assert plan is not None and plan.confirmed_at is not None
    view = await service.get_plan(db, household.id, OCT, TODAY)
    assert view.confirmed_at == plan.confirmed_at
    await service.reopen(db, household.id, household.id, OCT, TODAY)
    assert (await service.get_plan(db, household.id, OCT, TODAY)).confirmed_at is None


async def test_confirmed_figures_stay_frozen(household: Household, db: AsyncSession) -> None:
    s = await _household_setup(household, db)
    await service.start_anyway(db, household.id, household.id, OCT, TODAY)
    await service.confirm(
        db, household.id, household.id, OCT, TODAY, acknowledge_open_previous=True
    )
    before = await service.get_plan(db, household.id, OCT, TODAY)
    await balance(db, s["joint"], "9999")
    await banking.archive_account(db, household.id, s["joint"].id, household.id)
    after = await service.get_plan(db, household.id, OCT, TODAY)
    assert after.breakdown == before.breakdown and after.balances == before.balances
    with pytest.raises(Conflict):  # a confirmed plan isn't edited in place
        await service.add_one_off(
            db, household.id, household.id, OCT, OneOffIn(label="Late", amount=D("1")), TODAY
        )


async def test_reopen_keeps_what_was_typed_and_is_refused_once_a_line_is_done(
    household: Household, db: AsyncSession
) -> None:
    await _household_setup(household, db)
    await service.start_anyway(db, household.id, household.id, OCT, TODAY)
    await service.add_one_off(
        db, household.id, household.id, OCT, OneOffIn(label="Dentist", amount=D("80")), TODAY
    )
    await service.confirm(
        db, household.id, household.id, OCT, TODAY, acknowledge_open_previous=True
    )
    plan = await service.plan_row(db, household.id, OCT)
    assert plan is not None
    first, *_ = await service.transfers_of(db, plan.id)
    first.state = "skipped"
    await db.flush()
    await service.reopen(db, household.id, household.id, OCT, TODAY)
    view = await service.get_plan(db, household.id, OCT, TODAY)
    assert view.status == "ready" and [o.label for o in view.one_offs] == ["Dentist"]
    await service.confirm(
        db, household.id, household.id, OCT, TODAY, acknowledge_open_previous=True
    )
    first, *_ = await service.transfers_of(db, plan.id)
    first.state = "manual"
    await db.flush()
    with pytest.raises(Conflict):
        await service.reopen(db, household.id, household.id, OCT, TODAY)


async def test_plannable_months_cross_the_year(household: Household, db: AsyncSession) -> None:
    joint = await bank_account(household, db, name="Joint")
    await role(db, household, joint, "everyday")
    eve = ctx(date(2026, 12, 31))
    assert (await service.get_plan(db, household.id, date(2026, 12, 1), eve)).plannable
    assert (await service.get_plan(db, household.id, date(2027, 1, 1), eve)).plannable
    assert not (await service.get_plan(db, household.id, date(2027, 2, 1), eve)).plannable
    assert not (await service.get_plan(db, household.id, date(2026, 11, 1), eve)).plannable
    # January's "last month" is December of the year before.
    await service.start_anyway(db, household.id, household.id, date(2026, 12, 1), eve)
    new_year = date(2027, 1, 2)
    assert await service.previous_open(db, household.id, date(2027, 1, 1), new_year) == "2026-12"
    # On New Year's Eve December hasn't ended, so planning January isn't held up by it.
    assert await service.previous_open(db, household.id, date(2027, 1, 1), eve.today) is None


async def test_an_account_in_another_currency_is_left_out(
    household: Household, db: AsyncSession
) -> None:
    joint = await bank_account(household, db, name="Joint")
    usd = await manual_account(household, db, name="Travel", currency="USD", amount="500")
    await role(db, household, joint, "everyday")
    await role(db, household, usd, "everyday")  # written behind the service's back
    view = await service.get_plan(db, household.id, OCT, TODAY)
    assert [b.display_name for b in view.balances] == ["Joint"]


async def role_share(db: AsyncSession, account: object, share: str) -> None:
    from sqlalchemy import select

    from finpanel.modules.plan.models import PlanAccount

    row = (
        await db.execute(select(PlanAccount).where(PlanAccount.account_id == account.id))
    ).scalar_one()  # type: ignore[attr-defined]
    row.share = Decimal(share)
    await db.flush()


async def test_a_destination_at_zero_percent_gets_no_checklist_line(
    household: Household, db: AsyncSession
) -> None:
    joint = await bank_account(household, db, name="Joint")
    saving = await bank_account(household, db, name="Saving", uid="u2")
    idle = await bank_account(household, db, name="Idle", uid="u3")
    await balance(db, joint, "1000")
    await role(db, household, joint, "everyday")
    await role(db, household, saving, "savings", share="100")
    await role(db, household, idle, "savings", share="0")
    await service.confirm(
        db, household.id, household.id, OCT, TODAY, acknowledge_open_previous=True
    )
    plan = await service.plan_row(db, household.id, OCT)
    assert plan is not None
    lines = await service.transfers_of(db, plan.id)
    assert [t.account_id for t in lines] == [saving.id]
    lines[0].state = "skipped"
    await db.flush()
    assert (await service.get_plan(db, household.id, OCT, TODAY)).status == "done"


async def test_plan_lines_carry_their_rules_amount_and_whether_it_is_named(
    household: Household, db: AsyncSession
) -> None:
    s = await _household_setup(household, db)
    films = await category(db, household, "Films")
    for amount, label in (("-9.99", None), ("-4.99", None), ("-12.99", "Family plan")):
        await add_tx(db, s["joint"], amount, date(2026, 9, 5), counterparty="STREAMLY")  # type: ignore[arg-type]
        await rules.create_rule(
            db,
            household.id,
            household.id,
            RuleIn(
                pattern="streamly",
                action="categorise",
                category_ids=[films],
                is_recurring=True,
                amount=RuleAmount(value=D(amount), currency="EUR"),
                label=label,
            ),
        )
    view = await service.get_plan(db, household.id, OCT, TODAY)
    got = {(b.label, b.named, b.rule_amount.value if b.rule_amount else None) for b in view.bills}
    assert got == {
        ("volt co", False, None),
        ("streamly", False, D("-9.99")),
        ("streamly", False, D("-4.99")),
        ("Family plan", True, D("-12.99")),
    }
    (income,) = view.incomes
    assert (income.named, income.rule_amount) == (False, None)
    listed = await accounts.settings(
        db, household.id, currency="EUR", rounding="none", today=date(2026, 10, 3)
    )
    assert {
        (e.label, e.named, e.rule_amount.value if e.rule_amount else None)
        for e in listed.expectations
        if e.kind == "bill"
    } == got
