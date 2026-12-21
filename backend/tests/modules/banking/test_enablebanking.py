from __future__ import annotations

import base64
import json
import logging
import secrets
from dataclasses import replace
from datetime import UTC, date, datetime
from decimal import Decimal
from typing import Any

import httpx
import pytest
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import padding, rsa

from finpanel.core.logging import JsonFormatter
from finpanel.modules.banking.enablebanking import (
    TOKEN_TTL_SECONDS,
    EnableBankingProvider,
    build_token,
)
from finpanel.modules.banking.provider import (
    AuthorizationRequest,
    ProviderAuthError,
    ProviderConsentError,
    ProviderMisconfigured,
    ProviderRateLimited,
    ProviderRedirectNotAllowed,
    ProviderUnavailable,
)


@pytest.fixture(scope="module")
def private_key_pem() -> str:
    # 2048 rather than the production 4096: this runs on every test session and only has to
    # be a valid RSA key. `keypair.MIN_KEY_SIZE` is 2048, so it still passes validation.
    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    return key.private_bytes(
        encoding=serialization.Encoding.PEM,
        format=serialization.PrivateFormat.PKCS8,
        encryption_algorithm=serialization.NoEncryption(),
    ).decode()


def _segment(value: str) -> dict[str, Any]:
    padded = value + "=" * (-len(value) % 4)
    decoded = json.loads(base64.urlsafe_b64decode(padded))
    assert isinstance(decoded, dict)
    return decoded


def _provider(
    private_key_pem: str, handler: Any, *, psu_headers: dict[str, str] | None = None
) -> EnableBankingProvider:
    client = httpx.AsyncClient(transport=httpx.MockTransport(handler))
    return EnableBankingProvider("app-123", private_key_pem, client=client, psu_headers=psu_headers)


def test_token_carries_the_documented_header_and_claims(private_key_pem: str) -> None:
    now = datetime(2026, 9, 14, 12, 0, tzinfo=UTC)
    token = build_token(private_key_pem, "app-123", now=now)
    header_b64, claims_b64, signature_b64 = token.split(".")
    assert _segment(header_b64) == {"typ": "JWT", "alg": "RS256", "kid": "app-123"}
    claims = _segment(claims_b64)
    assert claims["iss"] == "enablebanking.com"
    assert claims["aud"] == "api.enablebanking.com"
    assert claims["iat"] == int(now.timestamp())
    assert claims["exp"] - claims["iat"] == TOKEN_TTL_SECONDS
    # The signature must actually verify under the matching public key.
    key = serialization.load_pem_private_key(private_key_pem.encode(), password=None)
    padded = signature_b64 + "=" * (-len(signature_b64) % 4)
    key.public_key().verify(
        base64.urlsafe_b64decode(padded),
        f"{header_b64}.{claims_b64}".encode(),
        padding.PKCS1v15(),
        hashes.SHA256(),
    )


async def test_list_banks_unwraps_aspsps_and_converts_seconds_to_days(
    private_key_pem: str,
) -> None:
    seen: dict[str, Any] = {}

    def handler(request: httpx.Request) -> httpx.Response:
        seen["url"] = str(request.url)
        seen["auth"] = request.headers.get("Authorization", "")
        return httpx.Response(
            200,
            json={
                "aspsps": [
                    {
                        "name": "Mock ASPSP",
                        "country": "PT",
                        "bic": "MOCKPTP1",
                        "logo": "https://logo.example/mock.png",
                        "psu_types": ["personal", "business"],
                        "beta": False,
                        # 180 days in SECONDS, exactly as the live API reports it.
                        "maximum_consent_validity": 15552000,
                    }
                ]
            },
        )

    banks = await _provider(private_key_pem, handler).list_banks("PT")
    assert seen["url"] == "https://api.enablebanking.com/aspsps?country=PT"
    assert seen["auth"].startswith("Bearer ey")
    assert len(banks) == 1
    bank = banks[0]
    assert bank.name == "Mock ASPSP" and bank.country == "PT" and bank.bic == "MOCKPTP1"
    assert bank.psu_types == ("personal", "business") and bank.beta is False
    # The one conversion this adapter exists for.
    assert bank.max_consent_days == 180


async def test_the_signing_token_is_reused_across_calls(private_key_pem: str) -> None:
    tokens: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        tokens.append(request.headers.get("Authorization", ""))
        return httpx.Response(200, json={"aspsps": []})

    provider = _provider(private_key_pem, handler)
    await provider.list_banks(None)
    await provider.list_banks(None)
    assert len(tokens) == 2 and tokens[0] == tokens[1]


async def test_start_authorization_sends_the_documented_body(private_key_pem: str) -> None:
    seen: dict[str, Any] = {}

    def handler(request: httpx.Request) -> httpx.Response:
        seen["body"] = json.loads(request.content)
        return httpx.Response(200, json={"url": "https://bank.example/authorize?x=1"})

    start = await _provider(private_key_pem, handler).start_authorization(
        AuthorizationRequest(
            aspsp_name="Mock ASPSP",
            aspsp_country="PT",
            psu_type="personal",
            valid_until=datetime(2026, 12, 12, tzinfo=UTC),
            state="state-token",
            redirect_url="http://localhost:8080/api/v1/banking/callback",
        )
    )
    assert start.url == "https://bank.example/authorize?x=1"
    assert seen["body"] == {
        "access": {"valid_until": "2026-12-12T00:00:00+00:00"},
        "aspsp": {"name": "Mock ASPSP", "country": "PT"},
        "state": "state-token",
        "redirect_url": "http://localhost:8080/api/v1/banking/callback",
        "psu_type": "personal",
    }


def _auth_request() -> AuthorizationRequest:
    return AuthorizationRequest(
        aspsp_name="Mock ASPSP",
        aspsp_country="PT",
        psu_type="personal",
        valid_until=datetime(2026, 12, 12, tzinfo=UTC),
        state="state-token",
        redirect_url="https://finpanel.example/api/v1/banking/callback",
    )


async def test_a_refused_redirect_url_is_told_apart_from_an_outage(private_key_pem: str) -> None:
    """Enable Banking answers an unregistered callback with a 400 and a fixed error code.

    That is the operator's configuration to fix, not the bank being down. Only the code is
    read: the description travels nowhere.
    """

    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            400,
            json={
                "error": "REDIRECT_URI_NOT_ALLOWED",
                "error_description": "secret-detail https://old.example/cb",
            },
        )

    with pytest.raises(ProviderRedirectNotAllowed) as exc:
        await _provider(private_key_pem, handler).start_authorization(_auth_request())
    assert "secret-detail" not in str(exc.value) and "old.example" not in str(exc.value)


@pytest.mark.parametrize("status", [400, 422])
async def test_another_coded_4xx_is_a_configuration_refusal_naming_only_its_code(
    private_key_pem: str, status: int
) -> None:
    """Not an outage: Enable Banking understood and refused the request, and says why."""

    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            status,
            json={"error": "WRONG_REQUEST_PARAMETERS", "error_description": "PT500000 secret"},
        )

    with pytest.raises(ProviderMisconfigured) as exc:
        await _provider(private_key_pem, handler).start_authorization(_auth_request())
    assert exc.value.code == "WRONG_REQUEST_PARAMETERS"
    assert "WRONG_REQUEST_PARAMETERS" in str(exc.value)
    assert "secret" not in str(exc.value) and "PT500000" not in str(exc.value)


# A real state is `secrets.token_urlsafe(32)`: 43 characters of [A-Za-z0-9_-].
_STATE = "Xq3v9-Lb_T2mZk7RfYw0aPnE4sHdJc8uGo1iVxQe6tM"
_REFUSAL_LOGGER = "finpanel.banking"


def _auth_request_with_real_state(state: str = _STATE) -> AuthorizationRequest:
    return replace(_auth_request(), state=state)


def _logged(caplog: pytest.LogCaptureFixture) -> str:
    """Every record through the api's JsonFormatter (message and every extra field), without
    its handler's RedactionFilter, so the adapter's own scrubbing is proved on its own."""
    return "\n".join(JsonFormatter().format(r) for r in caplog.records)


def _refusals(caplog: pytest.LogCaptureFixture) -> list[logging.LogRecord]:
    return [r for r in caplog.records if r.name == _REFUSAL_LOGGER]


async def _refuse_authorization(
    private_key_pem: str,
    caplog: pytest.LogCaptureFixture,
    body: Any,
    status: int = 422,
    state: str = _STATE,
) -> None:
    caplog.set_level(logging.DEBUG)

    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(status, json=body)

    with pytest.raises(ProviderMisconfigured):
        await _provider(private_key_pem, handler).start_authorization(
            _auth_request_with_real_state(state)
        )


def _assert_no_piece_of(state: str, logged: str) -> None:
    """No piece of it at all: every six characters in a row of the token are absent."""
    for start in range(len(state) - 5):
        assert state[start : start + 6] not in logged


async def test_a_refused_authorization_logs_which_fields_enable_banking_named(
    private_key_pem: str, caplog: pytest.LogCaptureFixture
) -> None:
    """The exception (and so the screen) carries the code alone; the log says which field, so
    the operator can tell a consent date over the bank's maximum from a bad redirect URL."""
    await _refuse_authorization(
        private_key_pem,
        caplog,
        {
            "code": 422,
            "message": "Wrong request parameters provided",
            "error": "WRONG_REQUEST_PARAMETERS",
            "detail": [
                {
                    "loc": ["body", "access", "valid_until"],
                    "msg": "Validity exceeds the maximum allowed by the ASPSP",
                    "type": "value_error",
                }
            ],
        },
    )
    (record,) = _refusals(caplog)
    assert record.levelno == logging.WARNING
    assert record.__dict__["error_code"] == "WRONG_REQUEST_PARAMETERS"
    assert record.__dict__["status"] == 422
    assert record.__dict__["reason"] == "Wrong request parameters provided"
    assert record.__dict__["problems"] == (
        "body.access.valid_until: Validity exceeds the maximum allowed by the ASPSP (value_error)"
    )


@pytest.mark.parametrize(
    "detail",
    [
        # Echoed whole: in a message, as the input, in the context, as a location.
        [{"loc": ["body", "state"], "msg": f"Invalid state {_STATE}", "type": "value_error"}],
        [{"loc": ["body", "state"], "msg": "Invalid", "input": _STATE, "ctx": {"v": _STATE}}],
        [{"loc": ["body", _STATE], "msg": "Extra field not permitted"}],
        [{"loc": ["body", "state"], "msg": f"Invalid state '{_STATE}'"}],
        [{"loc": ["body", "state"], "msg": f'Invalid "state":"{_STATE}"'}],
        # Echoed in part: cut short, a slice from its middle, or its last six characters.
        [{"loc": ["body", "state"], "msg": f"Invalid state {_STATE[:12]}..."}],
        [{"loc": ["body", "state"], "msg": f"Invalid state ...{_STATE[15:23]}..."}],
        [{"loc": ["body", "state"], "msg": f"Invalid state ...{_STATE[-6:]}"}],
        # Not the documented shape at all.
        f"Invalid request: state={_STATE}",
        {"state": _STATE, "message": f"Invalid state {_STATE}"},
        {"loc": ["body", "state"], "msg": f"Invalid state {_STATE}"},
    ],
)
async def test_a_refused_authorization_never_logs_the_state_token(
    private_key_pem: str, caplog: pytest.LogCaptureFixture, detail: Any
) -> None:
    """The state is a single-use credential: whoever holds it can finish the connection."""
    await _refuse_authorization(
        private_key_pem,
        caplog,
        {"error": "WRONG_REQUEST_PARAMETERS", "message": f"Bad {_STATE}", "detail": detail},
    )
    assert _refusals(caplog), "the refusal was logged"
    _assert_no_piece_of(_STATE, _logged(caplog))


# `_STATE` holds a "-", which no field name does, so as a location or a type it is dropped
# before the scrubber sees it. Without one (about half of real tokens), it is read as a field
# name and only the scrubber keeps it out. A few fresh tokens too, so no one token's alphabet
# decides what is tested.
_DASH_FREE_STATE = _STATE.replace("-", "a")
_FRESH_STATES = [secrets.token_urlsafe(32) for _ in range(5)]


@pytest.mark.parametrize(
    "state",
    [_DASH_FREE_STATE, *_FRESH_STATES],
    ids=["dash-free", *(f"fresh-{i}" for i in range(len(_FRESH_STATES)))],
)
async def test_a_state_echoed_as_a_location_or_a_type_is_never_logged(
    private_key_pem: str, caplog: pytest.LogCaptureFixture, state: str
) -> None:
    await _refuse_authorization(
        private_key_pem,
        caplog,
        {
            "error": "WRONG_REQUEST_PARAMETERS",
            "detail": [
                {"loc": ["body", state], "msg": "Extra field not permitted", "type": state},
                {"loc": ["body", state[6:30]], "msg": "Invalid", "type": state[6:30]},
            ],
        },
        state=state,
    )
    (record,) = _refusals(caplog)
    _assert_no_piece_of(state, _logged(caplog))
    if state == _DASH_FREE_STATE:
        # This token did reach the scrubber as a field name and a type, and went there.
        assert record.__dict__["problems"].startswith(
            "body.[REDACTED]: Extra field not permitted ([REDACTED])"
        )


async def test_a_refused_authorization_never_logs_an_iban_or_a_card_number(
    private_key_pem: str, caplog: pytest.LogCaptureFixture
) -> None:
    await _refuse_authorization(
        private_key_pem,
        caplog,
        {
            "error": "WRONG_REQUEST_PARAMETERS",
            "message": "Account PT50000201231234567890154 refused",
            "detail": [{"loc": ["body"], "msg": "Card 4111111111111111 refused"}],
        },
    )
    assert _refusals(caplog), "the refusal was logged"
    logged = _logged(caplog)
    assert "PT50000201231234567890154" not in logged
    assert "4111111111111111" not in logged


async def test_a_refusal_log_is_bounded(
    private_key_pem: str, caplog: pytest.LogCaptureFixture
) -> None:
    await _refuse_authorization(
        private_key_pem,
        caplog,
        {
            "error": "WRONG_REQUEST_PARAMETERS",
            "message": "m" * 10_000,
            "detail": [{"loc": ["body", f"f{i}"], "msg": "x" * 10_000} for i in range(500)],
        },
    )
    (record,) = _refusals(caplog)
    assert len(record.__dict__["reason"]) <= 200
    assert len(record.__dict__["problems"]) <= 1_200
    assert "body.f0" in record.__dict__["problems"]
    assert "body.f5" not in record.__dict__["problems"]


async def test_only_a_refused_authorization_is_explained_in_the_log(
    private_key_pem: str, caplog: pytest.LogCaptureFixture
) -> None:
    """Other calls name a session or an account and answer with bank data: nothing of their
    answer is logged."""
    caplog.set_level(logging.DEBUG)

    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            422, json={"error": "WRONG_REQUEST_PARAMETERS", "detail": "date_from SESSION-X"}
        )

    with pytest.raises(ProviderMisconfigured):
        await _provider(private_key_pem, handler).create_session("code-1")
    assert not _refusals(caplog)
    assert "SESSION-X" not in _logged(caplog)


@pytest.mark.parametrize(
    ("status", "error", "raised"),
    [
        (400, "REDIRECT_URI_NOT_ALLOWED", ProviderRedirectNotAllowed),
        (401, "UNAUTHORIZED_ACCESS", ProviderAuthError),
        (403, "UNAUTHORIZED_ACCESS", ProviderAuthError),
        (404, "NOT_FOUND", ProviderUnavailable),
        (429, "TOO_MANY_REQUESTS", ProviderRateLimited),
        (503, "ASPSP_ERROR", ProviderUnavailable),
    ],
)
async def test_any_other_answer_to_an_authorization_logs_no_explanation(
    private_key_pem: str,
    caplog: pytest.LogCaptureFixture,
    status: int,
    error: str,
    raised: type[Exception],
) -> None:
    """A refused redirect URL or credentials already say what to fix, and a rate limit or an
    outage is no refusal: only an unexplained refusal is logged."""
    caplog.set_level(logging.DEBUG)

    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(status, json={"error": error, "detail": f"x {_STATE}"})

    with pytest.raises(raised):
        await _provider(private_key_pem, handler).start_authorization(
            _auth_request_with_real_state()
        )
    assert not _refusals(caplog)
    _assert_no_piece_of(_STATE, _logged(caplog))


async def test_a_coded_5xx_is_still_an_outage(private_key_pem: str) -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(503, json={"error": "ASPSP_ERROR"})

    with pytest.raises(ProviderUnavailable) as exc:
        await _provider(private_key_pem, handler).start_authorization(_auth_request())
    assert str(exc.value) == "Enable Banking returned 503 (ASPSP_ERROR)"


@pytest.mark.parametrize(
    "body",
    [
        b"not json",
        b'["REDIRECT_URI_NOT_ALLOWED"]',
        b'{"error": "IBAN PT50 0000 0000"}',
        # Shaped like a code but an IBAN: Enable Banking's codes always carry an underscore.
        b'{"error": "PT50000201231234567890154"}',
        b'{"error": "GB33BUKB20201555555555"}',
    ],
)
async def test_an_unreadable_or_odd_error_body_is_never_quoted(
    private_key_pem: str, body: bytes
) -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(400, content=body)

    with pytest.raises(ProviderUnavailable) as exc:
        await _provider(private_key_pem, handler).start_authorization(_auth_request())
    assert str(exc.value) == "Enable Banking returned 400"


async def test_create_session_maps_accounts(private_key_pem: str) -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            200,
            json={
                "session_id": "sess-9",
                "access": {"valid_until": "2026-12-12T00:00:00+00:00"},
                "accounts": [
                    {
                        "uid": "uid-1",
                        "identification_hash": "hash-1",
                        "account_id": {"iban": "PT50000000000000000000001"},
                        "name": "Conta a ordem",
                        "product": "Current",
                        "currency": "EUR",
                    }
                ],
            },
        )

    session = await _provider(private_key_pem, handler).create_session("code-1")
    assert session.session_id == "sess-9"
    assert session.valid_until == datetime(2026, 12, 12, tzinfo=UTC)
    (account,) = session.accounts
    assert account.uid == "uid-1" and account.identification_hash == "hash-1"
    assert account.iban == "PT50000000000000000000001" and account.currency == "EUR"


async def test_transactions_are_signed_dated_and_attributed(private_key_pem: str) -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            200,
            json={
                "transactions": [
                    {
                        "transaction_amount": {"amount": "12.34", "currency": "EUR"},
                        "credit_debit_indicator": "DBIT",
                        "status": "BOOK",
                        "booking_date": "2026-09-01",
                        "value_date": "2026-09-02",
                        "entry_reference": "ref-1",
                        "transaction_id": "tx-1",
                        "remittance_information": ["CARD PURCHASE", "SUPERMERCADO"],
                        "creditor": {"name": "Supermercado"},
                        "debtor": {"name": "Ignored for a debit"},
                        "creditor_account": {"iban": "PT50 0002 0123 1234 5678 9015 4"},
                        "debtor_account": {"iban": "PT50000000000000000000001"},
                    },
                    {
                        "transaction_amount": {"amount": "500.00", "currency": "EUR"},
                        "credit_debit_indicator": "CRDT",
                        "status": "PDNG",
                        "value_date": "2026-09-03",
                        "debtor": {"name": "Employer"},
                        "debtor_account": {"iban": "DE89370400440532013000"},
                    },
                ],
                "continuation_key": "next-page",
            },
        )

    page = await _provider(private_key_pem, handler).fetch_transactions(
        "uid-1", date(2026, 8, 1), date(2026, 9, 14), None
    )
    assert page.continuation_key == "next-page"
    out, incoming = page.transactions
    # DBIT is money out and is stored negative, so sums need no special casing.
    assert out.amount == Decimal("-12.34") and out.booked is True
    assert out.counterparty_name == "Supermercado"
    assert out.remittance_information == "CARD PURCHASE\nSUPERMERCADO"
    assert out.effective_date == date(2026, 9, 1)
    # CRDT is money in and names the debtor; anything but BOOK is pending.
    assert incoming.amount == Decimal("500.00") and incoming.booked is False
    assert incoming.counterparty_name == "Employer"
    assert incoming.effective_date == date(2026, 9, 3)
    # Money out names the creditor's account, money in the debtor's; spaces go.
    assert out.counterparty_iban == "PT50000201231234567890154"
    assert incoming.counterparty_iban == "DE89370400440532013000"


async def test_a_counterparty_iban_that_cannot_be_one_is_dropped(private_key_pem: str) -> None:
    def entry(iban: str) -> dict[str, object]:
        return {
            "transaction_amount": {"amount": "1.00", "currency": "EUR"},
            "credit_debit_indicator": "DBIT",
            "status": "BOOK",
            "booking_date": "2026-09-01",
            "creditor_account": {"iban": iban},
        }

    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            200,
            json={
                "transactions": [
                    entry("PT50-0002-0123"),  # not alphanumeric
                    entry("PT50 " + "1" * 31),  # 35 characters once squeezed
                    entry("pt50 0002 0123 1234 5678 9015 4"),
                ]
            },
        )

    dashed, too_long, ok = (
        await _provider(private_key_pem, handler).fetch_transactions(
            "uid-1", date(2026, 8, 1), date(2026, 9, 14), None
        )
    ).transactions
    assert dashed.counterparty_iban is None and too_long.counterparty_iban is None
    assert ok.counterparty_iban == "PT50000201231234567890154"


async def test_missing_optional_fields_become_none_but_a_bad_amount_raises(
    private_key_pem: str,
) -> None:
    def sparse(request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            200,
            json={
                "transactions": [
                    {
                        "transaction_amount": {"amount": "1.00", "currency": "EUR"},
                        "credit_debit_indicator": "CRDT",
                        "status": "BOOK",
                        "booking_date": "2026-09-01",
                    }
                ]
            },
        )

    (tx,) = (
        await _provider(private_key_pem, sparse).fetch_transactions(
            "uid-1", date(2026, 8, 1), date(2026, 9, 14), None
        )
    ).transactions
    assert tx.counterparty_name is None and tx.remittance_information is None
    assert tx.entry_reference is None and tx.provider_transaction_id is None
    assert tx.counterparty_iban is None

    def broken(request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            200,
            json={"transactions": [{"transaction_amount": {"amount": "not a number"}}]},
        )

    # An unreadable amount must never silently become zero: that would post a wrong number
    # into the household's balance and nothing would ever flag it.
    with pytest.raises(ProviderUnavailable):
        await _provider(private_key_pem, broken).fetch_transactions(
            "uid-1", date(2026, 8, 1), date(2026, 9, 14), None
        )


@pytest.mark.parametrize(
    ("status", "consent_path", "expected"),
    [
        (429, False, ProviderRateLimited),
        (401, False, ProviderAuthError),
        (403, False, ProviderAuthError),
        (401, True, ProviderConsentError),
        (404, True, ProviderConsentError),
        (500, False, ProviderUnavailable),
        (503, True, ProviderUnavailable),
    ],
)
async def test_status_codes_map_onto_provider_errors(
    private_key_pem: str, status: int, consent_path: bool, expected: type[Exception]
) -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(status, headers={"Retry-After": "30"}, json={"error": "nope"})

    provider = _provider(private_key_pem, handler)
    with pytest.raises(expected) as exc:
        if consent_path:
            await provider.fetch_balances("uid-1")
        else:
            await provider.list_banks(None)
    # The provider's own response body can carry account identifiers; it must never be
    # quoted into an error that ends up in a log line or on screen.
    assert "nope" not in str(exc.value)
    if expected is ProviderRateLimited:
        assert exc.value.retry_after == 30  # type: ignore[attr-defined]


async def test_a_network_failure_becomes_provider_unavailable(private_key_pem: str) -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("no route to host")

    with pytest.raises(ProviderUnavailable):
        await _provider(private_key_pem, handler).list_banks(None)


async def test_psu_headers_are_forwarded_when_a_user_is_present(private_key_pem: str) -> None:
    seen: dict[str, Any] = {}

    def handler(request: httpx.Request) -> httpx.Response:
        seen["ip"] = request.headers.get("psu-ip-address")
        seen["ua"] = request.headers.get("psu-user-agent")
        return httpx.Response(200, json={"aspsps": []})

    await _provider(
        private_key_pem,
        handler,
        psu_headers={"psu-ip-address": "203.0.113.7", "psu-user-agent": "Mozilla/5.0"},
    ).list_banks(None)
    assert seen == {"ip": "203.0.113.7", "ua": "Mozilla/5.0"}


async def test_aclose_closes_a_client_the_provider_created_itself(private_key_pem: str) -> None:
    provider = EnableBankingProvider("app-123", private_key_pem)
    await provider.aclose()
    assert provider._client.is_closed  # type: ignore[attr-defined]


async def test_aclose_leaves_an_injected_client_open(private_key_pem: str) -> None:
    # The regression this guards against: closing a client the caller handed us out from
    # under them would break every other test in this file, since they all inject one.
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, json={"aspsps": []})

    client = httpx.AsyncClient(transport=httpx.MockTransport(handler))
    provider = EnableBankingProvider("app-123", private_key_pem, client=client)
    await provider.aclose()
    assert not client.is_closed
    # And the client is still genuinely usable afterwards.
    await provider.list_banks(None)


async def test_aclose_is_safe_to_call_more_than_once(private_key_pem: str) -> None:
    provider = EnableBankingProvider("app-123", private_key_pem)
    await provider.aclose()
    await provider.aclose()
    assert provider._client.is_closed  # type: ignore[attr-defined]


async def test_context_manager_yields_the_provider_and_closes_on_exit(
    private_key_pem: str,
) -> None:
    async with EnableBankingProvider("app-123", private_key_pem) as provider:
        assert isinstance(provider, EnableBankingProvider)
        client = provider._client  # type: ignore[attr-defined]
    assert client.is_closed


@pytest.mark.parametrize(
    ("header", "expected"),
    [("30", 30), ("99999999999", 3600), ("\u00b2", 60), ("soon", 60), ("", 60)],
)
async def test_retry_after_is_always_a_bounded_integer(
    private_key_pem: str, header: str, expected: int
) -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(429, headers=[(b"Retry-After", header.encode())])

    with pytest.raises(ProviderRateLimited) as exc:
        await _provider(private_key_pem, handler).list_banks(None)
    assert exc.value.retry_after == expected


async def test_a_transaction_code_sent_as_an_object_is_stored_as_its_code(
    private_key_pem: str,
) -> None:
    """Some banks send `bank_transaction_code` as {description, code, sub_code} rather than a
    string. Stored as the object's text it overflowed its 40-character column and failed the
    whole sync; the code (with its sub-code) is what the column is for."""

    def entry(code: object, mcc: object = None) -> dict[str, object]:
        return {
            "transaction_amount": {"amount": "1.00", "currency": "EUR"},
            "credit_debit_indicator": "DBIT",
            "status": "BOOK",
            "booking_date": "2026-09-01",
            "bank_transaction_code": code,
            "merchant_category_code": mcc,
        }

    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            200,
            json={
                "transactions": [
                    entry({"description": None, "code": "TRANSFER", "sub_code": None}),
                    entry({"description": "Card payment", "code": "PMNT", "sub_code": "CCRD"}),
                    entry({"description": "Only a description", "code": None, "sub_code": None}),
                    entry({"description": None, "code": None, "sub_code": None}),
                    entry("PMNT-ICDT-STDO"),
                    entry("X" * 60, mcc="5411"),
                    entry(None, mcc="not-an-mcc-at-all"),
                ]
            },
        )

    page = await _provider(private_key_pem, handler).fetch_transactions(
        "uid-1", date(2026, 8, 1), date(2026, 9, 14), None
    )
    codes = [t.bank_transaction_code for t in page.transactions]
    assert codes == [
        "TRANSFER",
        "PMNT/CCRD",
        "Only a description",
        None,
        "PMNT-ICDT-STDO",
        "X" * 40,
        None,
    ]
    # Both bounded columns always fit: a code is cut to 40, an MCC that can't be one is dropped.
    assert all(c is None or len(c) <= 40 for c in codes)
    mccs = [t.merchant_category_code for t in page.transactions]
    assert mccs[5] == "5411" and mccs[6] is None


async def test_request_lines_to_enable_banking_never_reach_the_log(
    private_key_pem: str, caplog: pytest.LogCaptureFixture
) -> None:
    """httpx logs each request line at INFO: a disconnect's names the bank session id (a
    credential, stored encrypted), a sync's the account uid and the dates it reads (S3-2)."""
    import logging

    caplog.set_level(logging.DEBUG)

    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, json={})

    provider = _provider(private_key_pem, handler)
    await provider.delete_session("SESSION-ID-SECRET-1234")
    # The capture works: a host that isn't Enable Banking's still logs.
    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as other:
        await other.get("https://www.ecb.europa.eu/stats/eurofxref/eurofxref-daily.xml")
    assert "www.ecb.europa.eu" in caplog.text
    assert "SESSION-ID-SECRET-1234" not in caplog.text
    assert "enablebanking" not in caplog.text


async def test_an_answer_too_large_once_decoded_is_unavailable(private_key_pem: str) -> None:
    import gzip

    def bomb(_request: httpx.Request) -> httpx.Response:
        payload = b'{"aspsps": [], "pad": "' + b"0" * 60_000_000 + b'"}'
        return httpx.Response(
            200, content=gzip.compress(payload), headers={"Content-Encoding": "gzip"}
        )

    with pytest.raises(ProviderUnavailable):
        await _provider(private_key_pem, bomb).list_banks("PT")


@pytest.mark.parametrize(
    "url",
    ["javascript:alert(1)", "http://bank.example/authorize", "data:text/html,x", "//bank.example"],
)
async def test_an_authorisation_url_that_isnt_https_is_refused(
    private_key_pem: str, url: str
) -> None:
    """The browser is sent wherever this URL says (O-5): only an https page is one."""

    def handler(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, json={"url": url})

    with pytest.raises(ProviderUnavailable):
        await _provider(private_key_pem, handler).start_authorization(
            AuthorizationRequest(
                aspsp_name="Mock ASPSP",
                aspsp_country="PT",
                psu_type="personal",
                valid_until=datetime(2026, 12, 12, tzinfo=UTC),
                state="state-token",
                redirect_url="http://localhost:8080/api/v1/banking/callback",
            )
        )


async def test_a_banks_logo_url_is_never_passed_on(private_key_pem: str) -> None:
    """A third party's image URL would make the browser ask Enable Banking's CDN (and the
    CSP blocks it anyway): banks are shown by their initial."""

    def handler(_request: httpx.Request) -> httpx.Response:
        bank = {"name": "Mock ASPSP", "country": "PT", "logo": "https://logo.example/m.png"}
        return httpx.Response(200, json={"aspsps": [bank]})

    (bank,) = await _provider(private_key_pem, handler).list_banks("PT")
    assert not hasattr(bank, "logo")


@pytest.mark.parametrize("validity", [b"1e400", b"-1e400", b"1e30", b"-5"])
async def test_a_consent_validity_out_of_range_is_no_days(
    private_key_pem: str, validity: bytes
) -> None:
    """JSON's 1e400 is a float infinity: int() of it raised OverflowError, a 500 on the bank
    list (O-1)."""

    def handler(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            200,
            content=b'{"aspsps": [{"name": "Mock ASPSP", "country": "PT", '
            b'"maximum_consent_validity": ' + validity + b"}]}",
        )

    (bank,) = await _provider(private_key_pem, handler).list_banks("PT")
    assert bank.max_consent_days == 0


@pytest.mark.parametrize("amount", ["NaN", "Infinity", "-sNaN", "1e20", "-1e14", "1e-99999999"])
async def test_an_amount_no_account_can_hold_is_unavailable(
    private_key_pem: str, amount: str
) -> None:
    """PostgreSQL stores NaN in a Numeric (and every total it reaches turns NaN), refuses
    1e20 and asyncpg can't send 1e-99999999: none is an amount (O-1)."""

    def handler(_request: httpx.Request) -> httpx.Response:
        balance = {"balance_amount": {"amount": amount, "currency": "EUR"}, "balance_type": "CLBD"}
        return httpx.Response(200, json={"balances": [balance]})

    with pytest.raises(ProviderUnavailable):
        await _provider(private_key_pem, handler).fetch_balances("uid-1")
