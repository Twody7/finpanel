from __future__ import annotations

import io
import zipfile
from datetime import datetime
from decimal import Decimal

import openpyxl
import pytest

from finpanel.modules.expenses import importer
from finpanel.modules.expenses.importer import ImportFileError, Line, ParsedSheet, parse_upload

MONTHS = ["Jan", "Fev", "Mar", "Abr", "Mai", "Jun", "Jul", "Ago", "Set", "Out", "Nov", "Dez"]


def _xlsx(build: object) -> bytes:
    wb = openpyxl.Workbook()
    build(wb)  # type: ignore[operator]
    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()


def _row(sheet: ParsedSheet, label: str) -> Line:
    return next(ln for ln in sheet.lines if ln.label == label)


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


def test_every_row_and_column_comes_through_as_written_with_no_guessing() -> None:
    parsed = parse_upload("2026.xlsx", _xlsx(_summary_and_utility), decimal_separator=",")
    assert parsed.kind == "xlsx" and [s.name for s in parsed.sheets] == ["Resumo", "Electricity"]
    resumo = parsed.sheets[0]
    assert resumo.orientation == "columns" and resumo.warnings == []
    # Columns are named as the person sees them; which month each is, they choose.
    assert [h.text for h in resumo.headers][:4] == ["A", "B", "C", "D"]
    # The row of month names is just a row of text, like any other.
    header = _row(resumo, "Categoria")
    assert header.values == {} and header.texts[1] == "Jan"
    food = _row(resumo, "Food")
    assert food.values == {1: Decimal("412.50"), 2: Decimal("0.30")}  # never a float
    assert food.texts == {0: "Food"}
    # A totals row is a row like any other: the person unticks it.
    assert _row(resumo, "Total").values == {1: Decimal("1000.00")}


def test_dates_are_shown_as_written_and_never_summed() -> None:
    elec = parse_upload("2026.xlsx", _xlsx(_summary_and_utility), decimal_separator=",").sheets[1]
    january = _row(elec, "2026-01-01")
    assert january.values == {1: Decimal("61.02"), 2: Decimal("210.00")}
    assert january.texts == {0: "2026-01-01"}


def test_months_down_rows_turns_the_grid_and_names_columns_by_row_number() -> None:
    elec = parse_upload(
        "2026.xlsx",
        _xlsx(_summary_and_utility),
        decimal_separator=",",
        orientations={"Electricity": "rows"},
    ).sheets[1]
    assert elec.orientation == "rows"
    assert [h.text for h in elec.headers] == ["1", "2", "3"]
    assert _row(elec, "Cost").values == {1: Decimal("61.02"), 2: Decimal("58.40")}


def test_formulas_without_a_saved_value_are_reported_not_zeroed() -> None:
    parsed = parse_upload("2026.xlsx", _xlsx(_summary_and_utility), decimal_separator=",")
    formula = _row(parsed.sheets[0], "Formula")
    assert formula.formula_cells == ("B4",)
    assert formula.values == {}


def test_empty_rows_are_dropped_and_a_row_without_text_is_named_by_its_number() -> None:
    def build(wb: openpyxl.Workbook) -> None:
        ws = wb.active
        ws.append(["Household 2025"])
        ws.append([None])
        ws.append([41.5, 62.25])

    sheet = parse_upload("2025.xlsx", _xlsx(build), decimal_separator=",").sheets[0]
    assert [ln.label for ln in sheet.lines] == ["Household 2025", "Row 3"]
    assert sheet.lines[1].values == {0: Decimal("41.50"), 1: Decimal("62.25")}


def test_openpyxl_parses_xml_through_defusedxml() -> None:
    from openpyxl.xml import DEFUSEDXML

    assert DEFUSEDXML is True


def test_portuguese_excel_csv_in_cp1252() -> None:
    text = "Categoria;Jan;Fev\nAlimentação;1.234,56 €;(12,00)\nÁgua;-;7\n"
    parsed = parse_upload("2026.csv", text.encode("cp1252"), decimal_separator=",")
    (sheet,) = parsed.sheets
    assert parsed.delimiter == ";"
    assert _row(sheet, "Alimentação").values == {1: Decimal("1234.56"), 2: Decimal("-12.00")}
    assert _row(sheet, "Água").values == {2: Decimal("7.00")}


def test_unreadable_numbers_are_reported_and_words_are_text() -> None:
    parsed = parse_upload("a.csv", b"x,Jan,Feb\nFood,12.3.4,abc\n", decimal_separator=".")
    food = _row(parsed.sheets[0], "Food")
    assert food.unreadable_cells == ("B2",)
    assert food.texts[2] == "abc"


def test_rejects_oversized_files() -> None:
    assert importer.MAX_FILE_BYTES == 5 * 1_048_576
    with pytest.raises(ImportFileError, match="larger than 5 MB"):
        parse_upload("a.csv", b"x" * (importer.MAX_FILE_BYTES + 1), decimal_separator=".")


def test_rejects_zip_bombs_before_parsing() -> None:
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr("xl/bomb.xml", b"a" * (importer.MAX_UNCOMPRESSED + 1))
    with pytest.raises(ImportFileError) as err:
        parse_upload("bomb.xlsx", buf.getvalue(), decimal_separator=".")
    # The problem, then the next step, as the upload step's own messages do.
    assert str(err.value) == (
        "The file unpacks to more than 20 MB. Save just the sheet you want to import as .csv, "
        "then choose that file."
    )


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
    text = "Categoria;Jan;Fev\nRent;1 234,56 €;1 234,56 €\n"
    parsed = parse_upload("a.csv", text.encode("utf-8"), decimal_separator=",")
    assert _row(parsed.sheets[0], "Rent").values == {
        1: Decimal("1234.56"),
        2: Decimal("1234.56"),
    }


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
    assert _row(parsed.sheets[0], "Food").values == {1: expected}


@pytest.mark.parametrize(
    ("text", "separator"),
    [("12.5", ","), ("12,5", "."), ("1.23,45", ","), ("1,23.45", "."), ("1.2345,6", ",")],
)
def test_ambiguous_thousands_separators_are_unreadable(text: str, separator: str) -> None:
    parsed = parse_upload("a.csv", f"x;Jan\nFood;{text}\n".encode(), decimal_separator=separator)
    line = _row(parsed.sheets[0], "Food")
    assert line.values == {} and line.unreadable_cells == ("B2",)


def test_formatting_far_from_the_data_does_not_count_as_size() -> None:
    # Excel records a sheet's "used range" from formatting and chart anchors as well as values:
    # a household workbook with 24 rows of figures and a styled column running to row 2000
    # declares itself 2000x150. The limit is about the cells that hold data, not that.
    def build(wb: openpyxl.Workbook) -> None:
        _summary_and_utility(wb)
        ws = wb["Resumo"]
        ws.cell(row=2000, column=150).fill = openpyxl.styles.PatternFill("solid", fgColor="FFFF00")

    parsed = parse_upload("2026.xlsx", _xlsx(build), decimal_separator=",")
    assert _row(parsed.sheets[0], "Food").values[1] == Decimal("412.50")


def test_real_values_beyond_the_limits_are_still_rejected() -> None:
    def build(wb: openpyxl.Workbook) -> None:
        _summary_and_utility(wb)
        wb["Resumo"].cell(row=700, column=1, value="stray figure")

    with pytest.raises(ImportFileError, match="more than"):
        parse_upload("2026.xlsx", _xlsx(build), decimal_separator=",")


def test_a_chart_sheet_is_left_out_not_a_crash() -> None:
    from openpyxl.chart import BarChart, Reference

    def build(wb: openpyxl.Workbook) -> None:
        ws = wb.active
        ws.title = "Resumo"
        ws.append(["Categoria", "Jan", "Fev"])
        ws.append(["Casa", 10, 20])
        chart = BarChart()
        chart.add_data(
            Reference(ws, min_col=2, min_row=1, max_col=3, max_row=2), titles_from_data=True
        )
        wb.create_chartsheet("Gráfico").add_chart(chart)
        wb.create_sheet("Notas").append(["nota", 1])

    parsed = parse_upload("2025.xlsx", _xlsx(build), decimal_separator=",")
    assert [s.name for s in parsed.sheets] == ["Resumo", "Notas"]
    assert _row(parsed.sheets[0], "Casa").values == {1: Decimal("10.00"), 2: Decimal("20.00")}


def test_a_workbook_of_only_chart_sheets_says_there_is_nothing_to_import() -> None:
    from openpyxl.chart import BarChart, Reference

    def build(wb: openpyxl.Workbook) -> None:
        ws = wb.active
        ws.append(["Categoria", "Jan"])
        ws.append(["Casa", 10])
        chart = BarChart()
        chart.add_data(Reference(ws, min_col=2, min_row=1, max_row=2), titles_from_data=True)
        wb.create_chartsheet("Gráfico").add_chart(chart)
        wb.remove(ws)

    with pytest.raises(ImportFileError, match="no worksheets"):
        parse_upload("2025.xlsx", _xlsx(build), decimal_separator=",")


def test_chart_sheets_do_not_count_toward_the_sheet_limit() -> None:
    from openpyxl.chart import BarChart, Reference

    def build(wb: openpyxl.Workbook) -> None:
        wb.active.append(["Categoria", "Jan"])
        for i in range(importer.MAX_SHEETS - 1):
            wb.create_sheet(f"S{i}").append(["Categoria", "Jan"])
        ws = wb.active
        chart = BarChart()
        chart.add_data(Reference(ws, min_col=2, min_row=1, max_row=1))
        wb.create_chartsheet("Gráfico").add_chart(chart)

    parsed = parse_upload("2025.xlsx", _xlsx(build), decimal_separator=",")
    assert len(parsed.sheets) == importer.MAX_SHEETS


def test_quantum_keeps_four_decimals() -> None:
    def build(wb: openpyxl.Workbook) -> None:
        wb.active.append(["Used", "12,3456"])

    data = _xlsx(build)
    fine = parse_upload("a.xlsx", data, decimal_separator=",", quantum=Decimal("0.0001"))
    assert fine.sheets[0].lines[0].values == {1: Decimal("12.3456")}
    assert parse_upload("a.xlsx", data, decimal_separator=",").sheets[0].lines[0].values == {
        1: Decimal("12.35")
    }


def test_a_long_run_of_digits_is_read_in_linear_time() -> None:
    """The numeric-looking check once tried every split of a digit run before failing on the
    letter after it: 50,000 digits took seconds, a 1 MB xlsx cell hours. Now it is text."""
    import time

    cell = b"1" * 50_000 + b"x"
    started = time.perf_counter()
    parsed = parse_upload("a.csv", b"x,Jan\nFood," + cell + b"\n", decimal_separator=".")
    assert time.perf_counter() - started < 0.5
    assert _row(parsed.sheets[0], "Food").values == {}


def test_a_number_too_long_for_a_cell_is_unreadable_not_a_crash() -> None:
    """openpyxl's int() refuses more than 4,300 digits while it walks the rows."""
    with pytest.raises(ImportFileError):
        parse_upload("a.xlsx", long_number_xlsx(), decimal_separator=".")


def long_number_xlsx() -> bytes:
    """A sheet whose B1 is a 5,000-digit number (openpyxl itself won't write one)."""

    def build(wb: openpyxl.Workbook) -> None:
        wb.active.append(["Food", 1])

    source = zipfile.ZipFile(io.BytesIO(_xlsx(build)))
    out = io.BytesIO()
    with zipfile.ZipFile(out, "w") as target:
        for info in source.infolist():
            data = source.read(info)
            if info.filename == "xl/worksheets/sheet1.xml":
                data = data.replace(b"<v>1</v>", b"<v>" + b"1" * 5000 + b"</v>")
                assert b"1" * 5000 in data
            target.writestr(info, data)
    return out.getvalue()
