import logging

from finpanel.core.logging import RedactionFilter


def _rec(msg: str, **extra: object) -> logging.LogRecord:
    rec = logging.LogRecord("t", logging.INFO, "f", 1, msg, None, None)
    for k, v in extra.items():
        setattr(rec, k, v)
    return rec


def test_redacts_secret_like_keys() -> None:
    rec = _rec("x", password="hunter2", api_token="abc", iban="PT50000201231234567890154")
    RedactionFilter().filter(rec)
    assert rec.password == "[REDACTED]"  # type: ignore[attr-defined]
    assert rec.api_token == "[REDACTED]"  # type: ignore[attr-defined]
    assert rec.iban == "[REDACTED]"  # type: ignore[attr-defined]


def test_redacts_iban_and_card_numbers_in_message() -> None:
    rec = _rec("paid from PT50000201231234567890154 with 4111111111111111")
    RedactionFilter().filter(rec)
    assert "PT50" not in rec.getMessage() and "4111" not in rec.getMessage()
    assert rec.getMessage().count("[REDACTED]") == 2
