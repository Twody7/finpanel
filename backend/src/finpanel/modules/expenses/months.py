"""Recognising a spreadsheet header as a month, in English or Portuguese."""

from __future__ import annotations

import re
import unicodedata
from datetime import date, datetime

_NAMES: dict[int, tuple[str, ...]] = {
    1: ("jan", "january", "janeiro"),
    2: ("feb", "fev", "february", "fevereiro"),
    3: ("mar", "march", "marco"),
    4: ("apr", "abr", "april", "abril"),
    5: ("may", "mai", "maio"),
    6: ("jun", "june", "junho"),
    7: ("jul", "july", "julho"),
    8: ("aug", "ago", "august", "agosto"),
    9: ("sep", "sept", "set", "september", "setembro"),
    10: ("oct", "out", "october", "outubro"),
    11: ("nov", "november", "novembro"),
    12: ("dec", "dez", "december", "dezembro"),
}
_LOOKUP = {name: month for month, names in _NAMES.items() for name in names}
_YEAR_MONTH = re.compile(r"^\d{4}[-/.](\d{1,2})$")
_MONTH_YEAR = re.compile(r"^(\d{1,2})[-/.]\d{4}$")


def _fold(text: str) -> str:
    decomposed = unicodedata.normalize("NFKD", text)
    return "".join(c for c in decomposed if not unicodedata.combining(c)).casefold().strip()


def _valid(month: int) -> int | None:
    return month if 1 <= month <= 12 else None


def month_of(value: object) -> int | None:
    if isinstance(value, datetime | date):
        return value.month
    if not isinstance(value, str):
        return None
    text = _fold(value)
    if not text:
        return None
    if m := _YEAR_MONTH.match(text):
        return _valid(int(m.group(1)))
    if m := _MONTH_YEAR.match(text):
        return _valid(int(m.group(1)))
    word = re.split(r"[\s\-/]+", text)[0].rstrip(".")
    return _LOOKUP.get(word)
