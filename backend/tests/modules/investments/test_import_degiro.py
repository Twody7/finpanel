"""DEGIRO's Portfolio.csv and Transactions.csv, as synthetic text (invented instruments)."""

import csv
import io
from datetime import date
from decimal import Decimal

import pytest

from finpanel.modules.investments.importers import degiro, statement
from finpanel.modules.investments.importers.statement import StatementError

PORTFOLIO_PT = (
    "Produto,Símbolo/ISIN,Quantidade,Preço de fecho,,Valor local,Valor em EUR\n"
    'Alpha World ETF,IE00AAAA0001,"12,5","120,50",EUR,"1.506,25","1.506,25"\n'
    'Beta Corp,US0000000001,3,"101,00",USD,"303,00","280,00"\n'
    'Old Corp,US0000000002,0,"1,00",USD,"0,00","0,00"\n'
    'CASH & CASH FUND & FTX CASH (EUR),,,,EUR,"845,10","845,10"\n'
)
PORTFOLIO_EN = (
    "Product,Symbol/ISIN,Quantity,Closing,,Local value,Value in EUR\n"
    'Alpha World ETF,IE00AAAA0001,"12.5","120.50",EUR,"1,506.25","1,506.25"\n'
    'Beta Corp,US0000000001,3,"101.00",USD,"303.00","280.00"\n'
    'CASH & CASH FUND (EUR),,,,EUR,"845.10","845.10"\n'
)

T_HEAD_PT = (
    "Data,Hora,Produto,ISIN,Bolsa de referência,Local de execução,Quantidade,Preço,,"
    "Valor local,,Valor,Taxa de câmbio,Comissão AutoFX,Custos de transação,Total,ID da ordem\n"
)
T_HEAD_EN = (
    "Date,Time,Product,ISIN,Reference exchange,Venue,Quantity,Price,,Local value,,Value EUR,"
    "Exchange rate,AutoFX Fee,Transaction costs,Total EUR,Order ID\n"
)


def row(
    day: str,
    time: str,
    product: str,
    isin: str,
    qty: str,
    price: str,
    cur: str,
    fees: str,
    order: str,
    venue: str = "XET",
    ref: str = "XET",
) -> str:
    return (
        f'{day},{time},{product},{isin},{ref},{venue},"{qty}","{price}",{cur},"0,00",{cur},'
        f'"0,00",,,"{fees}","0,00",{order}\n'
    )


TRANSACTIONS_PT = (
    T_HEAD_PT
    + row(
        "03-02-2025",
        "09:15",
        "Alpha World ETF",
        "IE00AAAA0001",
        "10",
        "120,00",
        "EUR",
        "-1,00",
        "ord-1",
    )
    + row(
        "04-03-2025",
        "10:00",
        "Alpha World ETF",
        "IE00AAAA0001",
        "5",
        "1.250,50",
        "EUR",
        "-2,00",
        "ord-2",
    )
    + row(
        "05-04-2025",
        "11:00",
        "Alpha World ETF",
        "IE00AAAA0001",
        "-2,5",
        "121,00",
        "EUR",
        "-1,00",
        "ord-3",
    )
    + row(
        "06-05-2025", "12:00", "Beta Corp", "US0000000001", "3", "100,00", "USD", "-0,50", "ord-4"
    )
    + row("07-05-2025", "12:00", "Old Corp", "US0000000002", "7", "9,00", "USD", "-0,50", "ord-5")
    + row("08-06-2025", "13:00", "Beta Corp", "US0000000001", "-1", "0,00", "USD", "", "")
)


def test_degiro_reads_portuguese_and_english_files_alike() -> None:
    pt = degiro.parse(PORTFOLIO_PT.encode(), TRANSACTIONS_PT.encode())
    en_t = TRANSACTIONS_PT.replace(T_HEAD_PT, T_HEAD_EN)
    en = degiro.parse(PORTFOLIO_EN.encode(), en_t.encode())
    assert pt.broker == "degiro" and pt.account_currency == "EUR"
    assert [p.isin for p in en.positions] == ["IE00AAAA0001", "US0000000001"]
    assert pt.lots == en.lots
    assert [(p.key, p.name, p.units, p.currency, p.exchange_hint) for p in pt.positions] == [
        ("IE00AAAA0001", "Alpha World ETF", Decimal("12.5"), "EUR", "XET"),
        ("US0000000001", "Beta Corp", Decimal("3"), "USD", "XET"),
    ]
    assert pt.cash == Decimal("845.10")
    assert en.cash == Decimal("845.10")
    assert (pt.start_day, pt.end_day) == (date(2025, 2, 3), date(2025, 6, 8))


def test_degiro_parses_decimal_commas_and_signed_quantities() -> None:
    st = degiro.parse(PORTFOLIO_PT.encode(), TRANSACTIONS_PT.encode())
    alpha = [lot for lot in st.lots if lot.position_key == "IE00AAAA0001"]
    assert [(lot.day, lot.units, lot.price, lot.fees, lot.type) for lot in alpha] == [
        (date(2025, 2, 3), Decimal("10"), Decimal("120.00"), Decimal("1.00"), "buy"),
        (date(2025, 3, 4), Decimal("5"), Decimal("1250.50"), Decimal("2.00"), "buy"),
        (date(2025, 4, 5), Decimal("-2.5"), Decimal("121.00"), Decimal("1.00"), "sell"),
    ]
    assert all(lot.fees_currency == "EUR" and lot.cash_amount is None for lot in alpha)
    assert alpha[0].external_id.startswith("ord-1:") and len(alpha[0].external_id) <= 80


def test_degiro_figures_are_kept_to_the_places_finpanel_stores() -> None:
    # Cash and fees are money (4 places); units and prices 10, as the commit accepts them.
    portfolio = (
        "Product,Symbol/ISIN,Quantity,Closing,,Local value,Value in EUR\n"
        'Alpha World ETF,IE00AAAA0001,"0.12345678901234","120.50",EUR,"14.88","14.88"\n'
        'CASH & CASH FUND (EUR),,,,EUR,"845.123456","845.123456"\n'
    )
    transactions = T_HEAD_PT + row(
        "03-02-2025",
        "09:15",
        "Alpha World ETF",
        "IE00AAAA0001",
        "0,12345678901234",
        "120,123456789012",
        "EUR",
        "-1,123456",
        "ord-1",
    )
    st = degiro.parse(portfolio.encode(), transactions.encode())
    assert st.cash == Decimal("845.1235")
    assert st.positions[0].units == Decimal("0.1234567890")
    [lot] = st.lots
    assert (lot.units, lot.price, lot.fees) == (
        Decimal("0.1234567890"),
        Decimal("120.1234567890"),
        Decimal("1.1235"),
    )


def test_degiro_row_without_order_id_is_an_adjustment_without_price() -> None:
    st = degiro.parse(PORTFOLIO_PT.encode(), TRANSACTIONS_PT.encode())
    adjust = [lot for lot in st.lots if lot.type == "adjust"]
    assert len(adjust) == 1
    assert adjust[0].price is None and adjust[0].fees is None
    assert adjust[0].units == Decimal("-1")
    assert adjust[0].external_id == "noid-2025-06-08-US0000000001--1"


def test_degiro_fills_of_one_order_keep_distinct_ids() -> None:
    fills = (
        T_HEAD_EN
        + row(
            "03-02-2025",
            "09:15",
            "Alpha World ETF",
            "IE00AAAA0001",
            "4",
            "120,00",
            "EUR",
            "-1,00",
            "same",
        )
        + row(
            "03-02-2025",
            "09:16",
            "Alpha World ETF",
            "IE00AAAA0001",
            "6",
            "120,10",
            "EUR",
            "-1,00",
            "same",
        )
        + row(
            "03-02-2025",
            "09:16",
            "Alpha World ETF",
            "IE00AAAA0001",
            "6",
            "120,10",
            "EUR",
            "-1,00",
            "same",
        )
    )
    st = degiro.parse(PORTFOLIO_EN.encode(), fills.encode())
    ids = [lot.external_id for lot in st.lots]
    assert len(set(ids)) == 3
    assert ids[2] == ids[1] + ":2"
    assert all(i.startswith("same:") and len(i) <= 80 for i in ids)
    again = degiro.parse(PORTFOLIO_EN.encode(), fills.encode())
    assert [lot.external_id for lot in again.lots] == ids


def test_degiro_skips_instruments_no_longer_held() -> None:
    st = degiro.parse(PORTFOLIO_PT.encode(), TRANSACTIONS_PT.encode())
    assert "US0000000002" not in {p.key for p in st.positions}
    assert all(lot.position_key != "US0000000002" for lot in st.lots)


def test_degiro_maps_by_position_when_headers_are_in_an_unknown_language() -> None:
    odd_t = TRANSACTIONS_PT.replace(T_HEAD_PT, "a,b,c,d,e,f,g,h,i,j,k,l,m,n,o,p,q\n")
    odd_p = PORTFOLIO_PT.replace(PORTFOLIO_PT.splitlines()[0], "a,b,c,d,e,f,g")
    st = degiro.parse(odd_p.encode(), odd_t.encode())
    assert len(st.lots) == 5 and st.cash == Decimal("845.10")


def test_degiro_finds_columns_by_header_when_there_is_an_extra_column() -> None:
    lines = TRANSACTIONS_PT.splitlines()
    extra = "\n".join(line + ",extra" for line in lines) + "\n"
    st = degiro.parse(PORTFOLIO_PT.encode(), extra.encode())
    assert len(st.lots) == 5


def test_degiro_reads_a_semicolon_file_with_a_byte_order_mark() -> None:
    def semicolons(text: str) -> bytes:
        out = io.StringIO()
        csv.writer(out, delimiter=";", lineterminator="\n").writerows(csv.reader(io.StringIO(text)))
        return ("\ufeff" + out.getvalue()).encode("utf-8")

    st = degiro.parse(semicolons(PORTFOLIO_PT), semicolons(TRANSACTIONS_PT))
    assert len(st.lots) == 5 and st.cash == Decimal("845.10")


def test_degiro_rejects_a_file_of_the_wrong_shape() -> None:
    with pytest.raises(StatementError, match=r"Transactions\.csv"):
        degiro.parse(PORTFOLIO_PT.encode(), b"Date,Amount\n01-01-2025,5\n")
    with pytest.raises(StatementError, match=r"Portfolio\.csv"):
        degiro.parse(b"Product,Qty\nx,1\n", TRANSACTIONS_PT.encode())
    bad_date = TRANSACTIONS_PT.replace("03-02-2025", "2025-02-03", 1)
    with pytest.raises(StatementError, match="dd-mm-yyyy"):
        degiro.parse(PORTFOLIO_PT.encode(), bad_date.encode())
    with pytest.raises(StatementError, match="5 MB"):
        degiro.parse(PORTFOLIO_PT.encode(), b"0" * (statement.MAX_FILE_BYTES + 1))


def _trades(decimal_mark: str, precision: str = "") -> str:
    def num(text: str) -> str:
        return text.replace(".", decimal_mark)

    head = T_HEAD_EN if decimal_mark == "." else T_HEAD_PT
    out = head
    for day, time, qty, price, fees, order in [
        ("03-02-2025", "09:15", "10", "120.00" + precision, "-1.00", "ord-1"),
        ("04-03-2025", "10:00", "2.5", "1250.50", "-2.00", "ord-2"),
        ("04-03-2025", "10:00", "2.5", "1250.50", "-2.00", "ord-2"),
    ]:
        out += (
            f'{day},{time},Alpha World ETF,IE00AAAA0001,XET,XET,"{num(qty)}","{num(price)}",EUR,'
            f'"0{decimal_mark}00",EUR,"0{decimal_mark}00",,,"{num(fees)}","0{decimal_mark}00",{order}\n'
        )
    return out


def test_degiro_ids_do_not_depend_on_the_decimal_mark_or_precision() -> None:
    pt = degiro.parse(PORTFOLIO_PT.encode(), _trades(",").encode())
    en = degiro.parse(PORTFOLIO_EN.encode(), _trades(".").encode())
    longer = degiro.parse(PORTFOLIO_EN.encode(), _trades(".", "00").encode())
    assert [lot.units for lot in en.lots] == [Decimal("10"), Decimal("2.5"), Decimal("2.5")]
    assert [lot.price for lot in en.lots][1] == Decimal("1250.50")
    assert [lot.external_id for lot in pt.lots] == [lot.external_id for lot in en.lots]
    assert [lot.external_id for lot in longer.lots] == [lot.external_id for lot in en.lots]
    assert en.lots[2].external_id == en.lots[1].external_id + ":2"


def test_degiro_lists_held_rows_without_an_isin_as_skipped() -> None:
    portfolio = PORTFOLIO_EN + 'Odd Product,ODDX,"2","1.00",EUR,"2.00","2.00"\n'
    st = degiro.parse(portfolio.encode(), TRANSACTIONS_PT.replace(T_HEAD_PT, T_HEAD_EN).encode())
    assert st.skipped == (("Odd Product", "no ISIN"),)


def test_degiro_identical_rows_without_an_order_id_keep_distinct_bounded_ids() -> None:
    same = row("08-06-2025", "13:00", "Beta Corp", "US0000000001", "-1", "0,00", "USD", "", "")
    st = degiro.parse(PORTFOLIO_PT.encode(), (T_HEAD_PT + same + same).encode())
    ids = [lot.external_id for lot in st.lots]
    assert ids == ["noid-2025-06-08-US0000000001--1", "noid-2025-06-08-US0000000001--1:2"]
    long_units = "1," + "1" * 90
    big = row("08-06-2025", "13:00", "Beta Corp", "US0000000001", long_units, "0,00", "USD", "", "")
    st = degiro.parse(PORTFOLIO_PT.encode(), (T_HEAD_PT + big).encode())
    assert len(st.lots[0].external_id) <= 80


def test_degiro_refuses_numbers_that_are_not_finite_or_absurdly_large() -> None:
    for bad in ("nan", "Infinity", "1e999"):
        broken = TRANSACTIONS_PT.replace('"10"', f'"{bad}"', 1)
        with pytest.raises(StatementError, match="quantity"):
            degiro.parse(PORTFOLIO_PT.encode(), broken.encode())
    broken = TRANSACTIONS_PT.replace('"120,00"', '"1e999"', 1)
    with pytest.raises(StatementError, match="price"):
        degiro.parse(PORTFOLIO_PT.encode(), broken.encode())


def test_degiro_refuses_a_file_with_too_many_rows() -> None:
    many = T_HEAD_EN + "x\n" * (statement.MAX_ROWS + 1)
    with pytest.raises(StatementError, match="20,000"):
        degiro.parse(PORTFOLIO_EN.encode(), many.encode())


@pytest.mark.parametrize("tiny", ["1e-30", "1e-999999999"])
def test_degiro_refuses_a_quantity_too_small_to_be_one(tiny: str) -> None:
    """`1e-999999999` passed the magnitude check, then plain() wrote out a billion zeros."""
    broken = TRANSACTIONS_PT.replace('"10"', f'"{tiny}"', 1)
    with pytest.raises(StatementError, match="quantity"):
        degiro.parse(PORTFOLIO_PT.encode(), broken.encode())
    broken = TRANSACTIONS_PT.replace('"120,00"', f'"{tiny}"', 1)
    with pytest.raises(StatementError, match="price"):
        degiro.parse(PORTFOLIO_PT.encode(), broken.encode())
