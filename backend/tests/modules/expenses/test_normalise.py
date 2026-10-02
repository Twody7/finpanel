from finpanel.modules.expenses.normalise import display_description, match_text, normalise


def test_normalise_strips_accents_case_punctuation_and_digit_tokens() -> None:
    assert normalise("Ella Mäkinen-CRDT-6.97-r31dt") == "ella makinen crdt"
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
    assert display_description(None, "Ella Mäkinen-CRDT-6.97-r31dt") == "Ella Mäkinen CRDT"
    assert display_description(None, "20260927 / 0001234") == "20260927 / 0001234"
    assert display_description(None, None) == ""
