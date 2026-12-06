"""What a broker's export is read into, and the guards every reader shares.

The dataclasses are the parsers' only output. `StatementError`'s message is shown to the person,
so it names the file and what was expected, in plain words. The file limits are this module's own:
investments does not reach into another module for them.
"""

from __future__ import annotations

import io
import re
import zipfile
from dataclasses import dataclass, replace
from datetime import date, datetime
from decimal import Decimal, InvalidOperation
from typing import Literal

import openpyxl

LABEL_XTB = "XTB's report"
MAX_FILE_BYTES = 5 * 1_048_576
MAX_UNCOMPRESSED = 20 * 1_048_576
MAX_SHEETS = 10
MAX_ROWS = 20_000
MAX_COLUMNS = 64
_MAX_MAGNITUDE = Decimal(10) ** 14
# Styled but empty rows are not data; this bounds how many a sheet may make us walk past.
_MAX_SCANNED_ROWS = 10 * MAX_ROWS


class StatementError(Exception):
    """A file that can't be read as the broker's export. The message is for the person."""


@dataclass(frozen=True)
class Position:
    key: str
    name: str
    symbol_hint: str | None
    isin: str | None
    exchange_hint: str | None
    kind_hint: Literal["etf", "stock"] | None
    units: Decimal
    currency: str | None


@dataclass(frozen=True)
class Lot:
    position_key: str
    external_id: str
    day: date
    units: Decimal
    price: Decimal | None
    fees: Decimal | None
    cash_amount: Decimal | None
    type: Literal["buy", "sell", "adjust"] = "buy"
    fees_currency: str | None = None


@dataclass(frozen=True)
class Statement:
    broker: Literal["xtb", "degiro"]
    account_currency: str
    positions: tuple[Position, ...]
    lots: tuple[Lot, ...]
    cash: Decimal | None
    start_day: date | None = None
    end_day: date | None = None
    skipped: tuple[tuple[str, str], ...] = ()


# The places finpanel stores: money (cash, fees) Numeric(18, 4), units and prices
# Numeric(28, 10). A spreadsheet's floats carry more (990.5000000000001).
_MONEY = Decimal("0.0001")
_MEASURE = Decimal("1E-10")


def _to(places: Decimal, number: Decimal | None) -> Decimal | None:
    return None if number is None else number.quantize(places)


def scaled(statement: Statement) -> Statement:
    """The statement with every figure kept to the places finpanel stores, so the preview
    hands back what the commit accepts. A price that rounds to nothing is no price."""
    return replace(
        statement,
        cash=_to(_MONEY, statement.cash),
        positions=tuple(replace(p, units=p.units.quantize(_MEASURE)) for p in statement.positions),
        lots=tuple(
            replace(
                lot,
                units=lot.units.quantize(_MEASURE),
                price=_to(_MEASURE, lot.price) or None,
                fees=_to(_MONEY, lot.fees),
                cash_amount=_to(_MONEY, lot.cash_amount),
            )
            for lot in statement.lots
        ),
    )


# No broker writes a non-zero figure below 1e-20.
_MIN_ADJUSTED = -20


def parse_decimal(value: object) -> Decimal | None:
    """A number cell: numeric, or text with a decimal comma or point and thousands separators.

    A single separator is taken as the decimal one; with both, the last one is.
    """
    if value is None or isinstance(value, bool):
        return None
    if isinstance(value, int | float | Decimal):
        return _bounded(Decimal(str(value)))
    text = str(value).strip().replace(" ", "").replace("\u00a0", "").replace("'", "")
    if not text:
        return None
    if "," in text and "." in text:
        decimal_mark = "," if text.rfind(",") > text.rfind(".") else "."
        thousands = "." if decimal_mark == "," else ","
        text = text.replace(thousands, "").replace(decimal_mark, ".")
    elif "," in text:
        text = text.replace(",", ".") if text.count(",") == 1 else text.replace(",", "")
    elif text.count(".") > 1:
        text = text.replace(".", "")
    try:
        return _bounded(Decimal(text))
    except InvalidOperation:
        return None


def _bounded(number: Decimal) -> Decimal | None:
    """The number, unless it is NaN, infinite, too large for any amount the app stores, or
    smaller than any a broker writes (1e-999999999 would be a billion zeros once written out).
    A zero is plain 0, whatever its exponent."""
    if not number.is_finite():
        return None
    if number.is_zero():
        return Decimal(0)
    if abs(number) >= _MAX_MAGNITUDE or number.adjusted() < _MIN_ADJUSTED:
        return None
    return number


def plain(value: Decimal) -> str:
    """A decimal without exponent or trailing zeros, for ids."""
    text = format(value, "f")
    if "." in text:
        text = text.rstrip("0").rstrip(".")
    return text or "0"


def check_size(data: bytes, label: str) -> None:
    if len(data) > MAX_FILE_BYTES:
        raise StatementError(f"{label} is larger than 5 MB.")


def _expanded(zf: zipfile.ZipFile) -> int:
    return sum(info.file_size for info in zf.infolist())


def xlsx_bytes(data: bytes, label: str) -> tuple[bytes, str | None]:
    """The xlsx inside `data` (a bare xlsx or a zip holding one) and its member name, if any."""
    check_size(data, label)
    try:
        with zipfile.ZipFile(io.BytesIO(data)) as zf:
            if _expanded(zf) > MAX_UNCOMPRESSED:
                raise StatementError(f"{label} unpacks to more than 20 MB.")
            names = zf.namelist()
            if "[Content_Types].xml" in names:
                return data, None
            members = [
                n
                for n in names
                if n.lower().endswith(".xlsx")
                and not n.endswith("/")
                and not n.startswith("__MACOSX/")
            ]
            if len(members) != 1:
                raise StatementError(
                    f"{label} should be XTB's account history report: a .xlsx file, "
                    "or a zip with one."
                )
            with zf.open(members[0]) as handle:
                inner = handle.read(MAX_UNCOMPRESSED + 1)
    except zipfile.BadZipFile as exc:
        raise StatementError(f"{label} isn't a readable .xlsx or zip file.") from exc
    if len(inner) > MAX_UNCOMPRESSED:
        raise StatementError(f"{label} unpacks to more than 20 MB.")
    try:
        with zipfile.ZipFile(io.BytesIO(inner)) as zf2:
            if _expanded(zf2) > MAX_UNCOMPRESSED:
                raise StatementError(f"{label} unpacks to more than 20 MB.")
    except zipfile.BadZipFile as exc:
        raise StatementError(f"{label} holds a file that isn't a readable .xlsx.") from exc
    return inner, members[0].rsplit("/", 1)[-1]


Row = tuple[object, ...]


def read_sheets(xlsx: bytes, label: str) -> dict[str, list[Row]]:
    """Every worksheet's rows (values only, empty rows dropped), read-only and bounded."""
    try:
        wb = openpyxl.load_workbook(io.BytesIO(xlsx), read_only=True, data_only=True)
    except Exception as exc:  # openpyxl raises a zoo of types for malformed packages
        raise StatementError(f"{label} isn't a readable .xlsx file.") from exc
    try:
        sheets = wb.worksheets
        if len(sheets) > MAX_SHEETS:
            raise StatementError(f"{label} has more than {MAX_SHEETS} sheets.")
        out: dict[str, list[Row]] = {}
        for ws in sheets:
            # Some writers store no usable dimension, and read-only mode then yields one row.
            ws.reset_dimensions()
            rows: list[Row] = []
            for scanned, row in enumerate(
                ws.iter_rows(values_only=True, max_col=MAX_COLUMNS), start=1
            ):
                if scanned > _MAX_SCANNED_ROWS:
                    raise StatementError(f"Sheet '{ws.title}' in {label} is too long to read.")
                if any(c is not None and str(c).strip() != "" for c in row):
                    rows.append(tuple(row))
                    if len(rows) > MAX_ROWS:
                        raise StatementError(
                            f"Sheet '{ws.title}' in {label} has more than {MAX_ROWS:,} rows."
                        )
            out[ws.title] = rows
        return out
    except StatementError:
        raise
    except Exception as exc:  # read-only sheets parse lazily: a bad cell fails mid-walk
        raise StatementError(f"{label} isn't a readable .xlsx file.") from exc
    finally:
        wb.close()


_DAY_RE = re.compile(r"(\d{4})-(\d{2})-(\d{2})|(\d{1,2})[./-](\d{1,2})[./-](\d{4})")


def days_in(value: object) -> list[date]:
    """Every calendar day written in a cell: a date cell, or text like 01.01.2025 - 31.12.2025."""
    if isinstance(value, datetime):
        return [value.date()]
    if isinstance(value, date):
        return [value]
    found: list[date] = []
    for m in _DAY_RE.finditer(str(value or "")):
        try:
            if m.group(1):
                found.append(date(int(m.group(1)), int(m.group(2)), int(m.group(3))))
            else:
                found.append(date(int(m.group(6)), int(m.group(5)), int(m.group(4))))
        except ValueError:
            continue
    return found
