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
from finpanel.modules.banking import transaction_service as tx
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
# Rows and columns that add the others up start skipped, so nothing is counted twice. One list
# for both, in the languages month names are recognised in (normalised: lower case, no accents).
_TOTAL_LABELS = {
    "total", "totals", "subtotal", "sum", "grand total",
    "totais", "soma", "subtotais",
    "suma", "totales",
    "somme", "sous total",
    "totale", "somma", "subtotale",
    "gesamt", "summe", "zwischensumme",
    "totaal", "som", "subtotaal",
}  # fmt: skip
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
                    ImportHeaderOut(
                        index=h.index,
                        text=h.text,
                        month=h.month,
                        year=h.year,
                        suggested_skip=h.month is None and normalise(h.text) in _TOTAL_LABELS,
                    )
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
    # The imported months come from the spreadsheet now: the bank transactions stored for
    # them are deleted (and bank sync no longer fetches them, see first_unimported_month).
    written = sorted({first_day for first_day, _ in totals})
    deleted = await tx.delete_in_months(session, household_id, written)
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
            "deleted_transactions": deleted,
        },
    )
    await session.flush()
    return ImportOut(year=body.year, months=[d.month for d in written], deleted=deleted)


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
