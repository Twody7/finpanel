"""XTB's account history report: a zip with one xlsx (or the bare xlsx).

Sheets are found case-insensitively and so are the headers. The importer uses the Open Positions
lots (date, price, Position ID) and the Cash Operations total; positions already sold are not in
the file's open lots and are not imported. Prices are the file's own: a `.UK` listing's pence
are Task 15's to resolve once the person has chosen the listing (Ruling 78).
"""

from __future__ import annotations

import re
from datetime import date, datetime
from decimal import Decimal
from typing import Literal

from finpanel.modules.investments.importers.statement import (
    LABEL_XTB,
    Lot,
    Position,
    Row,
    Statement,
    StatementError,
    days_in,
    parse_decimal,
    read_sheets,
    scaled,
    xlsx_bytes,
)

_CURRENCY_PREFIX = re.compile(r"^([A-Z]{3})_")
_NOT_CURRENCIES = {"XTB"}
_KINDS: dict[str, Literal["etf", "stock"]] = {"ETF": "etf", "STOCK": "stock"}
_MISSING_OPEN = (
    "This doesn't look like XTB's account history report: the Open Positions sheet is missing."
)


def _norm(value: object) -> str:
    return re.sub(r"\s+", " ", str(value or "")).strip().lower()


def _text(value: object) -> str | None:
    text = str(value).strip() if value is not None else ""
    return text or None


def _find_sheet(sheets: dict[str, list[Row]], name: str) -> list[Row] | None:
    for title, rows in sheets.items():
        if _norm(title) == name:
            return rows
    return None


def _header_index(rows: list[Row], *labels: str) -> int | None:
    for i, row in enumerate(rows):
        cells = {_norm(c) for c in row}
        if all(label in cells for label in labels):
            return i
    return None


def _columns(header: Row) -> dict[str, int]:
    cols: dict[str, int] = {}
    for i, cell in enumerate(header):
        name = _norm(cell)
        if name.startswith("open time"):
            name = "open time"
        if name and name not in cols:
            cols[name] = i
    return cols


def _cell(row: Row, index: int | None) -> object:
    return row[index] if index is not None and index < len(row) else None


def _day(value: object, where: str) -> date:
    if isinstance(value, datetime):
        return value.date()
    if isinstance(value, date):
        return value
    text = str(value or "")
    days = days_in(text)
    if not days:
        raise StatementError(f"XTB's report has a lot without a readable open time ({where}).")
    return days[0]


def _position_id(value: object) -> str:
    if isinstance(value, float) and value.is_integer():
        return str(int(value))
    return str(value).strip()


def _range(rows: list[Row], header: int) -> tuple[date | None, date | None]:
    found = [d for row in rows[:header] for cell in row for d in days_in(cell)]
    return (min(found), max(found)) if found else (None, None)


def _cash(sheets: dict[str, list[Row]]) -> Decimal | None:
    rows = _find_sheet(sheets, "cash operations")
    if rows is None:
        return None
    head = _header_index(rows, "type", "amount")
    amount_col = _columns(rows[head]).get("amount") if head is not None else None
    for row in rows[(head or 0) + 1 :]:
        if any(_norm(c) == "total" for c in row):
            direct = parse_decimal(_cell(row, amount_col))
            if direct is not None:
                return direct
            numbers = [n for n in (parse_decimal(c) for c in row) if n is not None]
            return numbers[-1] if numbers else None
    return None


def _cash_range(sheets: dict[str, list[Row]]) -> tuple[date | None, date | None]:
    rows = _find_sheet(sheets, "cash operations")
    head = _header_index(rows, "type", "amount") if rows else None
    return _range(rows, head) if rows and head else (None, None)


def parse(data: bytes, file_name: str | None = None) -> Statement:
    xlsx, member = xlsx_bytes(data, LABEL_XTB)
    sheets = read_sheets(xlsx, LABEL_XTB)
    rows = _find_sheet(sheets, "open positions")
    if rows is None:
        raise StatementError(_MISSING_OPEN)
    head = _header_index(rows, "ticker", "volume")
    if head is None:
        raise StatementError(
            "XTB's Open Positions sheet has no header row with the Ticker and Volume columns."
        )
    cols = _columns(rows[head])
    for needed in ("category", "type", "open price", "open time"):
        if needed not in cols:
            raise StatementError(f"XTB's Open Positions sheet has no '{needed.title()}' column.")
    c_instr = cols.get("instrument/position", cols.get("instrument", 0))

    positions: list[Position] = []
    lots: list[Lot] = []
    skipped: list[tuple[str, str]] = []
    key: str | None = None
    for row in rows[head + 1 :]:
        instrument = _text(_cell(row, c_instr))
        category = _text(_cell(row, cols["category"]))
        if category:
            name = instrument or ""
            kind = _KINDS.get(category.upper())
            ticker = _text(_cell(row, cols["ticker"]))
            units = parse_decimal(_cell(row, cols["volume"]))
            if kind is None:
                key = None
                skipped.append((name, f"{category} isn't an ETF or a stock"))
                continue
            if not ticker or units is None:
                key = None
                skipped.append((name, "no ticker or volume"))
                continue
            suffix = ticker.rsplit(".", 1)[1] if "." in ticker else None
            positions.append(
                Position(
                    key=ticker,
                    name=name,
                    symbol_hint=ticker,
                    isin=None,
                    exchange_hint=suffix,
                    kind_hint=kind,
                    units=units,
                    currency=(_text(_cell(row, cols.get("currency"))) or "").upper() or None,
                )
            )
            key = ticker
            continue
        if key is None or instrument is None:
            continue
        if (
            _norm(_cell(row, cols["type"])) != "buy"
            or not _position_id(_cell(row, c_instr)).isdigit()
        ):
            continue
        units = parse_decimal(_cell(row, cols["volume"]))
        if units is None or units <= 0:
            raise StatementError(f"XTB's report has a lot of {key} without a usable volume.")
        raw_price = _cell(row, cols["open price"])
        price = parse_decimal(raw_price)
        if _text(raw_price) and price is None:
            raise StatementError(f"XTB's report has a lot of {key} with an unusable open price.")
        pid = _position_id(_cell(row, c_instr))
        lots.append(
            Lot(
                position_key=key,
                external_id=pid,
                day=_day(_cell(row, cols["open time"]), f"position {pid}"),
                units=units,
                price=price if price else None,
                fees=None,
                cash_amount=None,
                type="buy",
            )
        )

    currency = file_name_currency(file_name) or file_name_currency(member)
    if currency is None:
        currency = next((p.currency for p in positions if p.currency), None)
    if currency is None:
        raise StatementError(
            "Can't tell the currency of XTB's account: keep the file's name (it starts with "
            "the currency, like EUR_) or the Currency column of Open Positions."
        )
    start, end = _cash_range(sheets)
    if start is None:
        start, end = _range(rows, head)
    return scaled(
        Statement(
            broker="xtb",
            account_currency=currency.upper(),
            positions=tuple(positions),
            lots=tuple(lots),
            cash=_cash(sheets),
            start_day=start,
            end_day=end,
            skipped=tuple(skipped),
        )
    )


def file_name_currency(name: str | None) -> str | None:
    m = _CURRENCY_PREFIX.match(name or "")
    return m.group(1) if m and m.group(1) not in _NOT_CURRENCIES else None
