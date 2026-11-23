"""Importing a year's workbook: one sheet per utility, a consumption row and a paid row.

Parsing is the Expenses import's (`expenses.imports.preview`), at four decimals. What is
written is only what the sheet holds: an empty cell never clears a stored value.
"""

from __future__ import annotations

import uuid
from collections.abc import Mapping
from datetime import date
from decimal import ROUND_HALF_UP, Decimal

from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from finpanel.core.audit import record as audit
from finpanel.core.errors import Conflict
from finpanel.modules.categories import service as categories
from finpanel.modules.expenses import imports as expenses_imports
from finpanel.modules.expenses.normalise import normalise
from finpanel.modules.household import service as household_service
from finpanel.modules.utilities.errors import Unprocessable
from finpanel.modules.utilities.models import UtilityMonth
from finpanel.modules.utilities.schemas import (
    UtilityImportChangeOut,
    UtilityImportIn,
    UtilityImportOut,
    UtilityImportPreviewOut,
)

QUANTUM = Decimal("0.0001")
# Numeric(18,4) holds below 1e14.
_MAX = Decimal("1e14")


async def preview(
    session: AsyncSession,
    file_name: str,
    data: bytes,
    *,
    decimal_separator: str | None,
    orientations: Mapping[str, str] | None,
) -> UtilityImportPreviewOut:
    parsed = await expenses_imports.preview(
        session,
        file_name,
        data,
        decimal_separator=decimal_separator,
        orientations=orientations,
        quantum=QUANTUM,
        suggest=False,
    )
    by_name = {
        normalise(c.name): c.id
        for c in await categories.list_categories(session)
        if c.is_utility and c.kind == "expense"
    }
    return UtilityImportPreviewOut(
        kind=parsed.kind,
        delimiter=parsed.delimiter,
        decimal_separator=parsed.decimal_separator,
        sheets=parsed.sheets,
        suggested={s.name: by_name.get(normalise(s.name)) for s in parsed.sheets},
    )


def _checked(
    values: dict[int, Decimal], *, last_month: int, negative_ok: bool
) -> dict[int, Decimal]:
    out: dict[int, Decimal] = {}
    for month, value in values.items():
        if not 1 <= month <= 12:
            raise Unprocessable("A month must be from 1 to 12")
        if month > last_month:
            raise Unprocessable("Future months cannot be imported")
        if not value.is_finite() or abs(value) >= _MAX:
            raise Unprocessable("A value is too large")
        if value < 0 and not negative_ok:
            raise Unprocessable("Consumption cannot be negative")
        rounded = value.quantize(QUANTUM, rounding=ROUND_HALF_UP)
        # Checked again once rounded: 99999999999999.99995 rounds up to 1e14.
        if abs(rounded) >= _MAX:
            raise Unprocessable("A value is too large")
        out[month] = rounded
    return out


async def commit(
    session: AsyncSession,
    household_id: uuid.UUID,
    actor_id: uuid.UUID,
    body: UtilityImportIn,
    *,
    today: date,
) -> UtilityImportOut:
    if body.year not in (today.year, today.year - 1):
        raise Unprocessable("Only this year or last year can be imported")
    last_month = today.month if body.year == today.year else 12
    seen: set[uuid.UUID] = set()
    prepared = []
    for sheet in body.sheets:
        consumption = _checked(sheet.consumption, last_month=last_month, negative_ok=False)
        paid = _checked(sheet.paid, last_month=last_month, negative_ok=True)
        prepared.append((sheet, consumption, paid))
    if not any(c or p for _, c, p in prepared):
        raise Unprocessable("Nothing to import")
    for sheet, consumption, _ in prepared:
        cat = await categories.get_for_household(session, household_id, sheet.category_id)
        if cat.id in seen:
            raise Conflict(f"'{cat.name}' comes from more than one sheet; choose one")
        seen.add(cat.id)
        if cat.archived_at is not None:
            raise Conflict(f"'{cat.name}' is archived; restore it to import into it")
        if cat.kind != "expense" or not cat.is_utility:
            raise Conflict(f"'{cat.name}' is not a utility")
        if consumption and not cat.unit:
            raise Conflict(f"Add a unit to {cat.name} first")
    currency = (await household_service.require_household(session)).base_currency
    stored = {
        (r.category_id, r.month): r
        for r in (
            await session.execute(
                select(UtilityMonth).where(
                    UtilityMonth.household_id == household_id,
                    UtilityMonth.category_id.in_(seen),
                    UtilityMonth.month.between(date(body.year, 1, 1), date(body.year, 12, 31)),
                )
            )
        ).scalars()
    }
    changes: list[UtilityImportChangeOut] = []
    writes: dict[tuple[uuid.UUID, date], dict[str, object]] = {}
    for sheet, consumption, paid in prepared:
        for month in sorted(set(consumption) | set(paid)):
            first = date(body.year, month, 1)
            row = stored.get((sheet.category_id, first))
            fields = writes.setdefault((sheet.category_id, first), {})
            key = f"{body.year}-{month:02d}"
            if month in consumption:
                new = consumption[month]
                old = row.consumption if row else None
                if old != new:
                    changes.append(
                        UtilityImportChangeOut(
                            category_id=sheet.category_id,
                            month=key,
                            field="consumption",
                            old=old,
                            new=new,
                            replaces_typed=old is not None
                            and row is not None
                            and row.consumption_source == "typed",
                        )
                    )
                    fields.update(consumption=new, consumption_source="import")
            if month in paid:
                new = paid[month]
                old = row.sheet_paid if row else None
                if old != new:
                    changes.append(
                        UtilityImportChangeOut(
                            category_id=sheet.category_id,
                            month=key,
                            field="paid",
                            old=old,
                            new=new,
                            replaces_typed=False,
                        )
                    )
                    fields.update(sheet_paid=new, sheet_paid_currency=currency)
    out = UtilityImportOut(year=body.year, written=len(changes), changes=changes)
    if body.dry_run:
        return out
    months = set()
    for (cid, first), fields in writes.items():
        if not fields:
            continue
        months.add(first)
        stmt = insert(UtilityMonth).values(
            household_id=household_id, category_id=cid, month=first, **fields
        )
        await session.execute(
            stmt.on_conflict_do_update(constraint="utility_month_uq", set_=fields)
        )
    await audit(
        session,
        "utilities.imported",
        actor_user_id=actor_id,
        target_type="utility_import",
        target_id=None,
        metadata={
            "file_name": body.file_name,
            "year": body.year,
            "utilities": len(seen),
            "months": len(months),
        },
    )
    await session.flush()
    return out
