from __future__ import annotations

import uuid
from datetime import date

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from finpanel.core.errors import AppError, Conflict, NotFound
from finpanel.modules.categories import service as categories
from finpanel.modules.expenses import rules
from finpanel.modules.expenses.schemas import RuleIn, RulePatch, RulePreviewIn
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
        db, household.id, household.id, _cat("Corner  Doce", food)
    )
    assert out.pattern == "corner grocer"
    assert applied == 1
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
    assert applied == 0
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
    assert applied == 0 and row.classification is None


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
    assert (out.matched_this_year, out.last_match, out.category_ids) == (
        2,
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
    assert (p.pattern, p.matches, p.unsorted_in_month, p.already_sorted) == ("corner grocer", 3, 1, 1)
    assert [o.pattern for o in p.overlaps] == ["corner"]
    assert len(p.samples) == 3
