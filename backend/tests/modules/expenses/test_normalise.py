from finpanel.modules.expenses.normalise import display_description, match_text, normalise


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
    assert display_description("Corner  Doce", "x") == "Corner Grocer"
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
