from __future__ import annotations

from datetime import date
from decimal import Decimal

import pytest
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from finpanel.modules.expenses.models import (
    CategorisationRule,
    CategorisationRuleOption,
    ExpenseImport,
    ImportedMonthTotal,
)
from finpanel.modules.household.models import Household
from tests.modules.expenses.conftest import add_tx, bank_account, category


async def test_a_categorised_row_needs_a_category(household: Household, db: AsyncSession) -> None:
    account = await bank_account(household, db)
    with pytest.raises(IntegrityError):
        await add_tx(
            db,
            account,
            "-1.00",
            date(2026, 9, 1),
            classification="categorised",
            triage_source="manual",
        )


async def test_a_category_without_classification_is_rejected(
    household: Household, db: AsyncSession
) -> None:
    account = await bank_account(household, db)
    food = await category(db, household, "Food")
    with pytest.raises(IntegrityError):
        await add_tx(db, account, "-1.00", date(2026, 9, 1), category_id=food)


async def test_source_and_classification_are_set_together(
    household: Household, db: AsyncSession
) -> None:
    account = await bank_account(household, db)
    with pytest.raises(IntegrityError):
        await add_tx(db, account, "-1.00", date(2026, 9, 1), triage_source="manual")


async def test_only_transfers_have_a_peer(household: Household, db: AsyncSession) -> None:
    account = await bank_account(household, db)
    other = await add_tx(db, account, "1.00", date(2026, 9, 1))
    with pytest.raises(IntegrityError):
        await add_tx(
            db,
            account,
            "-1.00",
            date(2026, 9, 1),
            classification="excluded",
            triage_source="manual",
            transfer_peer_id=other.id,
        )


async def test_a_valid_categorised_row_saves(household: Household, db: AsyncSession) -> None:
    account = await bank_account(household, db)
    food = await category(db, household, "Food")
    row = await add_tx(
        db,
        account,
        "-1.00",
        date(2026, 9, 1),
        classification="categorised",
        category_id=food,
        triage_source="manual",
    )
    assert row.category_id == food


async def test_rule_patterns_are_unique_per_household(
    household: Household, db: AsyncSession
) -> None:
    db.add(CategorisationRule(household_id=household.id, pattern="corner grocer", action="exclude"))
    await db.flush()
    db.add(CategorisationRule(household_id=household.id, pattern="corner grocer", action="exclude"))
    with pytest.raises(IntegrityError):
        await db.flush()


async def test_rule_options_are_unique_per_rule(household: Household, db: AsyncSession) -> None:
    food = await category(db, household, "Food")
    rule = CategorisationRule(household_id=household.id, pattern="x", action="categorise")
    db.add(rule)
    await db.flush()
    db.add(CategorisationRuleOption(rule_id=rule.id, category_id=food, position=0))
    db.add(CategorisationRuleOption(rule_id=rule.id, category_id=food, position=1))
    with pytest.raises(IntegrityError):
        await db.flush()


async def test_imported_totals_are_unique_per_month_and_category(
    household: Household, db: AsyncSession
) -> None:
    food = await category(db, household, "Food")
    imp = ExpenseImport(household_id=household.id, file_name="a.xlsx", year=2026)
    db.add(imp)
    await db.flush()
    for _ in range(2):
        db.add(
            ImportedMonthTotal(
                import_id=imp.id,
                household_id=household.id,
                month=date(2026, 1, 1),
                category_id=food,
                amount=Decimal("-10"),
                currency="EUR",
            )
        )
    with pytest.raises(IntegrityError):
        await db.flush()


async def test_imported_month_must_be_the_first_of_the_month(
    household: Household, db: AsyncSession
) -> None:
    food = await category(db, household, "Food")
    imp = ExpenseImport(household_id=household.id, file_name="a.xlsx", year=2026)
    db.add(imp)
    await db.flush()
    db.add(
        ImportedMonthTotal(
            import_id=imp.id,
            household_id=household.id,
            month=date(2026, 1, 2),
            category_id=food,
            amount=Decimal("-10"),
            currency="EUR",
        )
    )
    with pytest.raises(IntegrityError):
        await db.flush()


async def test_counts_in_month_must_be_a_first_day_with_a_source(
    household: Household, db: AsyncSession
) -> None:
    a = await bank_account(household, db)
    await add_tx(
        db,
        a,
        "-1.00",
        date(2026, 7, 12),
        counts_in_month=date(2026, 5, 1),
        counts_in_source="manual",
    )
    with pytest.raises(IntegrityError):
        async with db.begin_nested():
            await add_tx(
                db,
                a,
                "-1.00",
                date(2026, 7, 12),
                counts_in_month=date(2026, 5, 2),
                counts_in_source="manual",
            )
    with pytest.raises(IntegrityError):
        async with db.begin_nested():
            await add_tx(db, a, "-1.00", date(2026, 7, 12), counts_in_month=date(2026, 5, 1))
    with pytest.raises(IntegrityError):
        async with db.begin_nested():
            await add_tx(db, a, "-1.00", date(2026, 7, 12), counts_in_source="rule")


@pytest.mark.parametrize(
    ("months_earlier", "from_day", "ok"),
    [
        (0, None, True),
        (2, None, True),
        (0, 25, True),
        (12, None, True),
        (13, None, False),
        (-1, None, False),
        (0, 1, False),
        (0, 32, False),
        (2, 25, False),
    ],
)
async def test_rule_month_shift_checks(
    household: Household, db: AsyncSession, months_earlier: int, from_day: int | None, ok: bool
) -> None:
    rule = CategorisationRule(
        household_id=household.id,
        pattern=f"p{months_earlier}{from_day}",
        action="exclude",
        months_earlier=months_earlier,
        next_month_from_day=from_day,
    )
    if ok:
        db.add(rule)
        await db.flush()
        assert rule.months_earlier == months_earlier
    else:
        with pytest.raises(IntegrityError):
            async with db.begin_nested():
                db.add(rule)
                await db.flush()


async def _refused(db: AsyncSession, row: object) -> None:
    with pytest.raises(IntegrityError):
        async with db.begin_nested():
            db.add(row)
            await db.flush()


def _streamly(household: Household, **fields: object) -> CategorisationRule:
    return CategorisationRule(
        household_id=household.id, pattern="streamly", action="exclude", **fields
    )


async def test_a_rule_amount_needs_its_currency_and_is_never_zero(
    household: Household, db: AsyncSession
) -> None:
    await _refused(db, _streamly(household, amount=Decimal("-9.99")))
    await _refused(db, _streamly(household, amount_currency="EUR"))
    await _refused(db, _streamly(household, amount=Decimal("0"), amount_currency="EUR"))


async def test_one_pattern_takes_one_rule_per_amount(
    household: Household, db: AsyncSession
) -> None:
    db.add_all(
        [
            _streamly(household),
            _streamly(household, amount=Decimal("-9.99"), amount_currency="EUR"),
            _streamly(household, amount=Decimal("-15.99"), amount_currency="EUR"),
        ]
    )
    await db.flush()
    # NULLS NOT DISTINCT: a second text-only rule is as much a duplicate as a second -9.99 one.
    await _refused(db, _streamly(household))
    await _refused(db, _streamly(household, amount=Decimal("-9.9900"), amount_currency="EUR"))


async def test_a_rule_label_is_never_blank(household: Household, db: AsyncSession) -> None:
    await _refused(db, _streamly(household, label="   "))
    db.add(_streamly(household, label="Films subscription"))
    await db.flush()


async def test_an_entry_comes_from_the_bank_unless_added_by_hand(
    household: Household, db: AsyncSession
) -> None:
    account = await bank_account(household, db)
    assert (await add_tx(db, account, "-1.00", date(2026, 9, 1))).source == "bank"
    manual = await add_tx(db, account, "-1.00", date(2026, 9, 1), source="manual")
    assert manual.source == "manual"
    with pytest.raises(IntegrityError):
        async with db.begin_nested():
            await add_tx(db, account, "-1.00", date(2026, 9, 1), source="cash")
