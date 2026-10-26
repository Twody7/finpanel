"""XTB's account history report, read from synthetic files built here (invented instruments)."""

import io
import zipfile
from datetime import date, datetime
from decimal import Decimal

import openpyxl
import pytest

from finpanel.modules.investments.importers import statement, xtb
from finpanel.modules.investments.importers.statement import StatementError

HEADER = [
    "Instrument",
    "Ticker",
    "Category",
    "Type",
    "Volume",
    "Open price",
    "Open time (UTC)",
    "Current price",
    "Value",
    "Currency",
]


def workbook(
    *,
    open_rows: list[list[object]] | None = None,
    cash_rows: list[list[object]] | None = None,
    open_name: str | None = "Open Positions",
    cash_name: str = "CASH OPERATIONS",
    header_block: bool = True,
) -> bytes:
    wb = openpyxl.Workbook()
    wb.active.title = "Closed Positions"  # type: ignore[union-attr]
    wb["Closed Positions"].append(["Account", "1234567"])
    if open_name:
        ws = wb.create_sheet(open_name)
        if header_block:
            ws.append(["Account", "1234567"])
            ws.append(["Date range", "01.01.2025 - 30.09.2025"])
            ws.append([])
        ws.append(HEADER)
        for row in open_rows or []:
            ws.append(row)
    ws = wb.create_sheet(cash_name)
    ws.append(["Account", "1234567"])
    ws.append(["Type", "Instrument", "Ticker", "Time", "Amount", "ID", "Comment"])
    for row in cash_rows or []:
        ws.append(row)
    out = io.BytesIO()
    wb.save(out)
    return out.getvalue()


OPEN = [
    ["Alpha World ETF", "ALPW.DE", "ETF", None, 3, 11.5, None, 12.0, 36.0, "EUR"],
    [9001, None, None, "BUY", 1, 10.0, datetime(2025, 2, 3, 9, 30), 12.0, 12.0, None],
    [9002, None, None, "BUY", 2, 12.25, "2025-03-04 10:00:00", 12.0, 24.0, None],
    ["Beta Corp", "BETA.US", "STOCK", None, 4.5, 100, None, 110, 495, "USD"],
    [9003, None, None, "BUY", 4.5, 100, datetime(2025, 5, 6, 15, 0), 110, 495, None],
    ["Gamma CFD", "GAMM.US", "CFD", None, 1, 5, None, 5, 5, "USD"],
    [9004, None, None, "BUY", 1, 5, datetime(2025, 5, 7, 15, 0), 5, 5, None],
    ["Total", None, None, None, None, None, None, None, 536, None],
]


def zipped(xlsx: bytes, name: str = "EUR_1234567_2025-01-01_2025-09-30.xlsx") -> bytes:
    out = io.BytesIO()
    with zipfile.ZipFile(out, "w") as zf:
        zf.writestr(name, xlsx)
    return out.getvalue()


def test_xtb_reads_each_open_lot_with_its_date_price_and_position_id() -> None:
    st = xtb.parse(zipped(workbook(open_rows=OPEN)))
    assert st.broker == "xtb"
    assert st.account_currency == "EUR"
    assert [p.key for p in st.positions] == ["ALPW.DE", "BETA.US"]
    alpha = st.positions[0]
    assert (alpha.name, alpha.symbol_hint, alpha.exchange_hint, alpha.kind_hint) == (
        "Alpha World ETF",
        "ALPW.DE",
        "DE",
        "etf",
    )
    assert alpha.isin is None and alpha.units == Decimal("3") and alpha.currency == "EUR"
    assert st.positions[1].kind_hint == "stock"
    assert st.positions[1].units == Decimal("4.5")
    assert [
        (lot.position_key, lot.external_id, lot.day, lot.units, lot.price) for lot in st.lots
    ] == [
        ("ALPW.DE", "9001", date(2025, 2, 3), Decimal("1"), Decimal("10.0")),
        ("ALPW.DE", "9002", date(2025, 3, 4), Decimal("2"), Decimal("12.25")),
        ("BETA.US", "9003", date(2025, 5, 6), Decimal("4.5"), Decimal("100")),
    ]
    assert all(
        lot.type == "buy" and lot.fees is None and lot.cash_amount is None for lot in st.lots
    )
    assert (st.start_day, st.end_day) == (date(2025, 1, 1), date(2025, 9, 30))


def test_xtb_skips_instruments_that_are_not_etfs_or_stocks_and_says_so() -> None:
    st = xtb.parse(workbook(open_rows=OPEN))
    assert [s[0] for s in st.skipped] == ["Gamma CFD"]
    assert "CFD" in st.skipped[0][1]
    assert all(lot.position_key != "GAMM.US" for lot in st.lots)


def test_xtb_accepts_a_bare_xlsx_and_takes_the_currency_from_the_sheet() -> None:
    st = xtb.parse(workbook(open_rows=OPEN))
    assert st.account_currency == "EUR"  # the first position's currency column
    named = xtb.parse(workbook(open_rows=OPEN), file_name="USD_1_2025.xlsx")
    assert named.account_currency == "USD"


def test_xtb_cash_is_the_cash_operations_total() -> None:
    cash = [
        ["Deposit", None, None, datetime(2025, 1, 2), 1000, 1, None],
        ["Stock purchase", "Alpha", "ALPW.DE", datetime(2025, 2, 3), -10, 2, "OPEN BUY 1 @ 10.0"],
        ["Total", None, None, None, 990.5, None, None],
    ]
    assert xtb.parse(workbook(open_rows=OPEN, cash_rows=cash)).cash == Decimal("990.5")
    assert xtb.parse(workbook(open_rows=OPEN)).cash is None


def test_xtb_without_open_positions_says_what_is_missing() -> None:
    with pytest.raises(StatementError) as exc:
        xtb.parse(workbook(open_name=None))
    assert str(exc.value) == (
        "This doesn't look like XTB's account history report: the Open Positions sheet is missing."
    )


def test_xtb_sheet_without_the_ticker_and_volume_header_is_refused() -> None:
    wb = openpyxl.Workbook()
    wb.active.title = "Open Positions"  # type: ignore[union-attr]
    wb.active.append(["Something", "else"])  # type: ignore[union-attr]
    out = io.BytesIO()
    wb.save(out)
    with pytest.raises(StatementError, match="Ticker"):
        xtb.parse(out.getvalue())


def test_xtb_refuses_what_is_not_an_xlsx_or_is_too_big() -> None:
    with pytest.raises(StatementError, match="readable"):
        xtb.parse(b"not a workbook")
    with pytest.raises(StatementError, match="5 MB"):
        xtb.parse(b"0" * (statement.MAX_FILE_BYTES + 1))
    with pytest.raises(StatementError, match="one"):
        xtb.parse(zipped(b"x", "notes.txt"))


def test_xtb_a_price_of_zero_is_no_price() -> None:
    rows = [OPEN[0], [9001, None, None, "BUY", 1, 0, datetime(2025, 2, 3), 12, 12, None]]
    assert xtb.parse(workbook(open_rows=rows)).lots[0].price is None
