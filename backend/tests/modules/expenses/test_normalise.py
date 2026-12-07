import time

import pytest

from finpanel.modules.expenses.normalise import (
    display_description,
    match_text,
    normalise,
    search_text,
)


def test_normalise_strips_accents_case_punctuation_and_digit_tokens() -> None:
    assert normalise("Ella Mäkinen-CRDT-6.97-r31dt") == "ella makinen"
    assert normalise("  FARMÁCIA  Silva, Lda. ") == "farmacia silva lda"
    assert normalise("COMPRA 4421 CORNER GROCER BRAGA") == "compra corner grocer braga"


def test_normalise_of_nothing_meaningful_is_empty() -> None:
    assert normalise(None) == ""
    assert normalise("20260927 / 0001234") == ""


def test_match_text_falls_back_to_remittance() -> None:
    assert match_text("Corner Grocer", "ignored") == "corner grocer"
    assert match_text(None, "EDP Comercial 123") == "edp comercial"
    assert match_text("  1234 ", "EDP Comercial") == "edp comercial"


def test_display_description_prefers_counterparty_then_cleaned_remittance() -> None:
    assert display_description("Corner  Grocer", "x") == "Corner Grocer"
    assert display_description(None, "Ella Mäkinen-CRDT-6.97-r31dt") == "Ella Mäkinen"
    assert display_description(None, "20260927 / 0001234") == "20260927 / 0001234"
    assert display_description(None, None) == ""


def test_iso_credit_and_debit_codes_are_dropped_as_whole_tokens() -> None:
    assert normalise("Onni Nieminen CRDT mpqbc") == "onni nieminen mpqbc"
    assert normalise("dbit Corner Grocer") == "corner grocer"
    # Only the standalone code goes: words that merely contain it stay.
    assert normalise("Crdtx Dbits") == "crdtx dbits"
    assert display_description(None, "Onni Nieminen CRDT mpqbc") == "Onni Nieminen mpqbc"
    assert display_description(None, "DBIT/Corner Grocer") == "Corner Grocer"
    assert display_description(None, "CRDT 1234") == "CRDT 1234"
    assert display_description("Onni Nieminen CRDT", None) == "Onni Nieminen"


def test_search_text_keeps_the_merchant_and_drops_what_identifies_the_payment() -> None:
    assert search_text("CORNER BAKERY LDA", "COMPRA 4421 CORNER BAKERY 12/09") == (
        "CORNER BAKERY LDA"
    )
    assert search_text(None, "CARD XXXX1234 STREAMLY.COM 14-09-2026 Ref: 88213") == (
        "CARD STREAMLY.COM"
    )
    assert search_text(None, "TRF PT50 0002 0123 1234 5678 9015 4 BLUEBIRD LETTINGS") == (
        "TRF BLUEBIRD LETTINGS"
    )
    assert search_text("**** Acme Gym", None) == "Acme Gym"
    assert search_text("Northwind Energy CRDT", None) == "Northwind Energy"
    assert search_text(None, "id=93AF2 (Village Butcher)") == "Village Butcher"


def test_search_text_falls_back_to_the_remittance_and_may_be_empty() -> None:
    assert search_text("12345", "Corner Bakery") == "Corner Bakery"
    assert search_text("2026-09-01", "#4471") == ""
    assert search_text(None, None) == ""


def test_search_text_is_short() -> None:
    words = " ".join(f"word{c}" for c in "abcdefghijkl")
    assert search_text(words, None) == "worda wordb wordc wordd worde wordf wordg wordh"
    assert len(search_text("q" * 300, None)) == 100


@pytest.mark.parametrize("text", ["a" * 20_000, "a: " + "b" * 20_000], ids=["word", "label"])
def test_search_text_of_a_huge_bank_text_is_quick(text: str) -> None:
    """The labelled-value pattern is quadratic on one long word: only the start is looked at."""

    started = time.perf_counter()
    search_text(text, None)
    assert time.perf_counter() - started < 0.1


def test_search_text_keeps_whole_words_when_it_cuts_a_long_text() -> None:
    assert search_text("Corner Grocer " + "x" * 2000 + "1", None) == "Corner Grocer"
