import uuid
from datetime import UTC, datetime
from decimal import Decimal

from finpanel.modules.expenses.matching import RuleSpec, amount_fits, best_match, matches

T0 = datetime(2026, 1, 1, tzinfo=UTC)


def _rule(pattern: str, *, created: datetime = T0, id_: uuid.UUID | None = None) -> RuleSpec:
    return RuleSpec(id_ or uuid.uuid4(), pattern, "exclude", (), created)


def test_matches_whole_words_only() -> None:
    assert matches("corner grocer", "compra corner grocer braga")
    assert not matches("doce", "cornergrocer braga")
    assert not matches("corner grocer", "corner")
    assert not matches("", "anything")


def test_longest_pattern_wins() -> None:
    short, long = _rule("corner"), _rule("corner grocer")
    assert best_match("corner grocer braga", [short, long]) == long


def test_ties_go_to_the_oldest_then_to_the_lowest_id() -> None:
    older = _rule("edp", created=T0)
    newer = _rule("gas", created=datetime(2026, 2, 1, tzinfo=UTC))
    assert best_match("edp gas", [newer, older]) == older
    a = _rule("edp", id_=uuid.UUID(int=1))
    b = _rule("gas", id_=uuid.UUID(int=2))
    assert best_match("edp gas", [b, a]) == a


def test_empty_text_never_matches() -> None:
    assert best_match("", [_rule("x")]) is None


def _priced(
    pattern: str, amount: str, currency: str = "EUR", *, created: datetime = T0
) -> RuleSpec:
    return RuleSpec(
        uuid.uuid4(),
        pattern,
        "exclude",
        (),
        created,
        amount=Decimal(amount),
        amount_currency=currency,
    )


def test_a_rule_with_an_amount_matches_only_that_signed_amount_in_its_currency() -> None:
    rule = _priced("streamly", "-9.99")
    assert best_match("streamly", [rule], amount=Decimal("-9.9900"), currency="EUR") == rule
    # Its refund, another price, another currency, or no amount at all: no match.
    assert best_match("streamly", [rule], amount=Decimal("9.99"), currency="EUR") is None
    assert best_match("streamly", [rule], amount=Decimal("-10.99"), currency="EUR") is None
    assert best_match("streamly", [rule], amount=Decimal("-9.99"), currency="USD") is None
    assert best_match("streamly", [rule]) is None


def test_a_rule_with_an_amount_beats_any_rule_without_one() -> None:
    longer_text = _rule("streamly premium")
    priced = _priced("streamly", "-15.99")
    text = "streamly premium"
    assert (
        best_match(text, [longer_text, priced], amount=Decimal("-15.99"), currency="EUR") == priced
    )
    assert (
        best_match(text, [longer_text, priced], amount=Decimal("-9.99"), currency="EUR")
        == longer_text
    )


def test_among_rules_with_an_amount_the_usual_order_applies() -> None:
    short = _priced("streamly", "-9.99")
    long = _priced("streamly premium", "-9.99")
    assert (
        best_match("streamly premium", [short, long], amount=Decimal("-9.99"), currency="EUR")
        == long
    )


def test_amount_fits() -> None:
    assert amount_fits(None, None, Decimal("1"), "EUR")
    assert amount_fits(None, None, None, None)
    assert amount_fits(Decimal("-9.99"), "EUR", Decimal("-9.990"), "EUR")
    assert not amount_fits(Decimal("-9.99"), "EUR", None, None)
