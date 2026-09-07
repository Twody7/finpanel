import logging

import pytest

from finpanel.core.logging import RedactionFilter, redact_text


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


@pytest.mark.parametrize(
    "text",
    [
        "secret=abc",
        "password: hunter2",
        "api_key=abc123",
        "api_keys=abc123",
        "tokens=xyz",
        "Authorization: Bearer x",
    ],
)
def test_redact_text_hides_secret_key_value_pairs(text: str) -> None:
    result = redact_text(text)
    assert "[REDACTED]" in result
    # The secret value itself (whatever followed the separator) must not survive.
    value = text.split(":" if ":" in text else "=", 1)[1].strip().split()[0]
    assert value not in result


@pytest.mark.parametrize(
    "text",
    [
        "status=ok",
        "discard=true",
        "japan=1",
        "whiskey=aged10",
        "monkey=see",
        "RuntimeError: boom",
    ],
)
def test_redact_text_leaves_ordinary_key_value_pairs_untouched(text: str) -> None:
    assert redact_text(text) == text


def test_redact_text_does_not_let_a_label_hide_a_secret_pair() -> None:
    # A non-secret identifier right before a secret pair (the shape
    # traceback.format_exception_only produces, e.g. "RuntimeError: secret=abc ...") must
    # never suppress redaction of the pair that follows it.
    result = redact_text("RuntimeError: secret=abc password=hunter2")
    assert "abc" not in result
    assert "hunter2" not in result
    assert "secret" in result
    assert "password" in result
    assert "RuntimeError" in result


def test_redact_text_redacts_full_bearer_token() -> None:
    result = redact_text("Authorization: Bearer abc.def.ghi")
    assert "abc" not in result
    assert "Authorization" in result


def test_redact_text_redacts_value_containing_equals() -> None:
    assert redact_text("token=a=b") == "token=[REDACTED]"


def test_redact_text_redacts_hyphenated_compound_key() -> None:
    result = redact_text("x-api-key: abc123")
    assert "abc123" not in result
    assert "x-api-key" in result


def test_redact_text_redacts_plural_and_passwd_alias() -> None:
    assert "abc123" not in redact_text("api_keys=abc123")
    assert "hunter2" not in redact_text("passwd=hunter2")
