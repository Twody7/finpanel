"""Turning bank text into something a rule can match and a person can read.

Banks pad descriptions with references, card numbers, amounts and dates that change on every
entry, so any token containing a digit is dropped: "COMPRA 4421 CORNER GROCER" and "COMPRA 9310
CORNER GROCER" must look the same to a rule. Accents and case are folded for the same reason.
"""

from __future__ import annotations

import re
import unicodedata

_SEPARATORS = re.compile(r"[\W_]+", re.UNICODE)
_DIGIT = re.compile(r"\d")
_DISPLAY_SEPARATORS = re.compile(r"[\s\-_/|*]+")


def _fold(text: str) -> str:
    decomposed = unicodedata.normalize("NFKD", text)
    return "".join(c for c in decomposed if not unicodedata.combining(c)).casefold()


def normalise(text: str | None) -> str:
    if not text:
        return ""
    tokens = _SEPARATORS.sub(" ", _fold(text)).split()
    return " ".join(t for t in tokens if not _DIGIT.search(t))


def match_text(counterparty: str | None, remittance: str | None) -> str:
    return normalise(counterparty) or normalise(remittance)


def display_description(counterparty: str | None, remittance: str | None) -> str:
    """Line 1 of a transaction row: the counterparty, else the remittance without its noise."""
    if counterparty and normalise(counterparty):
        return " ".join(counterparty.split())
    if not remittance:
        return ""
    words = [w for w in _DISPLAY_SEPARATORS.split(remittance.strip()) if w and not _DIGIT.search(w)]
    return " ".join(words) or remittance.strip()
