"""Reading a month × category spreadsheet into a neutral grid. Nothing here touches the DB.

The upload is untrusted: the size is checked before anything is parsed, an .xlsx is checked
for zip expansion before openpyxl opens it, and openpyxl parses XML through defusedxml
(installed alongside it, which openpyxl detects). Numbers become Decimal through their string
form and are rounded to cents (or the caller's quantum), so a float from a cell never reaches
arithmetic.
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

MAX_FILE_BYTES = 5 * 1_048_576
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
CENT = Decimal("0.01")
_CENT = CENT
UNREADABLE = "Couldn't read this file — save it as .xlsx or .csv and try again"

Cell = str | Decimal | date | None
Orientation = Literal["columns", "rows"]


class ImportFileError(Exception):
    pass


class _Formula:
    """A formula cell with no saved result. Distinct from an empty cell on purpose."""


_FORMULA = _Formula()


@dataclass(frozen=True)
class Header:
    """One column of the sheet as shown (a row, when months go down): its letter or number."""

    index: int
    text: str


@dataclass(frozen=True)
class Line:
    """One row as shown: its numbers by column, its other cells as text, and a label to match.

    The label is the row's first text cell. Which column holds which month is the person's
    choice in the wizard: nothing here guesses it from words, in any language.
    """

    label: str
    values: dict[int, Decimal]
    texts: dict[int, str]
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
    quantum: Decimal = _CENT,
) -> ParsedFile:
    if len(data) > MAX_FILE_BYTES:
        raise ImportFileError("The file is larger than 5 MB")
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
    sheets = [_shape(g, decimal_separator, overrides.get(g.name), quantum) for g in grids]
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
        raise ImportFileError(
            "The file unpacks to more than 20 MB. Save just the sheet you want to import as "
            ".csv, then choose that file."
        )
    try:
        values = openpyxl.load_workbook(io.BytesIO(data), read_only=True, data_only=True)
        formulas = openpyxl.load_workbook(io.BytesIO(data), read_only=True, data_only=False)
    except Exception as exc:  # openpyxl raises a zoo of types for malformed packages
        raise ImportFileError(UNREADABLE) from exc
    try:
        # Worksheets only: a chart sheet holds a chart and no cells, so there is nothing in it
        # to import (and it has no iter_rows). It does not count toward MAX_SHEETS either.
        sheets = values.worksheets
        if not sheets:
            raise ImportFileError("The file has no worksheets to import (only chart sheets)")
        if len(sheets) > MAX_SHEETS:
            raise ImportFileError(f"The file has more than {MAX_SHEETS} sheets")
        formula_sheets = {ws.title: ws for ws in formulas.worksheets}
        grids = []
        for ws_v in sheets:
            name = ws_v.title
            ws_f = formula_sheets[name]
            # The declared dimension (max_row/max_column) counts styled cells and chart anchors,
            # so a workbook with a coloured column or an embedded chart looks enormous. Read
            # the bounded window and reject only real values found outside it.
            if _has_values_outside_window(ws_v):
                raise ImportFileError(
                    f"Sheet '{name}' has more than {MAX_ROWS} rows or {MAX_COLS} columns"
                )
            grids.append(_trim(name, _read_rows(ws_v, ws_f)))
        return grids
    except ImportFileError:
        raise
    except Exception as exc:  # read-only sheets parse lazily: a bad cell fails mid-walk
        raise ImportFileError(UNREADABLE) from exc
    finally:
        values.close()
        formulas.close()


def _read_rows(ws_v: object, ws_f: object) -> list[list[Cell | _Formula]]:
    rows: list[list[Cell | _Formula]] = []
    pairs = zip_longest(
        ws_v.iter_rows(max_row=_SCAN_ROWS, max_col=_SCAN_COLS, values_only=True),  # type: ignore[attr-defined]
        ws_f.iter_rows(max_row=_SCAN_ROWS, max_col=_SCAN_COLS, values_only=True),  # type: ignore[attr-defined]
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
    return rows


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


def _value(cell: Cell, decimal_separator: str, quantum: Decimal = _CENT) -> Decimal | None:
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
        return raw.quantize(quantum, rounding=ROUND_HALF_UP)
    except InvalidOperation as exc:
        raise ValueError(str(cell)) from exc


# Text that tries to be a number (digits and number punctuation only, at least one digit): when
# it cannot be read it is reported, while words are simply text. Checked in linear time (a
# pattern with `\d` on both sides of a `\d` tried every split of a long digit run), and only
# on cells no longer than any amount: a longer one is text.
_NUMBER_CHARS = re.compile(r"[\d\s.,()+\-\u20ac$\u00a0\u202f]*")
_DIGIT = re.compile(r"\d")
_LONGEST_NUMBER = 64


def _numeric_looking(text: str) -> bool:
    return (
        len(text) <= _LONGEST_NUMBER
        and _NUMBER_CHARS.fullmatch(text) is not None
        and _DIGIT.search(text) is not None
    )


def _shape(
    grid: _Grid, decimal_separator: str, override: str | None, quantum: Decimal = _CENT
) -> ParsedSheet:
    cells = grid.cells
    orientation: Orientation = "rows" if override == "rows" else "columns"

    def at(r: int, c: int) -> tuple[Cell | _Formula, str]:
        """Cell at (r, c) of the oriented grid, and its address in the original sheet."""
        src_r, src_c = (r, c) if orientation == "columns" else (c, r)
        row = cells[src_r] if src_r < len(cells) else []
        value = row[src_c] if src_c < len(row) else None
        return value, f"{get_column_letter(grid.left + src_c + 1)}{grid.top + src_r + 1}"

    width = len(cells[0]) if orientation == "columns" else len(cells)
    height = len(cells) if orientation == "columns" else len(cells[0])
    # Named as the person sees their sheet: column letters, or row numbers when months go down.
    headers = [
        Header(
            i,
            get_column_letter(grid.left + i + 1)
            if orientation == "columns"
            else str(grid.top + i + 1),
        )
        for i in range(width)
    ]
    lines: list[Line] = []
    for r in range(height):
        label = ""
        values: dict[int, Decimal] = {}
        texts: dict[int, str] = {}
        formula: list[str] = []
        unreadable: list[str] = []
        for i in range(width):
            cell, address = at(r, i)
            if cell is None:
                continue
            if isinstance(cell, _Formula):
                formula.append(address)
                continue
            # A date is a heading, never an amount: shown as written, never summed.
            if isinstance(cell, Decimal) or (isinstance(cell, str) and _numeric_looking(cell)):
                try:
                    value = _value(cell, decimal_separator, quantum)
                except ValueError:
                    unreadable.append(address)
                    texts[i] = _text(cell)
                    continue
                if value is not None:
                    values[i] = value
                continue
            text = _text(cell).strip()
            if text:
                texts[i] = text
                label = label or text
        if not (values or texts or formula or unreadable):
            continue
        number = (grid.top if orientation == "columns" else grid.left) + r + 1
        name = (
            f"Row {number}" if orientation == "columns" else f"Column {get_column_letter(number)}"
        )
        lines.append(Line(label or name, values, texts, tuple(formula), tuple(unreadable)))
    return ParsedSheet(grid.name, orientation, headers, lines, [])
