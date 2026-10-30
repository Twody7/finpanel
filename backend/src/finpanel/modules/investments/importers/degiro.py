"""DEGIRO's Portfolio.csv and Transactions.csv.

Columns are found by header, in English, Portuguese, Dutch, German, French, Spanish and Italian.
When a header isn't recognised, the file is read by position only if it has exactly the columns
DEGIRO exports (7 for Portfolio, 17 for Transactions). Numbers use the locale's decimal comma.
Only instruments in Portfolio.csv become positions, with all their trades from Transactions.csv.
"""

from __future__ import annotations

import csv
import hashlib
import io
import re
import unicodedata
from collections import Counter
from collections.abc import Sequence
from datetime import date, datetime
from decimal import Decimal

from finpanel.modules.investments.importers.statement import (
    MAX_ROWS,
    Lot,
    Position,
    Statement,
    StatementError,
    check_size,
    parse_decimal,
    plain,
    scaled,
)

PORTFOLIO = "Portfolio.csv"
TRANSACTIONS = "Transactions.csv"
_PORTFOLIO_COLUMNS = 7
_TRANSACTION_COLUMNS = 17
_ISIN = re.compile(r"^[A-Z]{2}[A-Z0-9]{9}[0-9]$")
_ID_ROOM = 80 - 9 - 4  # ":" + 8 hex, ":n" up to three digits

# Header prefixes (accent-free, lower case) per column, and the positions of a standard export.
_PORTFOLIO_ALIASES = {
    "product": ("product", "produto", "produkt", "produit", "producto", "prodotto"),
    "isin": ("isin", "ticker", "symbol", "simbolo"),
    "quantity": (
        "quantity",
        "quantidade",
        "aantal",
        "anzahl",
        "quantite",
        "cantidad",
        "quantita",
        "number",
    ),
}
_PORTFOLIO_POSITIONS = {"product": 0, "isin": 1, "quantity": 2}
_TRANSACTION_ALIASES = {
    "date": ("date", "data", "datum", "fecha"),
    "time": ("time", "hora", "tijd", "uhrzeit", "heure", "ora", "tiempo"),
    "product": ("product", "produto", "produkt", "produit", "producto", "prodotto"),
    "isin": ("isin",),
    "reference": (
        "reference",
        "bolsa de ref",
        "referentiebeurs",
        "referenzborse",
        "bourse de ref",
        "borsa di rif",
    ),
    "venue": (
        "venue",
        "local de exec",
        "uitvoeringsplaats",
        "ausfuhrungsort",
        "lieu d'exec",
        "centro de ejec",
        "sede di esec",
    ),
    "quantity": (
        "quantity",
        "quantidade",
        "aantal",
        "anzahl",
        "quantite",
        "cantidad",
        "quantita",
        "number",
    ),
    "price": ("price", "preco", "koers", "kurs", "cours", "precio", "prezzo"),
    "fees": (
        "transaction",
        "custos de transac",
        "transactiekosten",
        "transaktionskosten",
        "frais de transaction",
        "costes de transac",
        "costi di transaz",
    ),
    "order": (
        "order id",
        "order-id",
        "orderid",
        "id da ordem",
        "id de l'ordre",
        "id de la orden",
        "id de orden",
        "id ordine",
        "id de pedido",
    ),
}
_TRANSACTION_POSITIONS = {
    "date": 0, "time": 1, "product": 2, "isin": 3, "reference": 4, "venue": 5, "quantity": 6,
    "price": 7, "fees": 14, "order": 16,
}  # fmt: skip
_REQUIRED = ("date", "isin", "quantity", "price", "order")


def _fold(value: object) -> str:
    text = unicodedata.normalize("NFKD", str(value or "")).casefold()
    return re.sub(r"\s+", " ", "".join(c for c in text if not unicodedata.combining(c))).strip()


def _decode(data: bytes, name: str) -> str:
    check_size(data, name)
    try:
        return data.decode("utf-8-sig")
    except UnicodeDecodeError:
        return data.decode("cp1252", errors="replace")


def _read(data: bytes, name: str) -> list[list[str]]:
    text = _decode(data, name)
    lines = text.splitlines()
    if not lines or not lines[0].strip():
        raise StatementError(f"{name} is empty.")
    best = max((",", ";", "\t"), key=lambda d: len(next(csv.reader([lines[0]], delimiter=d))))
    rows: list[list[str]] = []
    try:
        for cells in csv.reader(io.StringIO(text), delimiter=best):
            if any(c.strip() for c in cells):
                rows.append([c.strip() for c in cells])
                if len(rows) > MAX_ROWS:
                    raise StatementError(f"{name} has more than {MAX_ROWS:,} rows.")
    except csv.Error as exc:
        raise StatementError(f"{name} isn't a readable CSV file.") from exc
    return rows


def _columns(
    header: list[str],
    aliases: dict[str, tuple[str, ...]],
    positions: dict[str, int],
    standard: int,
    required: Sequence[str],
    name: str,
) -> dict[str, int]:
    folded = [_fold(h) for h in header]
    cols: dict[str, int] = {}
    for column, prefixes in aliases.items():
        for i, h in enumerate(folded):
            if h and i not in cols.values() and h.startswith(prefixes):
                cols[column] = i
                break
    if all(c in cols for c in required):
        return cols
    if len(header) == standard:
        return positions
    expected = (
        "ISIN, quantity and product"
        if standard == _PORTFOLIO_COLUMNS
        else "date, ISIN, quantity, price and order ID"
    )
    raise StatementError(
        f"{name} doesn't look like DEGIRO's {name}: expected {standard} columns "
        f"(or headers for the {expected}), found {len(header)}."
    )


def _get(row: list[str], index: int | None) -> str:
    return row[index] if index is not None and index < len(row) else ""


def _day(text: str) -> date:
    try:
        return datetime.strptime(text, "%d-%m-%Y").date()
    except ValueError:
        raise StatementError(
            f"{TRANSACTIONS} has a date that isn't written dd-mm-yyyy: '{text}'."
        ) from None


def _portfolio(
    rows: list[list[str]],
) -> tuple[list[tuple[str, str, Decimal, str]], Decimal | None, str, list[tuple[str, str]]]:
    cols = _columns(
        rows[0], _PORTFOLIO_ALIASES, _PORTFOLIO_POSITIONS, _PORTFOLIO_COLUMNS,
        ("product", "isin", "quantity"), PORTFOLIO,
    )  # fmt: skip
    # The currency and the local value sit right after the price: positions 4 and 5.
    held: list[tuple[str, str, Decimal, str]] = []
    cash: Decimal | None = None
    cash_currency = "EUR"
    skipped: list[tuple[str, str]] = []
    for row in rows[1:]:
        product = _get(row, cols["product"])
        isin = _get(row, cols["isin"]).upper()
        if _ISIN.match(isin):
            units = parse_decimal(_get(row, cols["quantity"]))
            if units is None:
                raise StatementError(f"{PORTFOLIO} has a quantity that isn't a number: {isin}.")
            if units > 0:
                held.append((isin, product, units, _get(row, 4).upper() or "EUR"))
        elif "cash" in _fold(product) and cash is None:
            cash = parse_decimal(_get(row, 5))
            if cash is None:
                cash = parse_decimal(_get(row, 6))
            cash_currency = _get(row, 4).upper() or "EUR"
        else:
            units = parse_decimal(_get(row, cols["quantity"]))
            if units is not None and units > 0:
                skipped.append((product, "no ISIN"))
    return held, cash, cash_currency, skipped


def _number(row: list[str], column: int | None, what: str) -> Decimal | None:
    text = _get(row, column)
    number = parse_decimal(text)
    if text and number is None:
        raise StatementError(f"{TRANSACTIONS} has a {what} that isn't a usable number: '{text}'.")
    return number


def _unique(seen: Counter[str], base: str) -> str:
    seen[base] += 1
    return base if seen[base] == 1 else f"{base}:{seen[base]}"


def parse(portfolio: bytes, transactions: bytes) -> Statement:
    held, cash, currency, skipped = _portfolio(_read(portfolio, PORTFOLIO))
    rows = _read(transactions, TRANSACTIONS)
    cols = _columns(
        rows[0], _TRANSACTION_ALIASES, _TRANSACTION_POSITIONS, _TRANSACTION_COLUMNS,
        _REQUIRED, TRANSACTIONS,
    )  # fmt: skip
    data = rows[1:]
    if data:
        _day(_get(data[0], cols["date"]))
    wanted = {isin for isin, *_ in held}
    exchange: dict[str, str] = {}
    lots: list[Lot] = []
    days: list[date] = []
    seen: Counter[str] = Counter()
    for row in data:
        day = _day(_get(row, cols["date"]))
        days.append(day)
        isin = _get(row, cols["isin"]).upper()
        if isin not in wanted:
            continue
        units = parse_decimal(_get(row, cols["quantity"]))
        if units is None or units == 0:
            raise StatementError(f"{TRANSACTIONS} has a row of {isin} without a quantity.")
        venue = _get(row, cols.get("venue")).upper()
        ref = _get(row, cols.get("reference")) or venue
        if ref:
            exchange.setdefault(isin, ref.upper())
        order = _get(row, cols["order"])
        if not order:
            base = f"noid-{day.isoformat()}-{isin}-{plain(units)}"
            if len(base) > _ID_ROOM:
                digest = hashlib.sha256(base.encode()).hexdigest()[:16]
                base = f"noid-{day.isoformat()}-{isin}-{digest}"
            lots.append(
                Lot(isin, _unique(seen, base), day, units, None, None, None, "adjust")
            )  # fmt: skip
            continue
        price = _number(row, cols["price"], "price")
        fees = _number(row, cols.get("fees"), "transaction cost")
        # The key is built from the values, not their text, so another language or precision
        # of the same export gives the same id.
        digest = hashlib.sha256(
            "|".join(
                [day.isoformat(), _get(row, cols.get("time")), plain(units),
                 plain(price) if price else "", venue]
            ).encode()
        ).hexdigest()[:8]  # fmt: skip
        lots.append(
            Lot(
                position_key=isin,
                external_id=_unique(seen, f"{order[:_ID_ROOM]}:{digest}"),
                day=day,
                units=units,
                price=price if price else None,
                fees=abs(fees) if fees is not None else None,
                cash_amount=None,
                type="buy" if units > 0 else "sell",
                fees_currency=currency if fees is not None else None,
            )
        )
    positions = tuple(
        Position(isin, name, None, isin, exchange.get(isin), None, units, cur)
        for isin, name, units, cur in held
    )
    return scaled(
        Statement(
            broker="degiro",
            account_currency=currency,
            positions=positions,
            lots=tuple(lots),
            cash=cash,
            start_day=min(days) if days else date.today(),
            end_day=max(days) if days else date.today(),
            skipped=tuple(skipped),
        )
    )
