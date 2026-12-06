"""Turning bank text into something a rule can match and a person can read.

Banks pad descriptions with references, card numbers, amounts and dates that change on every
entry, so any token containing a digit is dropped: "COMPRA 4421 CORNER GROCER" and "COMPRA 9310
CORNER GROCER" must look the same to a rule. Accents and case are folded for the same reason.
The ISO 20022 credit/debit codes some banks leave in the text ("CRDT", "DBIT") say nothing
about who was paid, so they go too, but only as whole words.
"""

from __future__ import annotations

import re
import unicodedata

_SEPARATORS = re.compile(r"[\W_]+", re.UNICODE)
_DIGIT = re.compile(r"\d")
_DISPLAY_SEPARATORS = re.compile(r"[\s\-_/|*]+")
_BANK_CODES = frozenset({"crdt", "dbit"})


def _noise(token: str) -> bool:
    return bool(_DIGIT.search(token)) or token.casefold() in _BANK_CODES


def _fold(text: str) -> str:
    decomposed = unicodedata.normalize("NFKD", text)
    return "".join(c for c in decomposed if not unicodedata.combining(c)).casefold()


def normalise(text: str | None) -> str:
    if not text:
        return ""
    tokens = _SEPARATORS.sub(" ", _fold(text)).split()
    return " ".join(t for t in tokens if not _noise(t))


def match_text(counterparty: str | None, remittance: str | None) -> str:
    return normalise(counterparty) or normalise(remittance)


def display_description(counterparty: str | None, remittance: str | None) -> str:
    """Line 1 of a transaction row: the counterparty, else the remittance without its noise."""
    if counterparty and normalise(counterparty):
        return " ".join(w for w in counterparty.split() if w.casefold() not in _BANK_CODES)
    if not remittance:
        return ""
    words = [w for w in _DISPLAY_SEPARATORS.split(remittance.strip()) if w and not _noise(w)]
    return " ".join(words) or remittance.strip()


# "Ref: 88213", "id=93AF2": a label stuck to a value with digits says nothing about who was
# paid. Matched as a pair, so the label goes with its value.
_LABELLED_VALUE = re.compile(r"[^\s:#=]+\s*[:#=]\s*\S*\d\S*")
_SEARCH_SEPARATORS = re.compile(r"[\s\-_/|*;,]+")
_EDGE_PUNCTUATION = "()[]{}<>\"'.,:;!?"
# A masked card number: "XXXX", "****".
_MASK = re.compile(r"^[xX*\u2022]{3,}$")
SEARCH_WORDS = 8
SEARCH_CHARS = 100
# Only the first few words are ever kept, and `_LABELLED_VALUE` is quadratic on one long word:
# a bank text is looked at up to its last space within this many characters.
_SEARCH_SCAN = 1000


def _search_words(text: str) -> list[str]:
    if len(text) > _SEARCH_SCAN:
        head = text[:_SEARCH_SCAN]
        text = head[: max(head.rfind(" "), 0)]
    words: list[str] = []
    for raw in _SEARCH_SEPARATORS.split(_LABELLED_VALUE.sub(" ", text)):
        word = raw.strip(_EDGE_PUNCTUATION)
        if not word or _DIGIT.search(word) or _MASK.match(word):
            continue
        if word.casefold() in _BANK_CODES:
            continue
        words.append(word)
    return words


def search_text(counterparty: str | None, remittance: str | None) -> str:
    """The merchant part of an entry, to look it up on the web.

    Card numbers, IBANs, dates, amounts and references all carry digits, so any word with one
    goes, as do masked card numbers and "label: value" references. Only this text ever leaves
    finpanel (in a link, or to a search API the household configured), so it is kept to the
    first few words of the counterparty, else of the remittance. Structural rules only: no
    word lists, in any language.
    """
    for source in (counterparty, remittance):
        words = _search_words(source or "")
        if words:
            return " ".join(words[:SEARCH_WORDS])[:SEARCH_CHARS].rstrip()
    return ""
