"""Turning a confirmed spreadsheet preview into stored month totals, and undoing it."""

from __future__ import annotations

import uuid
from collections import defaultdict
from collections.abc import Mapping
from datetime import date
from decimal import Decimal

from sqlalchemy import delete, exists, func, select, tuple_
from sqlalchemy.ext.asyncio import AsyncSession

from finpanel.core.audit import record as audit
from finpanel.core.errors import Conflict, NotFound
from finpanel.modules.categories import service as categories
from finpanel.modules.expenses import importer
from finpanel.modules.expenses.errors import Unprocessable
from finpanel.modules.expenses.models import ExpenseImport, ImportedMonthTotal
from finpanel.modules.expenses.normalise import normalise
from finpanel.modules.expenses.schemas import (
    ImportHeaderOut,
    ImportIn,
    ImportLineOut,
    ImportOut,
    ImportPreviewOut,
    ImportSheetOut,
)
from finpanel.modules.household import service as household_service

# Numeric(18,4) holds below 1e14; many lines can sum into one category.
_MAX_TOTAL = Decimal("1e14")
_TOTAL_LABELS = {"total", "totals", "soma", "subtotal"}
_COMMA_LANGUAGES = {
    "pt", "de", "fr", "es", "it", "nl", "da", "fi", "sv", "nb", "pl", "cs", "ru", "tr",
}  # fmt: skip


def default_separator(locale: str, number_format: str) -> str:
    if number_format == "pt-PT":
        return ","
    if number_format == "en-US":
        return "."
    return "," if locale.split("-")[0].lower() in _COMMA_LANGUAGES else "."


async def preview(
    session: AsyncSession,
    file_name: str,
    data: bytes,
    *,
    decimal_separator: str | None,
    orientations: Mapping[str, str] | None,
) -> ImportPreviewOut:
    household = await household_service.require_household(session)
    sep = decimal_separator or default_separator(household.locale, household.number_format)
    try:
        parsed = importer.parse_upload(
            file_name, data, decimal_separator=sep, orientations=orientations
        )
    except importer.ImportFileError as exc:
        raise Unprocessable(str(exc)) from exc
    by_name = {normalise(c.name): c.id for c in await categories.list_categories(session)}
    sheets = []
    for sheet in parsed.sheets:
        lines = []
        for line in sheet.lines:
            key = normalise(line.label)
            lines.append(
                ImportLineOut(
                    label=line.label,
                    values={str(i): v for i, v in line.values.items()},
                    formula_cells=list(line.formula_cells),
                    unreadable_cells=list(line.unreadable_cells),
                    suggested_category_id=by_name.get(key),
                    suggested_skip=key in _TOTAL_LABELS,
                )
            )
        sheets.append(
            ImportSheetOut(
                name=sheet.name,
                orientation=sheet.orientation,
                headers=[
                    ImportHeaderOut(index=h.index, text=h.text, month=h.month, year=h.year)
                    for h in sheet.headers
                ],
                lines=lines,
                warnings=sheet.warnings,
            )
        )
    return ImportPreviewOut(
        kind=parsed.kind,
        delimiter=parsed.delimiter,
        decimal_separator=sep,
        sheets=sheets,
    )


async def commit(
    session: AsyncSession,
    household_id: uuid.UUID,
    actor_id: uuid.UUID,
    body: ImportIn,
    *,
    today: date,
) -> ImportOut:
    if any(date(body.year, m, 1) > date(today.year, today.month, 1) for m in body.months):
        raise Unprocessable("Future months cannot be imported")
    known = {c.id: c for c in await categories.list_categories(session, include_archived=True)}
    sheets_per_category: dict[uuid.UUID, set[str]] = defaultdict(set)
    for line in body.lines:
        cat = known.get(line.category_id)
        if cat is None:
            raise NotFound("Category not found")
        if cat.archived_at is not None:
            raise Conflict(f"'{cat.name}' is archived; restore it to import into it")
        sheets_per_category[line.category_id].add(line.sheet)
    for cid, sheets in sheets_per_category.items():
        if len(sheets) > 1:
            raise Conflict(f"'{known[cid].name}' comes from more than one sheet; choose one")
    totals: dict[tuple[date, uuid.UUID], Decimal] = defaultdict(lambda: Decimal("0"))
    for line in body.lines:
        sign = Decimal("1") if known[line.category_id].kind == "income" else Decimal("-1")
        for month, value in line.values.items():
            if month in body.months:
                totals[(date(body.year, month, 1), line.category_id)] += sign * value
    if not totals:
        raise Unprocessable("Nothing to import for the chosen months")
    if any(abs(t) >= _MAX_TOTAL for t in totals.values()):
        raise Unprocessable("An imported total is too large")
    household = await household_service.require_household(session)
    imp = ExpenseImport(
        household_id=household_id, file_name=body.file_name, year=body.year, created_by=actor_id
    )
    session.add(imp)
    await session.flush()
    await session.execute(
        delete(ImportedMonthTotal).where(
            ImportedMonthTotal.household_id == household_id,
            tuple_(ImportedMonthTotal.month, ImportedMonthTotal.category_id).in_(list(totals)),
        )
    )
    for (first_day, cid), amount in totals.items():
        session.add(
            ImportedMonthTotal(
                import_id=imp.id,
                household_id=household_id,
                month=first_day,
                category_id=cid,
                amount=amount,
                currency=household.base_currency,
            )
        )
    await session.flush()
    await _drop_empty_imports(session, household_id)
    await audit(
        session,
        "expenses.imported",
        actor_user_id=actor_id,
        target_type="expense_import",
        target_id=str(imp.id),
        metadata={
            "file_name": body.file_name,
            "year": body.year,
            "months": len(body.months),
            "rows": len(totals),
        },
    )
    await session.flush()
    return (await list_imports(session, household_id, only=imp.id))[0]


async def first_unimported_month(session: AsyncSession, household_id: uuid.UUID) -> date | None:
    """The first day after the last month whose totals were imported, or None."""
    last: date | None = (
        await session.execute(
            select(func.max(ImportedMonthTotal.month)).where(
                ImportedMonthTotal.household_id == household_id
            )
        )
    ).scalar_one()
    if last is None:
        return None
    return date(last.year + 1, 1, 1) if last.month == 12 else date(last.year, last.month + 1, 1)


async def _drop_empty_imports(session: AsyncSession, household_id: uuid.UUID) -> None:
    await session.execute(
        delete(ExpenseImport).where(
            ExpenseImport.household_id == household_id,
            ~exists().where(ImportedMonthTotal.import_id == ExpenseImport.id),
        )
    )


async def list_imports(
    session: AsyncSession, household_id: uuid.UUID, *, only: uuid.UUID | None = None
) -> list[ImportOut]:
    q = select(ExpenseImport).where(ExpenseImport.household_id == household_id)
    if only is not None:
        q = q.where(ExpenseImport.id == only)
    imports = list(
        (
            await session.execute(
                q.order_by(ExpenseImport.created_at.desc(), ExpenseImport.id.desc())
            )
        ).scalars()
    )
    rows = (
        await session.execute(
            select(ImportedMonthTotal).where(
                ImportedMonthTotal.import_id.in_([i.id for i in imports])
            )
        )
    ).scalars()
    months: dict[uuid.UUID, set[int]] = defaultdict(set)
    net: dict[uuid.UUID, Decimal] = defaultdict(lambda: Decimal("0"))
    for r in rows:
        months[r.import_id].add(r.month.month)
        net[r.import_id] += r.amount
    return [
        ImportOut(
            id=i.id,
            file_name=i.file_name,
            year=i.year,
            created_at=i.created_at,
            months=sorted(months[i.id]),
            net=net[i.id],
        )
        for i in imports
    ]


async def undo(
    session: AsyncSession, household_id: uuid.UUID, actor_id: uuid.UUID, import_id: uuid.UUID
) -> None:
    imp = await session.get(ExpenseImport, import_id)
    if imp is None or imp.household_id != household_id:
        raise NotFound("Import not found")
    await session.delete(imp)
    await audit(
        session,
        "expenses.import_undone",
        actor_user_id=actor_id,
        target_type="expense_import",
        target_id=str(import_id),
        metadata={},
    )
    await session.flush()
