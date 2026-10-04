"""Recognising a spreadsheet header as a month, in the common European languages.

Names are stored folded (lower case, accents dropped), as headers are compared that way, and
each one means a single month in every language listed.
"""

from __future__ import annotations

import re
import unicodedata
from datetime import date, datetime

# English, Portuguese, Spanish, French, Italian, German, Dutch: full names and the usual
# abbreviations.
_NAMES: dict[int, tuple[str, ...]] = {
    1: (
        "jan",
        "january",
        "janeiro",
        "ene",
        "enero",
        "janv",
        "janvier",
        "gen",
        "gennaio",
        "januar",
        "jaen",
        "januari",
    ),
    2: (
        "feb",
        "fev",
        "february",
        "fevereiro",
        "febrero",
        "fevr",
        "fevrier",
        "febbraio",
        "februar",
        "februari",
    ),
    3: ("mar", "march", "marco", "marzo", "mars", "marz", "maerz", "mrz", "maart", "mrt"),
    4: ("apr", "abr", "april", "abril", "avr", "avril", "aprile"),
    5: ("may", "mai", "maio", "mayo", "maggio", "mag", "mei"),
    6: ("jun", "june", "junho", "junio", "juin", "giu", "giugno", "juni"),
    7: ("jul", "july", "julho", "julio", "juil", "juillet", "lug", "luglio", "juli"),
    8: ("aug", "ago", "august", "agosto", "aout", "augustus"),
    9: ("sep", "sept", "set", "september", "setembro", "septiembre", "septembre", "settembre"),
    10: (
        "oct",
        "out",
        "october",
        "outubro",
        "octubre",
        "octobre",
        "ott",
        "ottobre",
        "okt",
        "oktober",
    ),
    11: ("nov", "november", "novembro", "noviembre", "novembre"),
    12: (
        "dec",
        "dez",
        "december",
        "dezembro",
        "dic",
        "diciembre",
        "decembre",
        "dicembre",
        "dezember",
    ),
}
_LOOKUP = {name: month for month, names in _NAMES.items() for name in names}
_YEAR_MONTH = re.compile(r"^(\d{4})[-/.](\d{1,2})$")
_MONTH_YEAR = re.compile(r"^(\d{1,2})[-/.](\d{4})$")


def _fold(text: str) -> str:
    decomposed = unicodedata.normalize("NFKD", text)
    return "".join(c for c in decomposed if not unicodedata.combining(c)).casefold().strip()


def _valid(month: int) -> int | None:
    return month if 1 <= month <= 12 else None


def month_year_of(value: object) -> tuple[int, int | None] | None:
    """The month a header names and the year it carries, when it carries one."""
    if isinstance(value, datetime | date):
        return value.month, value.year
    if not isinstance(value, str):
        return None
    text = _fold(value)
    if not text:
        return None
    if m := _YEAR_MONTH.match(text):
        month = _valid(int(m.group(2)))
        return None if month is None else (month, int(m.group(1)))
    if m := _MONTH_YEAR.match(text):
        month = _valid(int(m.group(1)))
        return None if month is None else (month, int(m.group(2)))
    tokens = [t for t in re.split(r"[\s\-/]+", text) if t]
    if not tokens:  # only separators, such as a lone "-"
        return None
    month = _LOOKUP.get(tokens[0].rstrip("."))
    if month is None:
        return None
    year = None
    if len(tokens) > 1 and tokens[1].isdigit():
        if len(tokens[1]) == 4:
            year = int(tokens[1])
        elif len(tokens[1]) == 2:
            year = 2000 + int(tokens[1])
    return month, year


def month_of(value: object) -> int | None:
    found = month_year_of(value)
    return None if found is None else found[0]
