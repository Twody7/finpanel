"""Reading a month × category spreadsheet into a neutral grid. Nothing here touches the DB.

The upload is untrusted: the size is checked before anything is parsed, an .xlsx is checked
for zip expansion before openpyxl opens it, and openpyxl parses XML through defusedxml
(installed alongside it, which openpyxl detects). Numbers become Decimal through their string
form and are rounded to cents, so a float from a cell never reaches arithmetic.
"""

from __future__ import annotations

import csv
import io
import re
import zipfile
from collections.abc import Mapping
from dataclasses import dataclass
from datetime import date, datetime
from decimal import ROUND_HALF_UP, Decimal, InvalidOperation
from itertools import zip_longest
from typing import Literal

import openpyxl
from openpyxl.utils import get_column_letter

from finpanel.modules.expenses.months import month_of, month_year_of

MAX_FILE_BYTES = 1_048_576
MAX_UNCOMPRESSED = 20 * 1_048_576
MAX_ROWS = 60
MAX_COLS = 40
MAX_SHEETS = 20
# How far to look for data. Comfortably above the limits so a sheet that exceeds them is
# reported as too big instead of being silently cut.
_SCAN_ROWS = 500
_SCAN_COLS = 100
# How far past the scan window to look for stray values before giving up. Formatting or a chart
# anchor can stretch a sheet's declared size to Excel's limits; only real values count.
_OVERFLOW_ROWS = 5000
_OVERFLOW_COLS = 200
_CENT = Decimal("0.01")
UNREADABLE = "Couldn't read this file — save it as .xlsx or .csv and try again"

_MONTH_NAMES = (
    "January", "February", "March", "April", "May", "June",
    "July", "August", "September", "October", "November", "December",
)  # fmt: skip
Cell = str | Decimal | date | None
Orientation = Literal["columns", "rows"]


class ImportFileError(Exception):
    pass


class _Formula:
    """A formula cell with no saved result. Distinct from an empty cell on purpose."""


_FORMULA = _Formula()


@dataclass(frozen=True)
class Header:
    index: int
    text: str
    month: int | None
    year: int | None = None


@dataclass(frozen=True)
class Line:
    label: str
    values: dict[int, Decimal]
    formula_cells: tuple[str, ...]
    unreadable_cells: tuple[str, ...]


@dataclass(frozen=True)
class ParsedSheet:
    name: str
    orientation: Orientation
    headers: list[Header]
    lines: list[Line]
    warnings: list[str]


@dataclass(frozen=True)
class ParsedFile:
    kind: Literal["xlsx", "csv"]
    sheets: list[ParsedSheet]
    delimiter: str | None
    decimal_separator: str


# A grid keeps each cell's original (row, column) so addresses survive trimming and rotation.
@dataclass(frozen=True)
class _Grid:
    name: str
    cells: list[list[Cell | _Formula]]
    top: int
    left: int


def parse_upload(
    file_name: str,
    data: bytes,
    *,
    decimal_separator: str,
    orientations: Mapping[str, str] | None = None,
) -> ParsedFile:
    if len(data) > MAX_FILE_BYTES:
        raise ImportFileError("The file is larger than 1 MB")
    lower = file_name.lower()
    delimiter: str | None = None
    if lower.endswith(".xlsx"):
        kind: Literal["xlsx", "csv"] = "xlsx"
        grids = _read_xlsx(data)
    elif lower.endswith(".csv"):
        kind = "csv"
        grid, delimiter = _read_csv(data)
        grids = [grid]
    else:
        raise ImportFileError("Choose an .xlsx or .csv file")
    overrides = orientations or {}
    sheets = [_shape(g, decimal_separator, overrides.get(g.name)) for g in grids]
    return ParsedFile(kind, sheets, delimiter, decimal_separator)


def _xlsx_cell(value: object) -> Cell:
    if value is None:
        return None
    if isinstance(value, bool):
        return str(value)
    if isinstance(value, int | float | Decimal):
        return Decimal(str(value))
    if isinstance(value, datetime):
        return value.date()
    if isinstance(value, date):
        return value
    text = str(value).strip()
    return text or None


def _read_xlsx(data: bytes) -> list[_Grid]:
    try:
        with zipfile.ZipFile(io.BytesIO(data)) as zf:
            expanded = sum(info.file_size for info in zf.infolist())
    except zipfile.BadZipFile as exc:
        raise ImportFileError(UNREADABLE) from exc
    if expanded > MAX_UNCOMPRESSED:
        raise ImportFileError("The file unpacks to more than 20 MB")
    try:
        values = openpyxl.load_workbook(io.BytesIO(data), read_only=True, data_only=True)
        formulas = openpyxl.load_workbook(io.BytesIO(data), read_only=True, data_only=False)
    except Exception as exc:  # openpyxl raises a zoo of types for malformed packages
        raise ImportFileError(UNREADABLE) from exc
    try:
        if len(values.sheetnames) > MAX_SHEETS:
            raise ImportFileError(f"The file has more than {MAX_SHEETS} sheets")
        grids = []
        for name in values.sheetnames:
            ws_v, ws_f = values[name], formulas[name]
            # The declared dimension (max_row/max_column) counts styled cells and chart anchors,
            # so a workbook with a coloured column or an embedded chart looks enormous. Read
            # the bounded window and reject only real values found outside it.
            if _has_values_outside_window(ws_v):
                raise ImportFileError(
                    f"Sheet '{name}' has more than {MAX_ROWS} rows or {MAX_COLS} columns"
                )
            rows: list[list[Cell | _Formula]] = []
            pairs = zip_longest(
                ws_v.iter_rows(max_row=_SCAN_ROWS, max_col=_SCAN_COLS, values_only=True),
                ws_f.iter_rows(max_row=_SCAN_ROWS, max_col=_SCAN_COLS, values_only=True),
                fillvalue=(),
            )
            for row_v, row_f in pairs:
                cells: list[Cell | _Formula] = []
                for v, f in zip_longest(row_v, row_f):
                    if v is None and isinstance(f, str) and f.startswith("="):
                        cells.append(_FORMULA)
                    else:
                        cells.append(_xlsx_cell(v))
                rows.append(cells)
            grids.append(_trim(name, rows))
        return grids
    finally:
        values.close()
        formulas.close()


def _has_values_outside_window(ws: object) -> bool:
    below = ws.iter_rows(  # type: ignore[attr-defined]
        min_row=_SCAN_ROWS + 1,
        max_row=_SCAN_ROWS + _OVERFLOW_ROWS,
        max_col=_SCAN_COLS + _OVERFLOW_COLS,
        values_only=True,
    )
    right = ws.iter_rows(  # type: ignore[attr-defined]
        max_row=_SCAN_ROWS,
        min_col=_SCAN_COLS + 1,
        max_col=_SCAN_COLS + _OVERFLOW_COLS,
        values_only=True,
    )
    return any(v is not None for rows in (below, right) for row in rows for v in row)


def _read_csv(data: bytes) -> tuple[_Grid, str]:
    try:
        text = data.decode("utf-8-sig")
    except UnicodeDecodeError:
        try:
            text = data.decode("cp1252")  # what Excel writes for "CSV" on a Portuguese Windows
        except UnicodeDecodeError as exc:
            raise ImportFileError(UNREADABLE) from exc
    sample = text[:4096]
    try:
        delimiter = csv.Sniffer().sniff(sample, delimiters=",;\t").delimiter
    except csv.Error:
        delimiter = ";" if sample.count(";") > sample.count(",") else ","
    rows: list[list[Cell | _Formula]] = []
    try:
        for n, record in enumerate(csv.reader(io.StringIO(text), delimiter=delimiter)):
            if n >= _SCAN_ROWS:
                raise ImportFileError(f"The file has more than {MAX_ROWS} rows")
            rows.append([cell.strip() or None for cell in record[:_SCAN_COLS]])
    except csv.Error as exc:
        raise ImportFileError(UNREADABLE) from exc
    return _trim("CSV", rows), delimiter


def _trim(name: str, rows: list[list[Cell | _Formula]]) -> _Grid:
    filled = [(r, c) for r, row in enumerate(rows) for c, v in enumerate(row) if v is not None]
    if not filled:
        return _Grid(name, [[None]], 0, 0)
    top, bottom = min(r for r, _ in filled), max(r for r, _ in filled)
    left, right = min(c for _, c in filled), max(c for _, c in filled)
    if bottom - top + 1 > MAX_ROWS + 1 or right - left + 1 > MAX_COLS + 1:
        raise ImportFileError(f"Sheet '{name}' has more than {MAX_ROWS} rows or {MAX_COLS} columns")
    cells = [
        [(row[c] if c < len(row) else None) for c in range(left, right + 1)]
        for row in rows[top : bottom + 1]
    ]
    return _Grid(name, cells, top, left)


def _text(cell: Cell | _Formula) -> str:
    if cell is None or isinstance(cell, _Formula):
        return ""
    if isinstance(cell, date):
        return cell.isoformat()
    return str(cell)


_WHITESPACE = re.compile(r"\s")


def _number(text: str, decimal_separator: str) -> Decimal | None:
    # \s covers the no-break (U+00A0) and narrow no-break (U+202F) spaces Excel and Intl emit.
    cleaned = _WHITESPACE.sub("", text).replace("\u20ac", "").replace("$", "")
    if cleaned in ("", "-"):
        return None
    negative = cleaned.startswith("(") and cleaned.endswith(")")
    cleaned = cleaned.strip("()")
    thousands = "." if decimal_separator == "," else ","
    dec, sep = re.escape(decimal_separator), re.escape(thousands)
    # Thousands separators are only valid in groups of exactly three digits.
    pattern = rf"^[+-]?(\d+|\d{{1,3}}({sep}\d{{3}})+)({dec}\d+)?$"
    if not re.match(pattern, cleaned):
        raise ValueError(text)
    value = Decimal(cleaned.replace(thousands, "").replace(decimal_separator, "."))
    return -value if negative else value


def _value(cell: Cell, decimal_separator: str) -> Decimal | None:
    if cell is None:
        return None
    if isinstance(cell, Decimal):
        raw = cell
    elif isinstance(cell, date):
        raise ValueError("a date is not an amount")
    else:
        parsed = _number(cell, decimal_separator)
        if parsed is None:
            return None
        raw = parsed
    try:
        return raw.quantize(_CENT, rounding=ROUND_HALF_UP)
    except InvalidOperation as exc:
        raise ValueError(str(cell)) from exc


# Title rows can sit above the months; the header is looked for this far down (or across).
_HEADER_SCAN = 10


def _is_month(cell: Cell | _Formula) -> bool:
    return not isinstance(cell, _Formula) and month_of(cell) is not None


def _header_row(rows: list[list[Cell | _Formula]]) -> tuple[int, int]:
    """The row naming the most months near the top, and how many it names (earliest wins)."""
    best, best_count = 0, 0
    for r, row in enumerate(rows[:_HEADER_SCAN]):
        count = sum(1 for c in row if _is_month(c))
        if count > best_count:
            best, best_count = r, count
    return best, best_count


def _shape(grid: _Grid, decimal_separator: str, override: str | None) -> ParsedSheet:
    cells = grid.cells
    columns = [[row[c] if c < len(row) else None for row in cells] for c in range(len(cells[0]))]
    across = _header_row(cells)
    down = _header_row(columns)
    orientation: Orientation
    if override in ("columns", "rows"):
        orientation = override  # type: ignore[assignment]
    else:
        orientation = "rows" if down[1] > across[1] else "columns"
    oriented = cells if orientation == "columns" else columns
    header_row = (across if orientation == "columns" else down)[0]

    def at(r: int, c: int) -> tuple[Cell | _Formula, str]:
        """Cell at (r, c) of the oriented grid, and its address in the original sheet."""
        src_r, src_c = (r, c) if orientation == "columns" else (c, r)
        row = cells[src_r] if src_r < len(cells) else []
        value = row[src_c] if src_c < len(row) else None
        return value, f"{get_column_letter(grid.left + src_c + 1)}{grid.top + src_r + 1}"

    # Months from the very first column leave no room for labels: the sheet is one series,
    # named by the title above it (or by the sheet itself).
    months_at = [c for c, v in enumerate(oriented[header_row]) if _is_month(v)]
    label_col: int | None = None if months_at and months_at[0] == 0 else 0
    title = next(
        (t for r in range(header_row) if (t := _text(at(r, 0)[0]).strip())),
        grid.name,
    )
    width = len(cells[0]) if orientation == "columns" else len(cells)
    height = len(cells) if orientation == "columns" else len(cells[0])
    headers: list[Header] = []
    warnings: list[str] = []
    taken: set[tuple[int, int | None]] = set()
    first = 0 if label_col is None else label_col + 1
    for i in range(first, width):
        cell, _ = at(header_row, i)
        found = None if isinstance(cell, _Formula) else month_year_of(cell)
        month, year = found if found else (None, None)
        if month is not None and (month, year) in taken:
            # The same month twice (same year, or neither carrying one) is never summed: the
            # first column keeps it and the second is left for the user to place by hand.
            warnings.append(
                f"Two columns are both {_MONTH_NAMES[month - 1]}"
                f"{f' {year}' if year else ''}; the second is ignored — "
                "assign it by hand if needed."
            )
            month = None
        elif month is not None:
            taken.add((month, year))
        headers.append(Header(i, _text(cell), month, year if month is not None else None))
    lines: list[Line] = []
    for r in range(header_row + 1, height):
        if label_col is None:
            label = title if not lines else ""
        else:
            label = _text(at(r, label_col)[0]).strip()
        values: dict[int, Decimal] = {}
        formula: list[str] = []
        unreadable: list[str] = []
        for h in headers:
            cell, address = at(r, h.index)
            if isinstance(cell, _Formula):
                formula.append(address)
                continue
            try:
                value = _value(cell, decimal_separator)
            except ValueError:
                unreadable.append(address)
                continue
            if value is not None:
                values[h.index] = value
        if not (label or values or formula or unreadable):
            continue
        lines.append(Line(label or f"Row {r + 1}", values, tuple(formula), tuple(unreadable)))
    if not any(h.month for h in headers):
        warnings.append("No months were recognised in this sheet")
    return ParsedSheet(grid.name, orientation, headers, lines, warnings)
