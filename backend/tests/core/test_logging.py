import json
import logging
import sys
import time
from collections.abc import Iterator

import pytest

from finpanel.core.logging import JsonFormatter, RedactionFilter, redact_text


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


def test_redact_text_does_not_blow_up_on_long_hyphenated_text() -> None:
    # A long hyphen/underscore-heavy string with no secret in it (e.g. a slug-heavy URL
    # path) must not make the key/value regex's backtracking quadratic.
    text = "ab-" * 16000
    start = time.perf_counter()
    result = redact_text(text)
    elapsed = time.perf_counter() - start
    assert result == text
    assert elapsed < 0.5


def test_json_formatter_redacts_the_exception_traceback() -> None:
    # RedactionFilter skips exc_info/exc_text entirely, and JsonFormatter emits the raw
    # traceback text as payload["exc"] - a secret in a raised exception's message must not
    # bypass redaction just because it travels via exc_info instead of a log field.
    try:
        raise RuntimeError("token=abc")
    except RuntimeError:
        rec = logging.LogRecord("t", logging.ERROR, "f", 1, "boom", None, sys.exc_info())
    RedactionFilter().filter(rec)
    payload = json.loads(JsonFormatter().format(rec))
    assert "abc" not in payload["exc"]
    assert "token=[REDACTED]" in payload["exc"]


def test_redact_text_still_redacts_past_a_long_compound_key() -> None:
    # The key has 7 "-"/"_"-joined segments before "key", more than the 4-segment cap used
    # to bound backtracking - the match must still be found by anchoring on a later segment
    # boundary rather than missing the secret entirely.
    result = redact_text("very-long-" * 3 + "api_key=abc")
    assert result.endswith("api_key=[REDACTED]")
    assert "abc" not in result


# The shapes a secret takes that the pattern once missed (S3-5).
@pytest.mark.parametrize(
    "text",
    [
        "https://www.example.com/query?function=X&apikey=SECRETXYZ",
        '{"access_token": "SECRETXYZ", "expires_in": 3599}',
        '{"refresh_token":"SECRETXYZ"}',
        "{'secret': 'SECRETXYZ'}",
        "{'client_secret': 'SECRET XYZ with spaces'}",
        "accesstoken=SECRETXYZ",
    ],
)
def test_redact_text_hides_glued_and_quoted_secret_keys(text: str) -> None:
    out = redact_text(text)
    assert "SECRET" not in out, out
    assert "[REDACTED]" in out


def test_redact_text_drops_sql_parameters() -> None:
    """SQLAlchemy's error text carries a statement's bound values: an entry's description,
    an amount, a counterparty's account."""
    text = (
        "(IntegrityError) duplicate key\n[SQL: INSERT INTO t (a, b) VALUES ($1, $2)]\n"
        "[parameters: ('Maria Example rent', Decimal('-750.00'))]\n(Background on this error)"
    )
    out = redact_text(text)
    assert "Maria" not in out and "750" not in out
    assert "[SQL: INSERT INTO t" in out and "(Background on this error)" in out


def test_redaction_filter_redacts_args_that_are_not_strings() -> None:
    rec = logging.LogRecord(
        "t",
        logging.INFO,
        "f",
        1,
        "failed: %s %s",
        (RuntimeError("token=abc"), {"secret": "x1"}),
        None,
    )
    RedactionFilter().filter(rec)
    message = rec.getMessage()
    assert "abc" not in message and "x1" not in message
    assert message.startswith("failed: ")


def test_redaction_filter_keeps_typed_and_mapping_args_working() -> None:
    rec = logging.LogRecord("t", logging.INFO, "f", 1, "%d rows, %.1f s", (3, 1.25), None)
    RedactionFilter().filter(rec)
    assert rec.getMessage() == "3 rows, 1.2 s"
    rec = logging.LogRecord(
        "t", logging.INFO, "f", 1, "%(n)d for password=%(p)s", ({"n": 2, "p": "pw1"},), None
    )
    RedactionFilter().filter(rec)
    assert rec.getMessage() == "2 for password=[REDACTED]"


@pytest.fixture
def _root_logging() -> Iterator[None]:
    root = logging.getLogger()
    handlers, level = root.handlers[:], root.level
    yield
    root.handlers[:] = handlers
    root.setLevel(level)


@pytest.mark.usefixtures("_root_logging")
async def test_debug_logging_never_shows_httpcore_lines(capsys: pytest.CaptureFixture[str]) -> None:
    """httpcore logs each connection's host and every response header (a Drive upload URL in
    `Location`, Yahoo's `Set-Cookie`) at DEBUG, on child loggers no filter on `httpcore`
    reaches (O-2). A real round trip, since MockTransport never goes through httpcore."""
    import threading
    from http.server import BaseHTTPRequestHandler, HTTPServer

    import httpx

    from finpanel.core.logging import configure_logging

    class Answer(BaseHTTPRequestHandler):
        def do_GET(self) -> None:
            self.send_response(200)
            self.send_header("Location", "https://upload.example/?upload_id=CAPABILITY123")
            self.send_header("Set-Cookie", "A3=COOKIE123")
            self.send_header("Content-Length", "0")
            self.end_headers()

        def log_message(self, *args: object) -> None:
            return None

    server = HTTPServer(("127.0.0.1", 0), Answer)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    try:
        configure_logging("DEBUG")
        async with httpx.AsyncClient() as client:
            await client.get(f"http://127.0.0.1:{server.server_port}/x")
        logging.getLogger("finpanel.test").debug("still logging at debug")
    finally:
        server.shutdown()
    err = capsys.readouterr().err
    assert "still logging at debug" in err
    assert "CAPABILITY123" not in err and "COOKIE123" not in err
    assert "httpcore" not in err
