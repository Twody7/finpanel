"""Dev only: write a sample month × category workbook with several sheets for the import wizard.

cd backend && uv run python ../scripts/dev/make_sample_workbook.py /tmp/finpanel-sample.xlsx
"""

from __future__ import annotations

import sys
from datetime import datetime

import openpyxl

MONTHS = ["Jan", "Fev", "Mar", "Abr", "Mai", "Jun", "Jul", "Ago"]


def main(out: str) -> None:
    wb = openpyxl.Workbook()
    ws = wb.active
    ws.title = "Resumo"
    ws.append(["Categoria", *MONTHS])
    for name, base in [
        ("Food", 410),
        ("Rent", 850),
        ("Transport", 120),
        ("Health", 45),
        ("Electricity", 62),
        ("Salary", 2950),
    ]:
        ws.append([name, *[base + i * 3.15 for i in range(len(MONTHS))]])
    ws.append(["Total", *[f"=SUM({c}2:{c}6)" for c in "BCDEFGHI"]])
    for sheet, unit in [("Electricity", "kWh"), ("Water", "m³"), ("Gas", "m³")]:
        u = wb.create_sheet(sheet)
        u.append(["Mês", "Custo", unit])
        for m in range(1, 9):
            u.append([datetime(datetime.now().year, m, 1), 40 + m * 2.5, 100 + m * 7])
    wb.save(out)
    print(f"wrote {out}")


if __name__ == "__main__":
    main(sys.argv[1])
