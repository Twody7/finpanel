from __future__ import annotations

from datetime import date
from decimal import Decimal

from sqlalchemy.ext.asyncio import AsyncSession

from finpanel.modules.expenses import rules, service
from finpanel.modules.expenses.schemas import MonthShift, RuleAmount, RuleIn
from finpanel.modules.household.models import Household
from tests.modules.expenses.conftest import add_tx, bank_account, category

OCT = date(2026, 10, 1)


async def _rule(
    db: AsyncSession, household: Household, pattern: str, cat: object, **fields: object
) -> None:
    await rules.create_rule(
        db,
        household.id,
        household.id,
        RuleIn(
            pattern=pattern, action="categorise", category_ids=[cat], is_recurring=True, **fields
        ),
    )


async def test_an_income_estimate_averages_months_with_entries(
    household: Household, db: AsyncSession
) -> None:
    a = await bank_account(household, db)
    pay = await category(db, household, "Pay", kind="income")
    for day, amount in (
        (date(2026, 7, 3), "2000"),
        (date(2026, 8, 3), "2100"),
        (date(2026, 9, 3), "2200"),
    ):
        await add_tx(db, a, amount, day, counterparty="ACME PAYROLL", remittance="WAGES")
    await _rule(db, household, "acme payroll", pay)
    (e,) = await service.recurring_expectations(db, household.id, OCT)
    assert (e.kind, e.estimate, e.months, e.settled) == ("income", Decimal("2100.00"), 3, None)
    await add_tx(db, a, "2050", date(2026, 10, 2), counterparty="ACME PAYROLL", remittance="WAGES")
    await rules.apply_rules(db, household.id)
    (e,) = await service.recurring_expectations(db, household.id, OCT)
    assert e.settled == Decimal("2050.00")


async def test_an_early_salary_counts_as_arrived_for_the_month_it_counts_in(
    household: Household, db: AsyncSession
) -> None:
    a = await bank_account(household, db)
    pay = await category(db, household, "Pay", kind="income")
    await add_tx(db, a, "2000", date(2026, 9, 28), counterparty="ACME PAYROLL", remittance="W")
    await _rule(db, household, "acme payroll", pay, month_shift=MonthShift(next_month_from_day=25))
    (e,) = await service.recurring_expectations(db, household.id, OCT)
    assert e.settled == Decimal("2000.00")
    (sep,) = await service.recurring_expectations(db, household.id, date(2026, 9, 1))
    assert sep.settled is None


async def test_a_bill_is_paid_in_the_month_it_is_booked_and_estimates_six_months(
    household: Household, db: AsyncSession
) -> None:
    a = await bank_account(household, db)
    power = await category(db, household, "Power")
    # Eight months of history: only the six most recent count (Feb..Jul counts-in months).
    for m, amount in enumerate(("-10", "-10", "-60", "-60", "-60", "-60", "-60", "-60"), start=1):
        await add_tx(db, a, amount, date(2026, m + 2, 5), counterparty="VOLT CO", remittance="B")
    await _rule(db, household, "volt co", power, month_shift=MonthShift(months_earlier=2))
    (e,) = await service.recurring_expectations(db, household.id, OCT)
    # Booked Mar..Oct, counting two months earlier: Jan..Aug. Before October: all eight;
    # the six latest (Mar..Aug) are 60 each.
    assert (e.kind, e.estimate, e.months) == ("bill", Decimal("60.00"), 6)
    # The October booking counts in August, but the money left in October: paid.
    assert e.settled == Decimal("60.00")


async def test_only_enabled_recurring_single_category_rules_are_expected(
    household: Household, db: AsyncSession
) -> None:
    food = await category(db, household, "Food")
    rent = await category(db, household, "Rent")
    await rules.create_rule(
        db,
        household.id,
        household.id,
        RuleIn(pattern="market", action="categorise", category_ids=[food]),
    )  # not recurring
    await rules.create_rule(
        db,
        household.id,
        household.id,
        RuleIn(pattern="two", action="categorise", category_ids=[food, rent], is_recurring=True),
    )
    await rules.create_rule(
        db,
        household.id,
        household.id,
        RuleIn(pattern="savings", action="transfer", is_recurring=True),
    )
    await rules.create_rule(
        db,
        household.id,
        household.id,
        RuleIn(
            pattern="off",
            action="categorise",
            category_ids=[rent],
            is_recurring=True,
            enabled=False,
        ),
    )
    await _rule(db, household, "landlord", rent)
    (e,) = await service.recurring_expectations(db, household.id, OCT)
    assert (e.label, e.estimate, e.months, e.settled) == ("landlord", Decimal("0"), 0, None)


async def test_an_expectation_is_named_by_its_rules_label(
    household: Household, db: AsyncSession
) -> None:
    a = await bank_account(household, db)
    rent = await category(db, household, "Rent")
    await add_tx(db, a, "-700", date(2026, 9, 1), counterparty="BLUEBIRD LETTINGS", remittance=None)
    await _rule(db, household, "bluebird lettings", rent, label="Flat rent")
    (e,) = await service.recurring_expectations(db, household.id, OCT)
    assert e.label == "Flat rent"


async def test_two_recurring_rules_on_one_text_estimate_their_own_amounts(
    household: Household, db: AsyncSession
) -> None:
    a = await bank_account(household, db)
    films = await category(db, household, "Films")
    music = await category(db, household, "Music")
    for day in (date(2026, 8, 3), date(2026, 9, 3)):
        await add_tx(db, a, "-9.99", day, counterparty="Streamly", remittance=None)
        await add_tx(db, a, "-4.99", day, counterparty="Streamly", remittance=None)
    eur = "EUR"
    await _rule(
        db,
        household,
        "streamly",
        films,
        amount=RuleAmount(value=Decimal("-9.99"), currency=eur),
        label="Streamly films",
    )
    await _rule(
        db,
        household,
        "streamly",
        music,
        amount=RuleAmount(value=Decimal("-4.99"), currency=eur),
        label="Streamly music",
    )
    got = {e.label: e.estimate for e in await service.recurring_expectations(db, household.id, OCT)}
    assert got == {"Streamly films": Decimal("9.99"), "Streamly music": Decimal("4.99")}


async def test_an_expectation_says_whether_its_rule_is_named_and_carries_its_amount(
    household: Household, db: AsyncSession
) -> None:
    films = await category(db, household, "Films")
    music = await category(db, household, "Music")
    nine = RuleAmount(value=Decimal("-9.99"), currency="EUR")
    await _rule(db, household, "streamly", films, amount=nine)
    await _rule(
        db,
        household,
        "streamly",
        music,
        amount=RuleAmount(value=Decimal("-4.99"), currency="EUR"),
        label="Streamly music",
    )
    await _rule(db, household, "volt co", music)
    got = {
        e.label: (e.named, e.rule_amount)
        for e in await service.recurring_expectations(db, household.id, OCT)
    }
    assert got == {
        "streamly": (False, nine),
        "Streamly music": (True, RuleAmount(value=Decimal("-4.99"), currency="EUR")),
        "volt co": (False, None),
    }
