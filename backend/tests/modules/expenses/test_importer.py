from __future__ import annotations

import io
import zipfile
from datetime import datetime
from decimal import Decimal

import openpyxl
import pytest

from finpanel.modules.expenses import importer
from finpanel.modules.expenses.importer import ImportFileError, parse_upload

MONTHS = ["Jan", "Fev", "Mar", "Abr", "Mai", "Jun", "Jul", "Ago", "Set", "Out", "Nov", "Dez"]


def _xlsx(build: object) -> bytes:
    wb = openpyxl.Workbook()
    build(wb)  # type: ignore[operator]
    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()


def _summary_and_utility(wb: openpyxl.Workbook) -> None:
    ws = wb.active
    ws.title = "Resumo"
    ws.append(["Categoria", *MONTHS])
    ws.append(["Food", 412.5, 0.1 + 0.2, *[None] * 10])
    ws.append(["Total", 1000, *[None] * 11])
    ws.append(["Formula", "=1+1", *[None] * 11])
    elec = wb.create_sheet("Electricity")
    elec.append(["Month", "Cost", "kWh"])
    elec.append([datetime(2026, 1, 1), 61.02, 210])
    elec.append([datetime(2026, 2, 1), 58.4, 198])


def test_parses_every_sheet_and_detects_orientation() -> None:
    parsed = parse_upload("2026.xlsx", _xlsx(_summary_and_utility), decimal_separator=",")
    assert parsed.kind == "xlsx" and [s.name for s in parsed.sheets] == ["Resumo", "Electricity"]
    resumo, elec = parsed.sheets
    assert resumo.orientation == "columns"
    assert [h.month for h in resumo.headers] == list(range(1, 13))
    food = resumo.lines[0]
    assert food.label == "Food"
    assert food.values == {1: Decimal("412.50"), 2: Decimal("0.30")}  # never a float
    assert elec.orientation == "rows"
    assert [ln.label for ln in elec.lines] == ["Cost", "kWh"]
    assert elec.lines[0].values == {1: Decimal("61.02"), 2: Decimal("58.40")}


def test_formulas_without_a_saved_value_are_reported_not_zeroed() -> None:
    parsed = parse_upload("2026.xlsx", _xlsx(_summary_and_utility), decimal_separator=",")
    formula = next(ln for ln in parsed.sheets[0].lines if ln.label == "Formula")
    assert formula.formula_cells == ("B4",)
    assert formula.values == {}


def test_openpyxl_parses_xml_through_defusedxml() -> None:
    from openpyxl.xml import DEFUSEDXML

    assert DEFUSEDXML is True


def test_orientation_can_be_overridden() -> None:
    parsed = parse_upload(
        "2026.xlsx",
        _xlsx(_summary_and_utility),
        decimal_separator=",",
        orientations={"Electricity": "columns"},
    )
    assert parsed.sheets[1].orientation == "columns"


def test_portuguese_excel_csv_in_cp1252() -> None:
    text = "Categoria;Jan;Fev\nAlimentação;1.234,56 €;(12,00)\nÁgua;-;7\n"
    parsed = parse_upload("2026.csv", text.encode("cp1252"), decimal_separator=",")
    (sheet,) = parsed.sheets
    assert parsed.delimiter == ";"
    assert sheet.lines[0].label == "Alimentação"
    assert sheet.lines[0].values == {1: Decimal("1234.56"), 2: Decimal("-12.00")}
    assert sheet.lines[1].values == {2: Decimal("7.00")}


def test_unreadable_numbers_are_reported() -> None:
    parsed = parse_upload("a.csv", b"x,Jan,Feb\nFood,12.3.4,abc\n", decimal_separator=".")
    assert parsed.sheets[0].lines[0].unreadable_cells == ("B2", "C2")


def test_a_sheet_without_months_leaves_its_columns_unplaced() -> None:
    # The wizard asks for a month per column; the parser only reports what it read.
    parsed = parse_upload("a.csv", b"a,b\nc,1\n", decimal_separator=".")
    assert [h.month for h in parsed.sheets[0].headers] == [None]
    assert parsed.sheets[0].warnings == []


def test_rejects_oversized_files() -> None:
    with pytest.raises(ImportFileError, match="1 MB"):
        parse_upload("a.csv", b"x" * (importer.MAX_FILE_BYTES + 1), decimal_separator=".")


def test_rejects_zip_bombs_before_parsing() -> None:
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr("xl/bomb.xml", b"a" * (importer.MAX_UNCOMPRESSED + 1))
    with pytest.raises(ImportFileError, match="20 MB"):
        parse_upload("bomb.xlsx", buf.getvalue(), decimal_separator=".")


def test_rejects_too_many_rows() -> None:
    rows = "\n".join(f"Cat {i},1" for i in range(importer.MAX_ROWS + 1))
    with pytest.raises(ImportFileError, match="60 rows"):
        parse_upload("a.csv", f"x,Jan\n{rows}\n".encode(), decimal_separator=".")


def test_rejects_garbage_and_unknown_types() -> None:
    with pytest.raises(ImportFileError, match="Couldn't read"):
        parse_upload("a.xlsx", b"not a zip", decimal_separator=".")
    with pytest.raises(ImportFileError, match=r"\.xlsx or \.csv"):
        parse_upload("a.pdf", b"%PDF", decimal_separator=".")


def test_csv_in_an_unknown_encoding_is_unreadable() -> None:
    with pytest.raises(ImportFileError, match="Couldn't read"):
        parse_upload("a.csv", b"a;Jan\n\x81;1\n", decimal_separator=",")


def test_csv_with_an_oversized_field_is_unreadable() -> None:
    data = b"a,Jan\n" + b"x" * 200_000 + b",1\n"
    with pytest.raises(ImportFileError, match="Couldn't read"):
        parse_upload("a.csv", data, decimal_separator=".")


def test_unicode_spaces_around_amounts_are_ignored() -> None:
    text = "Categoria;Jan;Fev\nRenda;1 234,56 €;1 234,56 €\n"
    parsed = parse_upload("a.csv", text.encode("utf-8"), decimal_separator=",")
    assert parsed.sheets[0].lines[0].values == {1: Decimal("1234.56"), 2: Decimal("1234.56")}


@pytest.mark.parametrize(
    ("text", "separator", "expected"),
    [
        ("1.234,56", ",", Decimal("1234.56")),
        ("1.234.567,8", ",", Decimal("1234567.80")),
        ("1234,56", ",", Decimal("1234.56")),
        ("1,234.56", ".", Decimal("1234.56")),
        ("1,234,567.8", ".", Decimal("1234567.80")),
        ("1234.56", ".", Decimal("1234.56")),
        ("12.5", ".", Decimal("12.50")),
        ("12,5", ",", Decimal("12.50")),
    ],
)
def test_valid_amounts(text: str, separator: str, expected: Decimal) -> None:
    parsed = parse_upload("a.csv", f"x;Jan\nFood;{text}\n".encode(), decimal_separator=separator)
    assert parsed.sheets[0].lines[0].values == {1: expected}


@pytest.mark.parametrize(
    ("text", "separator"),
    [("12.5", ","), ("12,5", "."), ("1.23,45", ","), ("1,23.45", "."), ("1.2345,6", ",")],
)
def test_ambiguous_thousands_separators_are_unreadable(text: str, separator: str) -> None:
    parsed = parse_upload("a.csv", f"x;Jan\nFood;{text}\n".encode(), decimal_separator=separator)
    line = parsed.sheets[0].lines[0]
    assert line.values == {} and line.unreadable_cells == ("B2",)


def _two_years(wb: openpyxl.Workbook) -> None:
    ws = wb.active
    ws.title = "Two years"
    ws.append(["Categoria", "Jan 2025", "Feb 2025", "Jan 2026", "Feb 2026"])
    ws.append(["Food", 10, 20, 30, 40])


def test_headers_keep_their_year_and_the_same_month_of_another_year_is_not_dropped() -> None:
    sheet = parse_upload("y.xlsx", _xlsx(_two_years), decimal_separator=",").sheets[0]
    assert [(h.month, h.year) for h in sheet.headers] == [
        (1, 2025),
        (2, 2025),
        (1, 2026),
        (2, 2026),
    ]
    assert sheet.warnings == []


def test_date_cells_carry_their_year() -> None:
    def build(wb: openpyxl.Workbook) -> None:
        ws = wb.active
        ws.append(["Categoria", datetime(2025, 1, 1), datetime(2026, 1, 1)])
        ws.append(["Food", 1, 2])

    sheet = parse_upload("d.xlsx", _xlsx(build), decimal_separator=",").sheets[0]
    assert [(h.month, h.year) for h in sheet.headers] == [(1, 2025), (1, 2026)]


def test_a_second_header_for_the_same_month_is_left_unplaced_with_a_warning() -> None:
    def build(wb: openpyxl.Workbook) -> None:
        ws = wb.active
        ws.append(["Categoria", "Jan", "Feb", "Jan"])
        ws.append(["Food", 1, 2, 3])

    sheet = parse_upload("dup.xlsx", _xlsx(build), decimal_separator=",").sheets[0]
    assert [h.month for h in sheet.headers] == [1, 2, None]
    assert any("both January" in w for w in sheet.warnings)


def test_a_repeated_month_and_year_is_left_unplaced_with_a_warning() -> None:
    def build(wb: openpyxl.Workbook) -> None:
        ws = wb.active
        ws.append(["Categoria", "Jan 2025", "January 2025"])
        ws.append(["Food", 1, 3])

    sheet = parse_upload("dup.xlsx", _xlsx(build), decimal_separator=",").sheets[0]
    assert [h.month for h in sheet.headers] == [1, None]
    assert any("both January 2025" in w for w in sheet.warnings)


def test_formatting_far_from_the_data_does_not_count_as_size() -> None:
    # Excel records a sheet's "used range" from formatting and chart anchors as well as values:
    # a household workbook with 24 rows of figures and a styled column running to row 2000
    # declares itself 2000x150. The limit is about the cells that hold data, not that.
    def build(wb: openpyxl.Workbook) -> None:
        _summary_and_utility(wb)
        ws = wb["Resumo"]
        ws.cell(row=2000, column=150).fill = openpyxl.styles.PatternFill("solid", fgColor="FFFF00")

    parsed = parse_upload("2026.xlsx", _xlsx(build), decimal_separator=",")
    assert parsed.sheets[0].lines[0].label == "Food"


def test_real_values_beyond_the_limits_are_still_rejected() -> None:
    def build(wb: openpyxl.Workbook) -> None:
        _summary_and_utility(wb)
        wb["Resumo"].cell(row=700, column=1, value="stray figure")

    with pytest.raises(ImportFileError, match="more than"):
        parse_upload("2026.xlsx", _xlsx(build), decimal_separator=",")


def test_title_rows_above_the_months_are_skipped_and_empty_rows_dropped() -> None:
    def build(wb: openpyxl.Workbook) -> None:
        ws = wb.active
        ws.title = "Expenses"
        ws.append(["Household 2025"])
        ws.append([None])
        ws.append([None, "Janeiro", "Fevereiro", "Total"])
        ws.append(["Rent", 500, 500, 1000])
        ws.append([None, None, None, None])
        ws.append(["Total", 500, 500, 1000])

    sheet = parse_upload("2025.xlsx", _xlsx(build), decimal_separator=",").sheets[0]
    assert sheet.orientation == "columns"
    assert [(h.text, h.month) for h in sheet.headers] == [
        ("Janeiro", 1),
        ("Fevereiro", 2),
        ("Total", None),
    ]
    assert [ln.label for ln in sheet.lines] == ["Rent", "Total"]
    assert sheet.lines[0].values == {
        1: Decimal("500.00"),
        2: Decimal("500.00"),
        3: Decimal("1000.00"),
    }
    # The month names were the header, not a row of unreadable amounts.
    assert all(not ln.unreadable_cells for ln in sheet.lines)
    assert sheet.warnings == []


def test_months_from_the_first_column_with_no_labels_take_the_title_as_label() -> None:
    def build(wb: openpyxl.Workbook) -> None:
        ws = wb.active
        ws.title = "Electricity"
        ws.append(["Amount paid"])
        ws.append(["Janeiro", "Fevereiro", "Março"])
        ws.append([41.50, 62.25, 50.10])

    sheet = parse_upload("2025.xlsx", _xlsx(build), decimal_separator=",").sheets[0]
    assert [h.month for h in sheet.headers] == [1, 2, 3]
    assert [ln.label for ln in sheet.lines] == ["Amount paid"]
    assert list(sheet.lines[0].values.values()) == [
        Decimal("41.50"),
        Decimal("62.25"),
        Decimal("50.10"),
    ]
    assert sheet.warnings == []


def test_without_a_title_a_label_less_sheet_is_named_after_the_sheet() -> None:
    def build(wb: openpyxl.Workbook) -> None:
        ws = wb.active
        ws.title = "Água"
        ws.append(["Jan", "Fev"])
        ws.append([12.5, 13])

    sheet = parse_upload("2025.xlsx", _xlsx(build), decimal_separator=",").sheets[0]
    assert [ln.label for ln in sheet.lines] == ["Água"]
