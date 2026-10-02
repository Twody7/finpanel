import uuid
from datetime import UTC, datetime

from finpanel.modules.expenses.matching import RuleSpec, best_match, matches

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
