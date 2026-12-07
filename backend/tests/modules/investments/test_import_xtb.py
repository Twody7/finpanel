"""XTB's account history report, read from synthetic files built here (invented instruments)."""

import io
import re
import zipfile
from datetime import date, datetime
from decimal import Decimal

import openpyxl
import pytest

from finpanel.modules.investments.importers import statement, xtb
from finpanel.modules.investments.importers.statement import StatementError

HEADER = [
    "Product",
    "Instrument/Position",
    "Ticker",
    "Category",
    "Type",
    "Volume",
    "Value",
    "Current price",
    "Open price",
    "Open time (UTC)",
    "Stop Loss",
    "Take Profit",
    "Net Profit %",
    "Net Profit",
    "Gross Profit",
    "Margin",
    "Open Commission",
    "Swap",
    "Rollover",
]
CASH_HEADER = [
    "Type",
    "Instrument",
    "Ticker",
    "Category",
    "Time",
    "Amount",
    "ID",
    "Comment",
    "Product",
    "Position ID",
]


def summary(name: str, ticker: str, category: str, volume: float, price: float) -> list[object]:
    return ["My Trades", name, ticker, category, "", volume, volume * price, "12.34", price, "text"]


def lot(pid: str, ticker: str, volume: float, price: float, opened: object) -> list[object]:
    return ["My Trades", pid, ticker, "", "BUY", volume, volume * price, 1, price, opened, None]


def workbook(
    *,
    open_rows: list[list[object]] | None = None,
    cash_rows: list[list[object]] | None = None,
    open_name: str | None = "Open Positions",
    cash_name: str = "CASH OPERATIONS",
    header_block: bool = True,
    no_dimension: bool = False,
) -> bytes:
    wb = openpyxl.Workbook()
    wb.active.title = "Closed Positions"  # type: ignore[union-attr]
    wb["Closed Positions"].append(["Account", "1234567"])
    if open_name:
        ws = wb.create_sheet(open_name)
        if header_block:
            ws.append(["Account", "1234567"])
            ws.append(["Generated", datetime(2025, 9, 30, 8, 0)])
            for i in range(6):
                ws.append([f"Label {i}", f"value {i}"])
            ws.append([])
        ws.append(HEADER)
        for row in open_rows or []:
            ws.append(row)
    ws = wb.create_sheet(cash_name)
    ws.append(["Account", "1234567"])
    ws.append(["From", datetime(2025, 1, 1)])
    ws.append(["To", datetime(2025, 9, 30)])
    ws.append(CASH_HEADER)
    for row in cash_rows or []:
        ws.append(row)
    out = io.BytesIO()
    wb.save(out)
    data = out.getvalue()
    if not no_dimension:
        return data
    rewritten = io.BytesIO()
    with zipfile.ZipFile(io.BytesIO(data)) as src, zipfile.ZipFile(rewritten, "w") as dst:
        for info in src.infolist():
            body = src.read(info.filename)
            if info.filename.startswith("xl/worksheets/sheet"):
                body = re.sub(rb'<dimension ref="[^"]*"\s*/>', b'<dimension ref="A1"/>', body)
            dst.writestr(info, body)
    return rewritten.getvalue()


OPEN = [
    summary("Alpha World ETF", "ALPW.DE", "ETF", 3, 11.5),
    lot("9001", "ALPW.DE", 1, 10.0, datetime(2025, 2, 3, 9, 30)),
    lot("9002", "ALPW.DE", 2, 12.25, datetime(2025, 3, 4, 10, 0)),
    summary("Beta Corp", "BETA.US", "STOCK", 4.5, 100),
    lot("9003", "BETA.US", 4.5, 100, datetime(2025, 5, 6, 15, 0)),
    summary("Gamma CFD", "GAMM.US", "CFD", 1, 5),
    lot("9004", "GAMM.US", 1, 5, datetime(2025, 5, 7, 15, 0)),
    ["Total", None, None, None, None, None, 536],
]


def zipped(xlsx: bytes, name: str = "123456/EUR_1234567_2025-01-01_2025-09-30.xlsx") -> bytes:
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
    assert alpha.isin is None and alpha.units == Decimal("3") and alpha.currency is None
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
    st = xtb.parse(zipped(workbook(open_rows=OPEN)))
    assert [s[0] for s in st.skipped] == ["Gamma CFD"]
    assert "CFD" in st.skipped[0][1]
    assert all(lot.position_key != "GAMM.US" for lot in st.lots)


def test_xtb_accepts_a_bare_xlsx_and_takes_the_currency_from_the_file_name() -> None:
    with pytest.raises(StatementError, match="currency"):
        xtb.parse(workbook(open_rows=OPEN))
    named = xtb.parse(workbook(open_rows=OPEN), file_name="USD_1_2025.xlsx")
    assert named.account_currency == "USD"
    assert all(p.currency is None for p in named.positions)


def test_xtb_reads_a_sheet_that_stores_no_dimension() -> None:
    st = xtb.parse(zipped(workbook(open_rows=OPEN, no_dimension=True)))
    assert len(st.lots) == 3 and len(st.positions) == 2


def test_xtb_cash_is_the_cash_operations_total() -> None:
    cash = [
        ["Deposit", None, None, None, datetime(2025, 1, 2), 1000, 1, None],
        ["Stock purchase", "Alpha", "ALPW.DE", "ETF", datetime(2025, 2, 3), -10, 2, "OPEN BUY"],
        ["Total", None, None, None, None, 990.5],
    ]
    assert xtb.parse(zipped(workbook(open_rows=OPEN, cash_rows=cash))).cash == Decimal("990.5")
    assert xtb.parse(zipped(workbook(open_rows=OPEN))).cash is None


def test_xtb_figures_are_kept_to_the_places_finpanel_stores() -> None:
    # Excel keeps sums as floats, with more places than finpanel stores. Cash is money
    # (4 places), units and prices 10, as the commit accepts them.
    cash = [["Total", None, None, None, None, 990.123456]]
    rows = [
        summary("Alpha World", "ALPW.DE", "ETF", 0.12345678901234, 10.123456789012345),
        lot("9001", "ALPW.DE", 0.12345678901234, 10.123456789012345, datetime(2025, 2, 3)),
    ]
    st = xtb.parse(zipped(workbook(open_rows=rows, cash_rows=cash)))
    assert st.cash == Decimal("990.1235")
    assert st.positions[0].units == Decimal("0.1234567890")
    assert st.lots[0].units == Decimal("0.1234567890")
    assert st.lots[0].price == Decimal("10.1234567890")


def test_xtb_without_open_positions_says_what_is_missing() -> None:
    with pytest.raises(StatementError) as exc:
        xtb.parse(zipped(workbook(open_name=None)))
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
    rows = [OPEN[0], lot("9001", "ALPW.DE", 1, 0, datetime(2025, 2, 3))]
    assert xtb.parse(zipped(workbook(open_rows=rows))).lots[0].price is None


def test_xtb_ignores_cells_far_to_the_right() -> None:
    wb = openpyxl.Workbook()
    ws = wb.active
    ws.append(["a"])  # type: ignore[union-attr]
    ws["XFD1"] = "far"  # type: ignore[index]
    ws["XFD2"] = "far"  # type: ignore[index]
    out = io.BytesIO()
    wb.save(out)
    rows = statement.read_sheets(out.getvalue(), "x")["Sheet"]
    assert all(len(r) <= statement.MAX_COLUMNS for r in rows)


def test_xtb_currency_prefix_must_look_like_a_currency() -> None:
    xlsx = workbook(open_rows=OPEN)
    with pytest.raises(StatementError, match="currency"):
        xtb.parse(xlsx, file_name="XTB_2025.xlsx")
    with pytest.raises(StatementError, match="currency"):
        xtb.parse(xlsx, file_name="eur_2025.xlsx")


def test_xtb_reads_a_float_position_id() -> None:
    rows = [OPEN[0], lot("0", "ALPW.DE", 1, 10.0, datetime(2025, 2, 3))]
    rows[1][1] = 123.0
    st = xtb.parse(zipped(workbook(open_rows=rows)))
    assert [lot_.external_id for lot_ in st.lots] == ["123"]


def test_xtb_refuses_a_volume_that_is_not_finite() -> None:
    rows = [OPEN[0], lot("9001", "ALPW.DE", float("nan"), 10.0, datetime(2025, 2, 3))]
    with pytest.raises(StatementError, match="volume"):
        xtb.parse(zipped(workbook(open_rows=rows)))


def test_xtb_refuses_a_summary_without_a_ticker_with_its_own_reason() -> None:
    row = summary("Delta ETF", "", "ETF", 1, 5)
    st = xtb.parse(zipped(workbook(open_rows=[row])))
    assert st.skipped == (("Delta ETF", "no ticker or volume"),)


def test_xtb_limits_unpacked_size_sheets_and_rows() -> None:
    bomb = io.BytesIO()
    with zipfile.ZipFile(bomb, "w", zipfile.ZIP_DEFLATED) as zf:
        zf.writestr("big.xlsx", b"0" * (statement.MAX_UNCOMPRESSED + 1))
    assert len(bomb.getvalue()) < statement.MAX_FILE_BYTES
    with pytest.raises(StatementError, match="20 MB"):
        xtb.parse(bomb.getvalue())

    wb = openpyxl.Workbook()
    for i in range(statement.MAX_SHEETS):
        wb.create_sheet(f"extra{i}")
    out = io.BytesIO()
    wb.save(out)
    with pytest.raises(StatementError, match="more than 10 sheets"):
        xtb.parse(out.getvalue())

    wb = openpyxl.Workbook()
    wb.active.title = "Open Positions"  # type: ignore[union-attr]
    for i in range(statement.MAX_ROWS + 1):
        wb.active.append([i])  # type: ignore[union-attr]
    out = io.BytesIO()
    wb.save(out)
    with pytest.raises(StatementError, match="20,000 rows"):
        xtb.parse(out.getvalue())


def test_a_number_too_long_for_a_cell_is_unreadable_not_a_crash() -> None:
    """openpyxl's int() refuses more than 4,300 digits while it walks the rows."""
    wb = openpyxl.Workbook()
    wb.active.append(["Food", 1])
    saved = io.BytesIO()
    wb.save(saved)
    source = zipfile.ZipFile(io.BytesIO(saved.getvalue()))
    out = io.BytesIO()
    with zipfile.ZipFile(out, "w") as target:
        for info in source.infolist():
            data = source.read(info)
            if info.filename == "xl/worksheets/sheet1.xml":
                data = data.replace(b"<v>1</v>", b"<v>" + b"1" * 5000 + b"</v>")
            target.writestr(info, data)
    with pytest.raises(StatementError, match="readable"):
        statement.read_sheets(out.getvalue(), "The report")
