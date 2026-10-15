from __future__ import annotations

import uuid
from datetime import UTC, date, datetime, timedelta
from decimal import Decimal

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from finpanel.core.errors import AppError, Conflict, NotFound
from finpanel.modules.banking import transaction_service as tx
from finpanel.modules.banking.models import BankTransaction
from finpanel.modules.categories import service as categories
from finpanel.modules.expenses import rules, service
from finpanel.modules.expenses.models import CategorisationRule
from finpanel.modules.expenses.schemas import (
    MonthShift,
    OutcomeCategory,
    RuleAmount,
    RuleIn,
    RulePatch,
    RulePreviewIn,
    TriageIn,
)
from finpanel.modules.household.models import Household
from tests.modules.expenses.conftest import add_tx, bank_account, category

TODAY = date(2026, 9, 30)


def _cat(pattern: str, *ids: object, **kw: object) -> RuleIn:
    return RuleIn(pattern=pattern, action="categorise", category_ids=list(ids), **kw)  # type: ignore[arg-type]


async def test_a_single_category_rule_sorts_unsorted_rows(
    household: Household, db: AsyncSession
) -> None:
    a = await bank_account(household, db)
    food = await category(db, household, "Food")
    hit = await add_tx(db, a, "-1.00", date(2026, 9, 1), counterparty="CORNER GROCER BRAGA")
    miss = await add_tx(db, a, "-1.00", date(2026, 9, 1), counterparty="Continente")
    out, applied = await rules.create_rule(
        db, household.id, household.id, _cat("Corner  Grocer", food)
    )
    assert out.pattern == "corner grocer"
    assert applied == [hit.id]
    assert (hit.classification, hit.category_id, hit.triage_source, hit.rule_id) == (
        "categorised",
        food,
        "rule",
        out.id,
    )
    assert miss.classification is None


async def test_a_shortlist_rule_only_suggests(household: Household, db: AsyncSession) -> None:
    a = await bank_account(household, db)
    health = await category(db, household, "Health")
    child = await category(db, household, "Child health")
    row = await add_tx(db, a, "-1.00", date(2026, 9, 1), counterparty="Farmácia Silva")
    out, applied = await rules.create_rule(
        db, household.id, household.id, _cat("farmacia silva", health, child)
    )
    assert applied == []
    assert (row.classification, row.suggested_rule_id) == (None, out.id)


async def test_rules_never_overwrite_manual_choices(household: Household, db: AsyncSession) -> None:
    a = await bank_account(household, db)
    food = await category(db, household, "Food")
    row = await add_tx(
        db,
        a,
        "-1.00",
        date(2026, 9, 1),
        counterparty="Corner Grocer",
        classification="excluded",
        triage_source="manual",
    )
    await rules.create_rule(db, household.id, household.id, _cat("corner grocer", food))
    assert row.classification == "excluded"


async def test_editing_a_rule_releases_rows_it_no_longer_matches(
    household: Household, db: AsyncSession
) -> None:
    a = await bank_account(household, db)
    food = await category(db, household, "Food")
    row = await add_tx(db, a, "-1.00", date(2026, 9, 1), counterparty="Corner Grocer Braga")
    out, _ = await rules.create_rule(db, household.id, household.id, _cat("corner grocer", food))
    await rules.update_rule(db, household.id, household.id, out.id, RulePatch(pattern="lidl"))
    assert (row.classification, row.rule_id) == (None, None)


async def test_apply_false_saves_without_touching_rows(
    household: Household, db: AsyncSession
) -> None:
    a = await bank_account(household, db)
    food = await category(db, household, "Food")
    row = await add_tx(db, a, "-1.00", date(2026, 9, 1), counterparty="Corner Grocer")
    _, applied = await rules.create_rule(
        db, household.id, household.id, _cat("corner grocer", food, apply=False)
    )
    assert applied == [] and row.classification is None


async def test_rows_with_no_meaningful_text_never_match(
    household: Household, db: AsyncSession
) -> None:
    a = await bank_account(household, db)
    row = await add_tx(
        db, a, "-1.00", date(2026, 9, 1), counterparty=None, remittance="20260927 / 0001234"
    )
    await rules.create_rule(
        db, household.id, household.id, RuleIn(pattern="compra", action="exclude")
    )
    assert row.classification is None


async def test_patterns_without_words_are_rejected(household: Household, db: AsyncSession) -> None:
    with pytest.raises(AppError):
        await rules.create_rule(
            db, household.id, household.id, RuleIn(pattern="1234 / 99", action="exclude")
        )


async def test_duplicate_patterns_conflict(household: Household, db: AsyncSession) -> None:
    await rules.create_rule(db, household.id, household.id, RuleIn(pattern="edp", action="exclude"))
    with pytest.raises(Conflict):
        await rules.create_rule(
            db, household.id, household.id, RuleIn(pattern="EDP", action="exclude")
        )


async def test_unknown_and_archived_categories(household: Household, db: AsyncSession) -> None:
    with pytest.raises(NotFound):
        await rules.create_rule(db, household.id, household.id, _cat("x", uuid.uuid4()))
    old = await category(db, household, "Old")
    await categories.archive_category(db, household.id, old)
    with pytest.raises(Conflict):
        await rules.create_rule(db, household.id, household.id, _cat("x", old))


async def test_a_rule_targeting_an_archived_category_is_paused(
    household: Household, db: AsyncSession
) -> None:
    a = await bank_account(household, db)
    food = await category(db, household, "Food")
    out, _ = await rules.create_rule(db, household.id, household.id, _cat("corner grocer", food))
    await categories.archive_category(db, household.id, food)
    listed = await rules.list_rules(db, household.id, today=TODAY)
    assert listed[0].paused is True
    row = await add_tx(db, a, "-1.00", date(2026, 9, 2), counterparty="Corner Grocer")
    await rules.apply_rules(db, household.id, ids=[row.id])
    assert row.classification is None


async def test_deleting_a_rule_keeps_its_rows_as_manual(
    household: Household, db: AsyncSession
) -> None:
    a = await bank_account(household, db)
    food = await category(db, household, "Food")
    row = await add_tx(db, a, "-1.00", date(2026, 9, 1), counterparty="Corner Grocer")
    out, _ = await rules.create_rule(db, household.id, household.id, _cat("corner grocer", food))
    await rules.delete_rule(db, household.id, household.id, out.id)
    await db.refresh(row)
    assert (row.classification, row.triage_source, row.rule_id) == ("categorised", "manual", None)


async def test_list_rules_reports_usage(household: Household, db: AsyncSession) -> None:
    a = await bank_account(household, db)
    food = await category(db, household, "Food")
    await add_tx(db, a, "-1.00", date(2026, 3, 1), counterparty="Corner Grocer")
    await add_tx(db, a, "-1.00", date(2026, 9, 1), counterparty="Corner Grocer")
    await rules.create_rule(db, household.id, household.id, _cat("corner grocer", food))
    (out,) = await rules.list_rules(db, household.id, today=TODAY)
    assert (out.matched_this_year, out.matched_year, out.last_match, out.category_ids) == (
        2,
        TODAY.year,
        date(2026, 9, 1),
        [food],
    )


async def test_preview(household: Household, db: AsyncSession) -> None:
    a = await bank_account(household, db)
    food = await category(db, household, "Food")
    await add_tx(db, a, "-1.00", date(2026, 9, 1), counterparty="Corner Grocer Braga")
    await add_tx(db, a, "-1.00", date(2026, 8, 1), counterparty="Corner Grocer")
    await add_tx(
        db,
        a,
        "-1.00",
        date(2026, 7, 1),
        counterparty="Corner Grocer",
        classification="categorised",
        category_id=food,
        triage_source="manual",
    )
    await add_tx(db, a, "-1.00", date(2024, 1, 1), counterparty="Corner Grocer")  # > 12 months ago
    await rules.create_rule(
        db, household.id, household.id, RuleIn(pattern="corner", action="exclude", apply=False)
    )
    p = await rules.preview(
        db, household.id, RulePreviewIn(pattern="Corner Grocer", month="2026-09"), today=TODAY
    )
    assert (p.pattern, p.matches, p.unsorted_in_month, p.already_sorted) == (
        "corner grocer",
        3,
        1,
        1,
    )
    assert [o.pattern for o in p.overlaps] == ["corner"]
    assert len(p.samples) == 3


async def test_changing_the_action_redecides_sorted_rows(
    household: Household, db: AsyncSession
) -> None:
    a = await bank_account(household, db)
    food = await category(db, household, "Food")
    row = await add_tx(db, a, "-1.00", date(2026, 9, 1), counterparty="Corner Grocer")
    out, _ = await rules.create_rule(db, household.id, household.id, _cat("corner grocer", food))
    assert row.classification == "categorised"
    _, applied = await rules.update_rule(
        db, household.id, household.id, out.id, RulePatch(action="exclude")
    )
    assert (row.classification, row.category_id, row.rule_id) == ("excluded", None, out.id)
    assert applied == []  # already sorted by this rule, not newly sorted
    back, _ = await rules.update_rule(
        db, household.id, household.id, out.id, RulePatch(action="categorise", category_ids=[food])
    )
    assert (row.classification, row.category_id) == ("categorised", food)
    assert back.category_ids == [food]


async def test_editing_options_moves_rows_between_sorted_and_suggested(
    household: Household, db: AsyncSession
) -> None:
    a = await bank_account(household, db)
    health = await category(db, household, "Health")
    child = await category(db, household, "Child health")
    row = await add_tx(db, a, "-1.00", date(2026, 9, 1), counterparty="Farmácia Silva")
    out, _ = await rules.create_rule(db, household.id, household.id, _cat("farmacia silva", health))
    assert (row.classification, row.category_id) == ("categorised", health)
    await rules.update_rule(
        db, household.id, household.id, out.id, RulePatch(category_ids=[health, child])
    )
    assert (row.classification, row.category_id, row.rule_id, row.suggested_rule_id) == (
        None,
        None,
        None,
        out.id,
    )
    _, applied = await rules.update_rule(
        db, household.id, household.id, out.id, RulePatch(category_ids=[child])
    )
    assert len(applied) == 1
    assert (row.classification, row.category_id, row.suggested_rule_id) == (
        "categorised",
        child,
        None,
    )


async def test_duplicate_pattern_on_update_conflicts_and_session_survives(
    household: Household, db: AsyncSession
) -> None:
    await rules.create_rule(db, household.id, household.id, RuleIn(pattern="edp", action="exclude"))
    other, _ = await rules.create_rule(
        db, household.id, household.id, RuleIn(pattern="lidl", action="exclude")
    )
    with pytest.raises(Conflict):
        await rules.update_rule(db, household.id, household.id, other.id, RulePatch(pattern="EDP"))
    listed = await rules.list_rules(db, household.id, today=TODAY)
    assert sorted(r.pattern for r in listed) == ["edp", "lidl"]
    await db.flush()


async def test_a_disabled_rule_never_matches(household: Household, db: AsyncSession) -> None:
    a = await bank_account(household, db)
    row = await add_tx(db, a, "-1.00", date(2026, 9, 1), counterparty="Corner Grocer")
    out, applied = await rules.create_rule(
        db,
        household.id,
        household.id,
        RuleIn(pattern="corner grocer", action="exclude", enabled=False),
    )
    assert applied == [] and row.classification is None
    await rules.apply_rules(db, household.id, ids=[row.id])
    assert row.classification is None
    _, applied = await rules.update_rule(
        db, household.id, household.id, out.id, RulePatch(enabled=True)
    )
    assert len(applied) == 1
    assert row.classification == "excluded"


async def test_the_longer_pattern_wins(household: Household, db: AsyncSession) -> None:
    a = await bank_account(household, db)
    row = await add_tx(db, a, "-1.00", date(2026, 9, 1), counterparty="Corner Grocer Braga")
    await rules.create_rule(
        db, household.id, household.id, RuleIn(pattern="corner", action="exclude", apply=False)
    )
    long_rule, _ = await rules.create_rule(
        db,
        household.id,
        household.id,
        RuleIn(pattern="corner grocer", action="transfer", apply=False),
    )
    await rules.apply_rules(db, household.id, ids=[row.id])
    assert (row.classification, row.rule_id) == ("transfer", long_rule.id)


async def test_equal_length_patterns_go_to_the_older_rule(
    household: Household, db: AsyncSession
) -> None:
    a = await bank_account(household, db)
    row = await add_tx(db, a, "-1.00", date(2026, 9, 1), counterparty="ab cd")
    older, _ = await rules.create_rule(
        db, household.id, household.id, RuleIn(pattern="ab", action="exclude", apply=False)
    )
    newer, _ = await rules.create_rule(
        db, household.id, household.id, RuleIn(pattern="cd", action="transfer", apply=False)
    )
    for rid, year in ((older.id, 2025), (newer.id, 2026)):
        rule = await db.get(CategorisationRule, rid)
        assert rule is not None
        rule.created_at = datetime(year, 1, 1, tzinfo=UTC)
    await db.flush()
    await rules.apply_rules(db, household.id, ids=[row.id])
    assert (row.classification, row.rule_id) == ("excluded", older.id)


async def test_unknown_rule_ids_are_not_found(household: Household, db: AsyncSession) -> None:
    with pytest.raises(NotFound):
        await rules.update_rule(
            db, household.id, household.id, uuid.uuid4(), RulePatch(enabled=False)
        )
    with pytest.raises(NotFound):
        await rules.delete_rule(db, household.id, household.id, uuid.uuid4())


async def test_preview_excludes_the_rule_being_edited(
    household: Household, db: AsyncSession
) -> None:
    a = await bank_account(household, db)
    food = await category(db, household, "Food")
    mine = await add_tx(db, a, "-1.00", date(2026, 9, 1), counterparty="Corner Grocer")
    await add_tx(
        db,
        a,
        "-1.00",
        date(2026, 8, 1),
        counterparty="Corner Grocer",
        classification="categorised",
        category_id=food,
        triage_source="manual",
    )
    out, _ = await rules.create_rule(
        db, household.id, household.id, RuleIn(pattern="corner", action="exclude")
    )
    assert mine.rule_id == out.id
    body = RulePreviewIn(pattern="corner grocer", month="2026-09", exclude_rule_id=out.id)
    p = await rules.preview(db, household.id, body, today=TODAY)
    assert (p.matches, p.already_sorted) == (2, 1)
    assert [s.id for s in p.already_sorted_samples] != [mine.id]
    assert p.overlaps == []
    p2 = await rules.preview(
        db, household.id, RulePreviewIn(pattern="corner grocer", month="2026-09"), today=TODAY
    )
    assert p2.already_sorted == 2 and [o.id for o in p2.overlaps] == [out.id]


async def test_applied_ids_only_hold_rows_the_saved_rule_decided(
    household: Household, db: AsyncSession
) -> None:
    a = await bank_account(household, db)
    mine = await add_tx(db, a, "-1.00", date(2026, 9, 1), counterparty="Doce Lar")
    theirs = await add_tx(db, a, "-1.00", date(2026, 9, 1), counterparty="Corner Grocer")
    first, _ = await rules.create_rule(
        db, household.id, household.id, RuleIn(pattern="corner", action="exclude", apply=False)
    )
    second, applied = await rules.create_rule(
        db, household.id, household.id, RuleIn(pattern="doce", action="transfer")
    )
    assert applied == [mine.id]
    assert (mine.classification, mine.rule_id) == ("transfer", second.id)
    # The earlier rule's row is still sorted by it, just not reported for the new one.
    assert (theirs.classification, theirs.rule_id) == ("excluded", first.id)


@pytest.mark.parametrize(
    ("earlier", "from_day", "booked", "expected"),
    [
        (0, None, date(2026, 7, 12), None),
        (2, None, date(2026, 7, 12), date(2026, 5, 1)),
        (2, None, date(2026, 2, 10), date(2025, 12, 1)),
        (12, None, date(2026, 1, 31), date(2025, 1, 1)),
        (0, 25, date(2026, 9, 29), date(2026, 10, 1)),
        (0, 25, date(2026, 9, 24), None),
        (0, 25, date(2026, 12, 28), date(2027, 1, 1)),
        (0, 31, date(2026, 9, 30), None),
        (0, 31, date(2026, 10, 31), date(2026, 11, 1)),
    ],
)
def test_rule_month(
    earlier: int, from_day: int | None, booked: date, expected: date | None
) -> None:
    assert rules.rule_month(earlier, from_day, booked) == expected


async def test_a_shifting_rule_moves_what_it_sorts_and_edits_move_them_again(
    household: Household, db: AsyncSession
) -> None:
    a = await bank_account(household, db)
    power = await category(db, household, "Electricity")
    jul = await add_tx(db, a, "-62.00", date(2026, 7, 12), counterparty="EDP Comercial")
    hand = await add_tx(db, a, "-58.00", date(2026, 6, 12), counterparty="EDP Comercial")
    await tx.set_counts_in_month(db, household.id, hand.id, date(2026, 3, 1))
    rule, _ = await rules.create_rule(
        db,
        household.id,
        household.id,
        RuleIn(
            pattern="edp comercial",
            action="categorise",
            category_ids=[power],
            month_shift=MonthShift(months_earlier=2),
        ),
    )
    await db.refresh(jul)
    await db.refresh(hand)
    assert (jul.counts_in_month, jul.counts_in_source) == (date(2026, 5, 1), "rule")
    assert (hand.counts_in_month, hand.counts_in_source) == (date(2026, 3, 1), "manual")
    await rules.update_rule(
        db,
        household.id,
        household.id,
        rule.id,
        RulePatch(month_shift=MonthShift(months_earlier=1), apply=False),
    )
    await db.refresh(jul)
    assert jul.counts_in_month == date(2026, 6, 1)
    await rules.update_rule(
        db, household.id, household.id, rule.id, RulePatch(month_shift=MonthShift(), apply=False)
    )
    await db.refresh(jul)
    assert (jul.counts_in_month, jul.counts_in_source) == (None, None)
    await tx.set_counts_in_month(db, household.id, hand.id, None)  # Reset to booked month
    await rules.refresh_rule_months(db, household.id, ids=[hand.id])
    await db.refresh(hand)
    assert hand.counts_in_month is None  # the rule's shift is now 0


async def test_an_early_salary_counts_in_the_next_month(
    household: Household, db: AsyncSession
) -> None:
    a = await bank_account(household, db)
    pay = await category(db, household, "Salary", kind="income")
    await add_tx(db, a, "2950.00", date(2026, 9, 29), counterparty="ACME SA")
    on_time = await add_tx(db, a, "2950.00", date(2026, 11, 2), counterparty="ACME SA")
    await rules.create_rule(
        db,
        household.id,
        household.id,
        RuleIn(
            pattern="acme sa",
            action="categorise",
            category_ids=[pay],
            month_shift=MonthShift(next_month_from_day=25),
        ),
    )
    oct_ = await tx.category_totals(db, household.id, date(2026, 10, 1), date(2026, 10, 31), "EUR")
    sept = await tx.category_totals(db, household.id, date(2026, 9, 1), date(2026, 9, 30), "EUR")
    assert oct_ == [tx.CategoryTotal(date(2026, 10, 1), pay, Decimal("2950.0000"))]
    assert sept == []
    await db.refresh(on_time)
    assert on_time.counts_in_month is None


async def test_a_row_that_falls_to_another_rule_takes_that_rules_month(
    household: Household, db: AsyncSession
) -> None:
    a = await bank_account(household, db)
    power = await category(db, household, "Electricity")
    row = await add_tx(db, a, "-62.00", date(2026, 7, 12), counterparty="EDP Comercial")
    x, _ = await rules.create_rule(
        db,
        household.id,
        household.id,
        RuleIn(
            pattern="edp comercial",
            action="categorise",
            category_ids=[power],
            month_shift=MonthShift(months_earlier=2),
        ),
    )
    await db.refresh(row)
    assert row.counts_in_month == date(2026, 5, 1)
    await rules.create_rule(
        db,
        household.id,
        household.id,
        RuleIn(
            pattern="edp",
            action="categorise",
            category_ids=[power],
            apply=False,
            month_shift=MonthShift(months_earlier=1),
        ),
    )
    await rules.update_rule(db, household.id, household.id, x.id, RulePatch(pattern="zzz"))
    await db.refresh(row)
    assert row.rule_id != x.id
    assert (row.counts_in_month, row.counts_in_source) == (date(2026, 6, 1), "rule")


async def test_picking_a_suggested_category_applies_the_rules_shift(
    household: Household, db: AsyncSession
) -> None:
    a = await bank_account(household, db)
    health = await category(db, household, "Health")
    child = await category(db, household, "Child health")
    row = await add_tx(db, a, "-20.00", date(2026, 7, 12), counterparty="Farmácia Silva")
    await rules.create_rule(
        db,
        household.id,
        household.id,
        RuleIn(
            pattern="farmacia silva",
            action="categorise",
            category_ids=[health, child],
            month_shift=MonthShift(months_earlier=1),
        ),
    )
    await db.refresh(row)
    assert row.counts_in_month is None
    await service.triage_one(
        db,
        household.id,
        household.id,
        row.id,
        TriageIn(outcome=OutcomeCategory(kind="category", category_id=child)),
    )
    await db.refresh(row)
    assert (row.counts_in_month, row.counts_in_source) == (date(2026, 6, 1), "rule")


async def test_the_sync_hook_path_applies_a_rules_shift(
    household: Household, db: AsyncSession
) -> None:
    a = await bank_account(household, db)
    pay = await category(db, household, "Salary", kind="income")
    await rules.create_rule(
        db,
        household.id,
        household.id,
        RuleIn(
            pattern="acme sa",
            action="categorise",
            category_ids=[pay],
            month_shift=MonthShift(next_month_from_day=25),
        ),
    )
    row = await add_tx(db, a, "2950.00", date(2026, 9, 29), counterparty="ACME SA")
    await rules.apply_rules(db, household.id, ids=[row.id])
    await db.refresh(row)
    assert (row.counts_in_month, row.counts_in_source) == (date(2026, 10, 1), "rule")


async def test_preview_counts_the_hits_a_shift_would_move(
    household: Household, db: AsyncSession
) -> None:
    a = await bank_account(household, db)
    await add_tx(db, a, "-1.00", date(2026, 9, 26), counterparty="ACME SA")
    await add_tx(db, a, "-1.00", date(2026, 9, 10), counterparty="ACME SA")
    from_day = await rules.preview(
        db,
        household.id,
        RulePreviewIn(pattern="acme sa", month_shift=MonthShift(next_month_from_day=25)),
        today=TODAY,
    )
    earlier = await rules.preview(
        db,
        household.id,
        RulePreviewIn(pattern="acme sa", month_shift=MonthShift(months_earlier=1)),
        today=TODAY,
    )
    assert (from_day.moves_month, earlier.moves_month) == (1, 2)


async def _hand_sorted(
    db: AsyncSession, household: Household, cat: uuid.UUID | None, day: date, **kw: object
) -> BankTransaction:
    fields: dict[str, object] = {
        "classification": "categorised",
        "category_id": cat,
        "triage_source": "manual",
        **kw,
    }
    a = await bank_account(household, db, uid=f"uid-{uuid.uuid4()}")
    return await add_tx(db, a, "-62.00", day, counterparty="EDP Comercial", **fields)


def _edp_preview(
    cat: uuid.UUID | None,
    *,
    month_shift: MonthShift | None = None,
    exclude_rule_id: uuid.UUID | None = None,
) -> RulePreviewIn:
    return RulePreviewIn(
        pattern="edp comercial",
        action="categorise",
        category_ids=[cat] if cat else [],
        month_shift=month_shift or MonthShift(months_earlier=2),
        exclude_rule_id=exclude_rule_id,
    )


async def test_preview_lists_the_hand_sorted_entries_a_shift_would_adopt(
    household: Household, db: AsyncSession
) -> None:
    power = await category(db, household, "Electricity")
    other = await category(db, household, "Other")
    ok = await _hand_sorted(db, household, power, date(2026, 7, 12))
    await _hand_sorted(db, household, other, date(2026, 7, 13))  # different category
    await _hand_sorted(
        db,
        household,
        power,
        date(2026, 7, 14),
        counts_in_month=date(2026, 1, 1),
        counts_in_source="manual",
    )
    await _hand_sorted(db, household, power, date(2026, 7, 15), status="pending")
    out = await rules.preview(db, household.id, _edp_preview(power), today=TODAY)
    assert [r.id for r in out.adoptable] == [ok.id]
    assert out.adoptable_total == 1


async def test_preview_adopts_nothing_without_a_decision_or_a_shift_or_a_single_category(
    household: Household, db: AsyncSession
) -> None:
    power = await category(db, household, "Electricity")
    other = await category(db, household, "Other")
    await _hand_sorted(db, household, power, date(2026, 7, 12))
    zero = await rules.preview(
        db, household.id, _edp_preview(power, month_shift=MonthShift()), today=TODAY
    )
    absent = await rules.preview(
        db,
        household.id,
        RulePreviewIn(pattern="edp comercial", month_shift=MonthShift(months_earlier=2)),
        today=TODAY,
    )
    several = await rules.preview(
        db,
        household.id,
        RulePreviewIn(
            pattern="edp comercial",
            action="categorise",
            category_ids=[power, other],
            month_shift=MonthShift(months_earlier=2),
        ),
        today=TODAY,
    )
    assert [o.adoptable_total for o in (zero, absent, several)] == [0, 0, 0]
    assert zero.adoptable == []


async def test_preview_skips_entries_another_rule_matches_better_or_the_shift_would_not_move(
    household: Household, db: AsyncSession
) -> None:
    power = await category(db, household, "Electricity")
    await _hand_sorted(db, household, power, date(2026, 7, 12))
    older, _ = await rules.create_rule(
        db, household.id, household.id, _cat("edp comercial", power, apply=False)
    )
    beaten = await rules.preview(db, household.id, _edp_preview(power), today=TODAY)
    edited = await rules.preview(
        db, household.id, _edp_preview(power, exclude_rule_id=older.id), today=TODAY
    )
    # An older rule with the same pattern keeps the entry; editing that rule replaces it.
    assert (beaten.adoptable_total, edited.adoptable_total) == (0, 1)
    a = await bank_account(household, db, uid="uid-x")
    await add_tx(
        db,
        a,
        "-5.00",
        date(2026, 7, 3),
        counterparty="ACME SA",
        classification="categorised",
        category_id=power,
        triage_source="manual",
    )
    await add_tx(
        db,
        a,
        "-5.00",
        date(2026, 7, 4),
        counterparty="ACME SA energia",
        classification="categorised",
        category_id=power,
        triage_source="manual",
    )
    await rules.create_rule(
        db, household.id, household.id, _cat("acme sa energia", power, apply=False)
    )
    out = await rules.preview(
        db,
        household.id,
        RulePreviewIn(
            pattern="acme sa",
            action="categorise",
            category_ids=[power],
            month_shift=MonthShift(next_month_from_day=25),
        ),
        today=TODAY,
    )
    assert out.adoptable_total == 0  # booked early in the month: the shift would not move them
    out = await rules.preview(
        db,
        household.id,
        RulePreviewIn(
            pattern="acme sa",
            action="categorise",
            category_ids=[power],
            month_shift=MonthShift(months_earlier=1),
        ),
        today=TODAY,
    )
    # The "acme sa energia" row belongs to the longer rule, not to this one.
    assert out.adoptable_total == 1


async def test_preview_says_one_thing_about_each_hand_sorted_entry(
    household: Household, db: AsyncSession
) -> None:
    # The owner's EDP case: a hand-sorted bill that agrees with the rule is offered for
    # adoption; it is not also "already categorised differently", and it does not move month
    # until the person says so. Only the bill in another category stays "already categorised".
    power = await category(db, household, "Electricity")
    other = await category(db, household, "Other")
    agree = await _hand_sorted(db, household, power, date(2026, 7, 12))
    elsewhere = await _hand_sorted(db, household, other, date(2026, 7, 13))
    out = await rules.preview(db, household.id, _edp_preview(power), today=TODAY)
    assert out.adoptable_total == 1 and out.adoptable_ids == [agree.id]
    assert out.already_sorted == 1
    assert [r.id for r in out.already_sorted_samples] == [elsewhere.id]
    assert out.moves_month == 0


async def test_preview_moves_month_counts_only_rows_the_save_makes_the_rules(
    household: Household, db: AsyncSession
) -> None:
    power = await category(db, household, "Electricity")
    other = await category(db, household, "Other")
    a = await bank_account(household, db)
    own = await add_tx(db, a, "-62.00", date(2026, 7, 12), counterparty="EDP Comercial")
    gas = await add_tx(db, a, "-30.00", date(2026, 7, 13), counterparty="EDP Comercial gas")
    await rules.create_rule(db, household.id, household.id, _cat("edp comercial gas", other))
    rule, _ = await rules.create_rule(db, household.id, household.id, _cat("edp comercial", power))
    await db.refresh(own)
    await db.refresh(gas)
    assert (own.rule_id, gas.rule_id is not None and gas.rule_id != rule.id) == (rule.id, True)
    await add_tx(db, a, "-62.00", date(2026, 7, 14), counterparty="EDP Comercial")  # unsorted
    await add_tx(  # unsorted, but the person set its month
        db,
        a,
        "-62.00",
        date(2026, 7, 15),
        counterparty="EDP Comercial",
        counts_in_month=date(2026, 6, 1),
        counts_in_source="manual",
    )
    await _hand_sorted(db, household, other, date(2026, 7, 16))  # categorised differently
    await _hand_sorted(db, household, power, date(2026, 7, 17))  # adoptable: depends on a choice
    await add_tx(db, a, "-62.00", date(2026, 7, 2), counterparty="EDP Comercial")  # day < 25

    applying = await rules.preview(
        db, household.id, _edp_preview(power, exclude_rule_id=rule.id), today=TODAY
    )
    # The rule's own row and the unsorted July 14 and July 2 bills; not the hand-set month,
    # the other rule's row, nor the hand-sorted ones (the adoptable one included).
    assert applying.moves_month == 3
    not_applying = await rules.preview(
        db,
        household.id,
        _edp_preview(power, exclude_rule_id=rule.id).model_copy(update={"apply": False}),
        today=TODAY,
    )
    assert not_applying.moves_month == 1  # only the rule's own row
    from_day = await rules.preview(
        db,
        household.id,
        _edp_preview(
            power,
            exclude_rule_id=rule.id,
            month_shift=MonthShift(next_month_from_day=13),
        ),
        today=TODAY,
    )
    assert from_day.moves_month == 1  # July 14 moves; the rule's July 12 and July 2 do not


async def test_creating_a_rule_adopts_confirmed_entries_and_they_count_in_the_shifted_month(
    household: Household, db: AsyncSession
) -> None:
    power = await category(db, household, "Electricity")
    row = await _hand_sorted(db, household, power, date(2026, 7, 12))
    out, applied = await rules.create_rule(
        db,
        household.id,
        household.id,
        _cat(
            "edp comercial",
            power,
            month_shift=MonthShift(months_earlier=2),
            adopt_ids=[row.id],
        ),
    )
    await db.refresh(row)
    assert applied == [row.id]
    assert (row.triage_source, row.rule_id) == ("rule", out.id)
    assert (row.counts_in_month, row.counts_in_source) == (date(2026, 5, 1), "rule")


async def test_a_stale_adopt_id_is_skipped(household: Household, db: AsyncSession) -> None:
    power = await category(db, household, "Electricity")
    other = await category(db, household, "Other")
    row = await _hand_sorted(db, household, power, date(2026, 7, 12))
    await tx.set_outcome(  # re-sorted by hand between the preview and the save
        db,
        household.id,
        [row.id],
        classification="categorised",
        category_id=other,
    )
    _, applied = await rules.create_rule(
        db,
        household.id,
        household.id,
        _cat(
            "edp comercial",
            power,
            month_shift=MonthShift(months_earlier=2),
            adopt_ids=[row.id, uuid.uuid4()],
        ),
    )
    await db.refresh(row)
    assert applied == []
    assert (row.triage_source, row.category_id, row.counts_in_month) == ("manual", other, None)


async def test_adopt_into_rule_re_checks_every_row_under_the_lock(
    household: Household, db: AsyncSession
) -> None:
    # Called directly, as if each row changed after the save's unlocked `_agrees` passed it:
    # only the lock's own re-check stands between them and the rule.
    power = await category(db, household, "Electricity")
    other = await category(db, household, "Other")
    rule = CategorisationRule(
        household_id=household.id, pattern="edp comercial", action="categorise"
    )
    db.add(rule)
    await db.flush()
    ok = await _hand_sorted(db, household, power, date(2026, 7, 12))
    pinned = await _hand_sorted(
        db,
        household,
        power,
        date(2026, 7, 13),
        counts_in_month=date(2026, 6, 1),
        counts_in_source="manual",
    )
    resorted = await _hand_sorted(db, household, other, date(2026, 7, 14))
    peer = await _hand_sorted(db, household, None, date(2026, 7, 15), classification="transfer")
    paired = await _hand_sorted(
        db, household, None, date(2026, 7, 15), classification="transfer", transfer_peer_id=peer.id
    )
    pending = await _hand_sorted(db, household, power, date(2026, 7, 16), status="pending")
    by_rule = await _hand_sorted(db, household, power, date(2026, 7, 17))
    by_rule.triage_source, by_rule.rule_id = "rule", rule.id
    await db.flush()

    taken = await tx.adopt_into_rule(
        db,
        household.id,
        rule.id,
        [ok.id, pinned.id, resorted.id, pending.id, by_rule.id],
        classification="categorised",
        category_id=power,
    )
    paired_taken = await tx.adopt_into_rule(
        db, household.id, rule.id, [paired.id], classification="transfer", category_id=None
    )
    assert (taken, paired_taken) == ([ok.id], [])
    for row in (pinned, resorted, pending, paired):
        await db.refresh(row)
        assert (row.triage_source, row.rule_id) == ("manual", None), row.effective_date


async def test_updating_a_rule_adopts_too(household: Household, db: AsyncSession) -> None:
    power = await category(db, household, "Electricity")
    row = await _hand_sorted(db, household, power, date(2026, 7, 12))
    rule, _ = await rules.create_rule(db, household.id, household.id, _cat("edp comercial", power))
    await db.refresh(row)
    assert row.triage_source == "manual"
    _, applied = await rules.update_rule(
        db,
        household.id,
        household.id,
        rule.id,
        RulePatch(month_shift=MonthShift(months_earlier=2), adopt_ids=[row.id]),
    )
    await db.refresh(row)
    assert applied == [row.id]
    assert (row.triage_source, row.counts_in_month) == ("rule", date(2026, 5, 1))


async def test_remember_adopts_only_the_confirmed_row(
    household: Household, db: AsyncSession
) -> None:
    power = await category(db, household, "Electricity")
    row = await _hand_sorted(db, household, power, date(2026, 7, 12))
    bystander = await _hand_sorted(db, household, power, date(2026, 6, 12))
    out = await service.triage_one(
        db,
        household.id,
        household.id,
        row.id,
        TriageIn(
            outcome=OutcomeCategory(kind="category", category_id=power),
            remember=_cat(
                "edp comercial",
                power,
                month_shift=MonthShift(months_earlier=2),
                adopt_ids=[row.id],
            ),
        ),
    )
    await db.refresh(row)
    await db.refresh(bystander)
    assert out.applied == 0
    assert (row.triage_source, row.counts_in_month) == ("rule", date(2026, 5, 1))
    assert (bystander.triage_source, bystander.counts_in_month) == ("manual", None)


async def test_every_adoptable_id_comes_back_beyond_the_rows_shown_and_saving_takes_them_all(
    household: Household, db: AsyncSession
) -> None:
    power = await category(db, household, "Electricity")
    a = await bank_account(household, db, uid="uid-many")
    rows = [
        await add_tx(
            db,
            a,
            "-1.00",
            date(2026, 6, 1) + timedelta(days=i),
            counterparty="EDP Comercial",
            classification="categorised",
            category_id=power,
            triage_source="manual",
        )
        for i in range(55)
    ]
    out = await rules.preview(db, household.id, _edp_preview(power), today=TODAY)
    assert (len(out.adoptable), out.adoptable_total) == (50, 55)
    assert set(out.adoptable_ids) == {r.id for r in rows}
    assert [r.id for r in out.adoptable] == [r.id for r in reversed(rows[5:])]  # newest 50
    rule, applied = await rules.create_rule(
        db,
        household.id,
        household.id,
        _cat(
            "edp comercial",
            power,
            month_shift=MonthShift(months_earlier=2),
            adopt_ids=out.adoptable_ids,
        ),
    )
    assert set(applied) == {r.id for r in rows}


def _transfer_rule(**kw: object) -> RuleIn:
    return RuleIn(
        pattern="edp comercial", action="transfer", month_shift=MonthShift(months_earlier=2), **kw
    )  # type: ignore[arg-type]


async def test_a_hand_paired_transfer_is_never_adopted(
    household: Household, db: AsyncSession
) -> None:
    free = await _hand_sorted(db, household, None, date(2026, 7, 12), classification="transfer")
    a = await bank_account(household, db, uid="uid-pair")
    peer = await add_tx(db, a, "62.00", date(2026, 7, 12), counterparty="Elsewhere")
    paired = await _hand_sorted(db, household, None, date(2026, 7, 13), classification="transfer")
    await tx.pair_transfer(db, household.id, paired.id, peer.id, source="manual")
    await db.refresh(paired)
    assert paired.transfer_peer_id == peer.id
    out = await rules.preview(
        db,
        household.id,
        RulePreviewIn(
            pattern="edp comercial", action="transfer", month_shift=MonthShift(months_earlier=2)
        ),
        today=TODAY,
    )
    assert out.adoptable_ids == [free.id]  # the paired one is absent
    _, applied = await rules.create_rule(
        db, household.id, household.id, _transfer_rule(adopt_ids=[free.id, paired.id])
    )
    await db.refresh(paired)
    await db.refresh(free)
    assert applied.adopted == [free.id]
    assert (free.triage_source, free.counts_in_month) == ("rule", date(2026, 5, 1))
    assert (paired.triage_source, paired.transfer_peer_id) == ("manual", peer.id)


async def test_an_exclude_rule_adopts_hand_excluded_entries(
    household: Household, db: AsyncSession
) -> None:
    row = await _hand_sorted(db, household, None, date(2026, 7, 12), classification="excluded")
    kept = await _hand_sorted(db, household, None, date(2026, 7, 13), classification="transfer")
    _, applied = await rules.create_rule(
        db,
        household.id,
        household.id,
        RuleIn(
            pattern="edp comercial",
            action="exclude",
            month_shift=MonthShift(months_earlier=2),
            adopt_ids=[row.id, kept.id],
        ),
    )
    await db.refresh(row)
    await db.refresh(kept)
    assert applied.adopted == [row.id]
    assert (row.triage_source, row.counts_in_month) == ("rule", date(2026, 5, 1))
    assert kept.triage_source == "manual"


async def test_adopted_counts_only_what_was_adopted(household: Household, db: AsyncSession) -> None:
    power = await category(db, household, "Electricity")
    a = await bank_account(household, db, uid="uid-unsorted")
    unsorted = await add_tx(db, a, "-1.00", date(2026, 7, 12), counterparty="EDP Comercial")
    # Sent as an adopt id, but unsorted: the rule sorts it, it is not an adoption.
    _, applied = await rules.create_rule(
        db,
        household.id,
        household.id,
        _cat("edp comercial", power, adopt_ids=[unsorted.id]),
    )
    assert (list(applied), applied.adopted, applied.newly_sorted) == ([unsorted.id], [], 1)


def _eur(value: str) -> RuleAmount:
    return RuleAmount(value=Decimal(value), currency="EUR")


async def test_a_rule_with_an_amount_takes_its_amount_from_a_text_only_rule(
    household: Household, db: AsyncSession
) -> None:
    a = await bank_account(household, db)
    films = await category(db, household, "Films")
    subs = await category(db, household, "Subscriptions")
    day = date(2026, 9, 3)
    basic = await add_tx(db, a, "-9.99", day, counterparty="Streamly", remittance=None)
    family = await add_tx(db, a, "-15.99", day, counterparty="Streamly", remittance=None)
    refund = await add_tx(db, a, "9.99", day, counterparty="Streamly", remittance=None)
    plain, _ = await rules.create_rule(db, household.id, household.id, _cat("streamly", subs))
    assert {basic.rule_id, family.rule_id, refund.rule_id} == {plain.id}
    priced, applied = await rules.create_rule(
        db, household.id, household.id, _cat("streamly", films, amount=_eur("-9.99"))
    )
    assert priced.amount == _eur("-9.99")
    # The -9.99 charge moves to the more specific rule; its +9.99 refund and the other price stay.
    assert (basic.category_id, basic.rule_id) == (films, priced.id)
    assert (family.rule_id, refund.rule_id) == (plain.id, plain.id)
    assert applied == []  # nothing was still to categorise


async def test_new_entries_go_to_the_rule_with_their_amount(
    household: Household, db: AsyncSession
) -> None:
    a = await bank_account(household, db)
    films = await category(db, household, "Films")
    subs = await category(db, household, "Subscriptions")
    plain, _ = await rules.create_rule(db, household.id, household.id, _cat("streamly", subs))
    priced, _ = await rules.create_rule(
        db, household.id, household.id, _cat("streamly", films, amount=_eur("-9.99"))
    )
    day = date(2026, 9, 3)
    hit = await add_tx(db, a, "-9.99", day, counterparty="Streamly", remittance=None)
    miss = await add_tx(db, a, "-4.99", day, counterparty="Streamly", remittance=None)
    await rules.apply_rules(db, household.id, ids=[hit.id, miss.id])
    assert (hit.rule_id, miss.rule_id) == (priced.id, plain.id)


async def test_saving_a_text_only_rule_still_takes_no_other_rules_entries(
    household: Household, db: AsyncSession
) -> None:
    a = await bank_account(household, db)
    films = await category(db, household, "Films")
    subs = await category(db, household, "Subscriptions")
    row = await add_tx(
        db, a, "-9.99", date(2026, 9, 3), counterparty="Streamly Premium", remittance=None
    )
    first, _ = await rules.create_rule(db, household.id, household.id, _cat("streamly", subs))
    await rules.create_rule(db, household.id, household.id, _cat("streamly premium", films))
    assert row.rule_id == first.id


async def test_one_pattern_takes_one_rule_per_amount(
    household: Household, db: AsyncSession
) -> None:
    await rules.create_rule(
        db, household.id, household.id, RuleIn(pattern="streamly", action="exclude")
    )
    await rules.create_rule(
        db,
        household.id,
        household.id,
        RuleIn(pattern="streamly", action="exclude", amount=_eur("-9.99")),
    )
    with pytest.raises(Conflict, match="pattern and amount"):
        await rules.create_rule(
            db,
            household.id,
            household.id,
            RuleIn(pattern="Streamly", action="exclude", amount=_eur("-9.990")),
        )


async def test_a_patch_sets_or_clears_an_amount_and_a_label_only_when_sent(
    household: Household, db: AsyncSession
) -> None:
    out, _ = await rules.create_rule(
        db,
        household.id,
        household.id,
        RuleIn(pattern="northwind energy", action="exclude", label="  Electricity bill  "),
    )
    assert out.label == "Electricity bill"
    priced, _ = await rules.update_rule(
        db, household.id, household.id, out.id, RulePatch(amount=_eur("-61.02"))
    )
    assert (priced.amount, priced.label) == (_eur("-61.02"), "Electricity bill")
    kept, _ = await rules.update_rule(
        db, household.id, household.id, out.id, RulePatch(enabled=False)
    )
    assert (kept.amount, kept.label) == (_eur("-61.02"), "Electricity bill")
    cleared, _ = await rules.update_rule(
        db, household.id, household.id, out.id, RulePatch(amount=None, label="   ")
    )
    assert (cleared.amount, cleared.label) == (None, None)


async def test_preview_with_an_amount_counts_and_takes_only_that_amount(
    household: Household, db: AsyncSession
) -> None:
    a = await bank_account(household, db)
    subs = await category(db, household, "Subscriptions")
    await add_tx(
        db, a, "-9.99", TODAY - timedelta(days=3), counterparty="Streamly", remittance=None
    )
    await add_tx(
        db, a, "-15.99", TODAY - timedelta(days=2), counterparty="Streamly", remittance=None
    )
    await rules.create_rule(db, household.id, household.id, _cat("streamly", subs))
    out = await rules.preview(
        db,
        household.id,
        RulePreviewIn(pattern="streamly", action="exclude", amount=_eur("-9.99")),
        today=TODAY,
    )
    # One hit, which the text-only rule sorted. Saving would take it, so it isn't "won't change".
    assert (out.matches, out.already_sorted) == (1, 0)


async def test_a_priced_save_leaves_same_amount_entries_it_does_not_win(
    household: Household, db: AsyncSession
) -> None:
    a = await bank_account(household, db)
    gym, _ = await rules.create_rule(
        db, household.id, household.id, RuleIn(pattern="acme gym", action="exclude", enabled=False)
    )
    # Sorted by a rule that is now disabled: that rule still owns it.
    row = await add_tx(
        db,
        a,
        "-30.00",
        date(2026, 9, 3),
        counterparty="Acme Gym",
        remittance=None,
        classification="excluded",
        triage_source="rule",
        rule_id=gym.id,
    )
    await rules.create_rule(
        db,
        household.id,
        household.id,
        RuleIn(pattern="village butcher", action="exclude", amount=_eur("-30.00")),
    )
    assert (row.classification, row.rule_id) == ("excluded", gym.id)


async def test_a_suggestion_after_a_clear_comes_from_the_rule_with_the_amount(
    household: Household, db: AsyncSession
) -> None:
    a = await bank_account(household, db)
    films, music, subs, other = [
        await category(db, household, n) for n in ("Films", "Music", "Subscriptions", "Other")
    ]
    row = await add_tx(db, a, "-9.99", date(2026, 9, 3), counterparty="Streamly", remittance=None)
    await rules.create_rule(
        db, household.id, household.id, _cat("streamly", subs, other, apply=False)
    )
    priced, _ = await rules.create_rule(
        db,
        household.id,
        household.id,
        _cat("streamly", films, music, amount=_eur("-9.99"), apply=False),
    )
    suggesting = await rules.suggest_after_clear(db, household.id, [row.id])
    assert suggesting[row.id].id == priced.id
    assert row.suggested_rule_id == priced.id


async def test_a_priced_rule_can_adopt_a_hand_sorted_entry_a_longer_pattern_would_win(
    household: Household, db: AsyncSession
) -> None:
    a = await bank_account(household, db)
    films = await category(db, household, "Films")
    subs = await category(db, household, "Subscriptions")
    await rules.create_rule(
        db, household.id, household.id, _cat("streamly films", subs, apply=False)
    )
    row = await add_tx(
        db,
        a,
        "-9.99",
        TODAY - timedelta(days=3),
        counterparty="Streamly Films",
        remittance=None,
        classification="categorised",
        category_id=films,
        triage_source="manual",
    )
    out = await rules.preview(
        db,
        household.id,
        RulePreviewIn(
            pattern="streamly",
            action="categorise",
            category_ids=[films],
            amount=_eur("-9.99"),
            month_shift=MonthShift(months_earlier=1),
        ),
        today=TODAY,
    )
    assert out.adoptable_ids == [row.id]


async def test_preview_overlaps_carry_each_rules_label_and_amount(
    household: Household, db: AsyncSession
) -> None:
    await rules.create_rule(
        db, household.id, household.id, RuleIn(pattern="streamly", action="exclude")
    )
    await rules.create_rule(
        db,
        household.id,
        household.id,
        RuleIn(pattern="streamly", action="exclude", amount=_eur("-9.99"), label="Streamly films"),
    )
    out = await rules.preview(
        db, household.id, RulePreviewIn(pattern="streamly premium"), today=TODAY
    )
    assert sorted(((o.label, o.amount) for o in out.overlaps), key=lambda o: o[0] or "") == [
        (None, None),
        ("Streamly films", _eur("-9.99")),
    ]


async def test_preview_counts_a_taken_entry_its_shift_would_move(
    household: Household, db: AsyncSession
) -> None:
    a = await bank_account(household, db)
    subs = await category(db, household, "Subscriptions")
    await add_tx(
        db, a, "-9.99", TODAY - timedelta(days=3), counterparty="Streamly", remittance=None
    )
    await rules.create_rule(db, household.id, household.id, _cat("streamly", subs))
    body = RulePreviewIn(
        pattern="streamly",
        action="exclude",
        amount=_eur("-9.99"),
        month_shift=MonthShift(months_earlier=1),
    )
    out = await rules.preview(db, household.id, body, today=TODAY)
    assert out.moves_month == 1
    kept = await rules.preview(
        db, household.id, body.model_copy(update={"apply": False}), today=TODAY
    )
    assert kept.moves_month == 0


async def test_a_priced_save_leaves_a_persons_pick_among_another_rules_options(
    household: Household, db: AsyncSession
) -> None:
    a = await bank_account(household, db)
    films, subs, other = [await category(db, household, n) for n in ("Films", "Subs", "Other")]
    row = await add_tx(db, a, "-9.99", date(2026, 9, 3), counterparty="Streamly", remittance=None)
    shortlist, _ = await rules.create_rule(
        db, household.id, household.id, _cat("streamly", subs, other)
    )
    await service.triage_one(
        db,
        household.id,
        household.id,
        row.id,
        TriageIn(outcome=OutcomeCategory(kind="category", category_id=other)),
    )
    await db.refresh(row)
    assert (row.triage_source, row.rule_id, row.suggested_rule_id) == (
        "rule",
        shortlist.id,
        shortlist.id,
    )
    await rules.create_rule(
        db, household.id, household.id, _cat("streamly", films, amount=_eur("-9.99"))
    )
    await db.refresh(row)
    assert (row.category_id, row.rule_id) == (other, shortlist.id)


async def test_a_priced_save_leaves_a_pick_of_a_suggestion_brought_back_by_a_clear(
    household: Household, db: AsyncSession
) -> None:
    a = await bank_account(household, db)
    films = await category(db, household, "Films")
    subs = await category(db, household, "Subscriptions")
    row = await add_tx(db, a, "-9.99", date(2026, 9, 3), counterparty="Streamly", remittance=None)
    plain, _ = await rules.create_rule(db, household.id, household.id, _cat("streamly", subs))
    await service.clear(db, household.id, row.id)
    await service.triage_one(
        db,
        household.id,
        household.id,
        row.id,
        TriageIn(outcome=OutcomeCategory(kind="category", category_id=subs)),
    )
    await db.refresh(row)
    assert (row.triage_source, row.rule_id, row.suggested_rule_id) == ("rule", plain.id, plain.id)
    priced_body = _cat("streamly", films, amount=_eur("-9.99"))
    preview = await rules.preview(
        db,
        household.id,
        RulePreviewIn(
            pattern="streamly",
            action="categorise",
            category_ids=[films],
            amount=_eur("-9.99"),
        ),
        today=date(2026, 9, 30),
    )
    assert preview.already_sorted == 1  # the person's pick won't change
    await rules.create_rule(db, household.id, household.id, priced_body)
    await db.refresh(row)
    assert (row.category_id, row.rule_id) == (subs, plain.id)


async def test_a_priced_shortlist_rule_takes_nothing_and_its_preview_says_so(
    household: Household, db: AsyncSession
) -> None:
    a = await bank_account(household, db)
    films, music, subs = [await category(db, household, n) for n in ("Films", "Music", "Subs")]
    row = await add_tx(
        db, a, "-9.99", TODAY - timedelta(days=3), counterparty="Streamly", remittance=None
    )
    plain, _ = await rules.create_rule(db, household.id, household.id, _cat("streamly", subs))
    body = RulePreviewIn(
        pattern="streamly",
        action="categorise",
        category_ids=[films, music],
        amount=_eur("-9.99"),
        month_shift=MonthShift(months_earlier=1),
    )
    out = await rules.preview(db, household.id, body, today=TODAY)
    assert (out.already_sorted, out.moves_month) == (1, 0)
    await rules.create_rule(
        db,
        household.id,
        household.id,
        _cat(
            "streamly",
            films,
            music,
            amount=_eur("-9.99"),
            month_shift=MonthShift(months_earlier=1),
        ),
    )
    await db.refresh(row)
    assert (row.category_id, row.rule_id) == (subs, plain.id)


def test_a_label_is_trimmed_before_its_length_is_checked() -> None:
    padded = RuleIn(pattern="acme gym", action="exclude", label=f"  {'x' * 80}  ")
    assert padded.label == "x" * 80
    assert RuleIn(pattern="acme gym", action="exclude", label="   ").label is None
    assert RulePatch(label=f" {'y' * 80} ").label == "y" * 80
    with pytest.raises(ValueError):
        RuleIn(pattern="acme gym", action="exclude", label="x" * 81)
