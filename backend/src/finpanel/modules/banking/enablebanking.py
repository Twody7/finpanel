"""The Enable Banking adapter: the only module that knows the provider's wire format.

Base URL, field names, units and the JWT shape all stop here; the service layer sees only the
dataclasses from `provider.py`.

finpanel only ever SIGNS tokens and never verifies one, so RS256 is built here over
`cryptography` (already a dependency) rather than by adding a JWT library: signing has none
of the parsing and algorithm-confusion pitfalls that make a library worth having for
verification.

Nothing in this module ever puts a response body into an exception message. Those bodies
carry IBANs and counterparty names, and these messages reach logs and the UI. The one body
read for the log is a refused authorisation's: its field names and messages, with the state
taken out whole or in part (`_log_refusal`).
"""

from __future__ import annotations

import base64
import json
import logging
import re
from collections.abc import Mapping
from datetime import UTC, date, datetime, timedelta
from decimal import Decimal, InvalidOperation
from typing import Any
from urllib.parse import urlsplit

import httpx
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.asymmetric import padding

from finpanel.core.http import request
from finpanel.core.logging import REDACTED, redact_text
from finpanel.modules.banking.provider import (
    AuthorizationRequest,
    AuthorizationStart,
    ProviderAccount,
    ProviderAuthError,
    ProviderBalance,
    ProviderBank,
    ProviderConsentError,
    ProviderMisconfigured,
    ProviderRateLimited,
    ProviderRedirectNotAllowed,
    ProviderSession,
    ProviderTransaction,
    ProviderTransactionPage,
    ProviderUnavailable,
)
from finpanel.modules.settings.keypair import load_rsa_private_key

HOST = "api.enablebanking.com"
BASE_URL = f"https://{HOST}"


def _https_page(url: str) -> bool:
    try:
        parts = urlsplit(url)
    except ValueError:
        return False
    return parts.scheme == "https" and bool(parts.hostname)


class _QuietEnableBankingRequests(logging.Filter):
    """httpx logs every request line at INFO: a disconnect's carries the bank session id (a
    credential, stored encrypted), a sync's the account uid and the dates read. Drop them."""

    def filter(self, record: logging.LogRecord) -> bool:
        return HOST not in record.getMessage()


# addFilter ignores a filter it already holds, so re-importing this module adds nothing.
_QUIET = _QuietEnableBankingRequests()
logging.getLogger("httpx").addFilter(_QUIET)
# The provider's ceiling is 86400; a short token limits the damage if one ever leaks.
TOKEN_TTL_SECONDS = 3600
_REFRESH_MARGIN_SECONDS = 60
_SECONDS_PER_DAY = 86400
_REQUEST_TIMEOUT_SECONDS = 30.0
# One call in all, and its decoded answer: httpx's timeout is per read, and it would inflate a
# gzip bomb whole. A transactions page is a few hundred KB.
_DEADLINE_SECONDS = 60.0
_MAX_BODY_BYTES = 10_000_000
# Enable Banking's error codes are upper-case words joined by underscores
# ("REDIRECT_URI_NOT_ALLOWED"). Only something of that shape is ever repeated in a message;
# the underscore is required because an IBAN is otherwise upper-case alphanumerics too.
# Anything else in the body may carry an IBAN or a name and stays where it is.
_ERROR_CODE = re.compile(r"[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+")
# The application does not list the callback address this instance sent among its allowed
# redirect URLs (typically after FINPANEL_PUBLIC_URL changed).
_REDIRECT_NOT_ALLOWED = "REDIRECT_URI_NOT_ALLOWED"

log = logging.getLogger("finpanel.banking")

# A refused authorisation is explained in the log, never on screen: which fields Enable
# Banking named and what it said of each. From `detail`, only each entry's location (field
# names and indices), message and type are read, or the entry itself when it is a string; the
# body's top-level `message` is logged as the reason. An echoed `input` or `ctx` is never read.
_MAX_PROBLEMS = 5
_MAX_PROBLEM_CHARS = 200
_FIELD = re.compile(r"[A-Za-z_][A-Za-z0-9_]{0,63}")
# The values sent that must never be written down (the single-use state) are taken out of
# what is logged, whole or in part: any run of their alphabet holding six of their characters
# in a row goes. Six characters of a word match part of a random 43-character token about once
# in 2x10^9 (a longer word, a few times more often), and then only that word is over-redacted.
_SECRET_RUN = re.compile(r"[A-Za-z0-9_-]+")
_SECRET_WINDOW = 6


def _b64(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).rstrip(b"=").decode()


def build_token(private_key_pem: str, app_id: str, *, now: datetime) -> str:
    """A short-lived RS256 JWT identifying this installation's Enable Banking application."""
    key = load_rsa_private_key(private_key_pem)
    issued = int(now.timestamp())
    header = {"typ": "JWT", "alg": "RS256", "kid": app_id}
    claims = {
        "iss": "enablebanking.com",
        "aud": "api.enablebanking.com",
        "iat": issued,
        "exp": issued + TOKEN_TTL_SECONDS,
    }
    signing_input = ".".join(
        _b64(json.dumps(part, separators=(",", ":")).encode()) for part in (header, claims)
    )
    signature = key.sign(signing_input.encode(), padding.PKCS1v15(), hashes.SHA256())
    return f"{signing_input}.{_b64(signature)}"


def _text(value: Any) -> str | None:
    """Every optional provider field degrades to None rather than raising."""
    if value is None:
        return None
    text = str(value).strip()
    return text or None


def _as_date(value: Any) -> date | None:
    if not isinstance(value, str) or not value:
        return None
    try:
        return date.fromisoformat(value[:10])
    except ValueError:
        return None


def _as_datetime(value: Any) -> datetime | None:
    if not isinstance(value, str) or not value:
        return None
    try:
        parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        return None
    return parsed if parsed.tzinfo else parsed.replace(tzinfo=UTC)


_MAX_AMOUNT = Decimal("1e14")
_MIN_AMOUNT_EXPONENT = -18
# A consent lasts at most a few years: a longer one, a negative one or no number is no answer.
_MAX_CONSENT_SECONDS = 10 * 365 * _SECONDS_PER_DAY


def _consent_days(seconds: Any) -> int:
    """`maximum_consent_validity` (SECONDS) in whole days; 0 when it isn't a sane number
    (JSON's 1e400 is a float infinity, and int() of it raises)."""
    if isinstance(seconds, bool) or not isinstance(seconds, int | float):
        return 0
    if not 0 <= seconds <= _MAX_CONSENT_SECONDS:  # NaN fails this too
        return 0
    return int(seconds) // _SECONDS_PER_DAY


def _amount(node: Any) -> tuple[Decimal, str]:
    """Amount and currency, or `ProviderUnavailable`.

    This is the one field that must not degrade to a default. A transaction or balance whose
    amount we cannot read would otherwise be stored as zero and quietly corrupt the
    household's totals with nothing to flag it.
    """
    if not isinstance(node, dict):
        raise ProviderUnavailable("The bank sent an entry with no amount")
    try:
        value = Decimal(str(node["amount"]))
    except (KeyError, TypeError, InvalidOperation) as exc:
        raise ProviderUnavailable("The bank sent an unreadable amount") from exc
    # Stored as Numeric(18, 4): NaN would be kept (and turn every total it reaches into NaN),
    # 1e14 or more overflows, and an exponent like 1e-99999999 can't even be sent.
    if (
        not value.is_finite()
        or abs(value) >= _MAX_AMOUNT
        or int(value.as_tuple().exponent) < _MIN_AMOUNT_EXPONENT
    ):
        raise ProviderUnavailable("The bank sent an amount no account holds")
    return value, str(node.get("currency") or "")


def _iban(value: str | None) -> str | None:
    """The IBAN without spaces, upper case; None for anything that can't be one (it is
    stored in a 34-character column and matched on as a whole)."""
    if not value:
        return None
    squeezed = "".join(value.split()).upper()
    if len(squeezed) > 34 or not (squeezed.isascii() and squeezed.isalnum()):
        return None
    return squeezed


def _remittance(node: Any) -> str | None:
    if isinstance(node, list):
        return "\n".join(str(part) for part in node if part) or None
    return _text(node)


# The two bounded columns a bank fills in (models.BankTransaction): a value that doesn't fit
# must never fail the sync of every other entry.
_TRANSACTION_CODE_MAX = 40
_MCC_MAX = 10


def _transaction_code(node: Any) -> str | None:
    """The bank's transaction code. Some banks send a string, others an object
    {description, code, sub_code}: its code (with the sub-code, `PMNT/CCRD`), else its
    description. Cut to the column's 40 characters; the whole entry stays in `raw`."""
    if isinstance(node, dict):
        code, sub = _text(node.get("code")), _text(node.get("sub_code"))
        text = "/".join(p for p in (code, sub) if p) or _text(node.get("description"))
    else:
        text = _text(node)
    return text[:_TRANSACTION_CODE_MAX] if text else None


def _merchant_category_code(node: Any) -> str | None:
    """A merchant category code is a short code (ISO 18245: four digits); anything longer than
    its column can't be one, so it is dropped rather than cut."""
    text = _text(node)
    return text if text and len(text) <= _MCC_MAX else None


def _entries(body: Mapping[str, Any], key: str) -> list[dict[str, Any]]:
    raw = body.get(key)
    return [entry for entry in raw if isinstance(entry, dict)] if isinstance(raw, list) else []


_MAX_RETRY_AFTER_SECONDS = 3600


def _scrub(text: str, secrets: tuple[str, ...]) -> str:
    """`text` with every piece of `secrets` taken out, then the log's own redaction (IBANs,
    card numbers, key=value secrets), on one line and cut to length."""

    def hide(match: re.Match[str]) -> str:
        run = match.group(0)
        for secret in secrets:
            for start in range(max(len(run) - _SECRET_WINDOW + 1, 0)):
                if run[start : start + _SECRET_WINDOW] in secret:
                    return REDACTED
        return run

    one_line = " ".join(text.split())
    # Cut only after the secrets are out: a cut through one would leave a shorter piece.
    return redact_text(_SECRET_RUN.sub(hide, one_line))[:_MAX_PROBLEM_CHARS]


def _problem(item: Any, secrets: tuple[str, ...]) -> str | None:
    """One `detail` entry as "where: what (type)", or None when there is nothing to read."""
    if isinstance(item, str):
        return _scrub(item, secrets) or None
    if not isinstance(item, dict):
        return None
    loc = item.get("loc")
    where = ""
    if isinstance(loc, list):
        where = ".".join(
            part
            if isinstance(part, str) and _FIELD.fullmatch(part)
            else str(part)
            if isinstance(part, int) and not isinstance(part, bool)
            else "?"
            for part in loc[:8]
        )
    message = next((item[k] for k in ("msg", "message") if isinstance(item.get(k), str)), "")
    kind = item.get("type")
    text = f"{where}: {message}" if where else message
    if isinstance(kind, str) and _FIELD.fullmatch(kind):
        text = f"{text} ({kind})"
    return _scrub(text, secrets) or None


def _log_refusal(response: httpx.Response, error_code: str, secrets: tuple[str, ...]) -> None:
    """Say in the log why Enable Banking refused, scrubbed of `secrets` and bounded."""
    try:
        body = response.json()
    except ValueError:
        body = None
    body = body if isinstance(body, dict) else {}
    detail = body.get("detail")
    items = detail if isinstance(detail, list) else [detail]
    problems = [p for p in (_problem(i, secrets) for i in items[:_MAX_PROBLEMS]) if p]
    reason = body.get("message")
    log.warning(
        "Enable Banking refused to start an authorisation",
        extra={
            "error_code": _scrub(error_code, secrets),
            "status": response.status_code,
            "reason": _scrub(reason, secrets) if isinstance(reason, str) else "",
            "problems": "; ".join(problems),
        },
    )


def _error_code(response: httpx.Response) -> str | None:
    """The `error` code of an error response, if it is one; never any other part of the body."""
    try:
        body = response.json()
    except ValueError:
        return None
    code = body.get("error") if isinstance(body, dict) else None
    ok = isinstance(code, str) and len(code) <= 64 and _ERROR_CODE.fullmatch(code)
    return code if ok else None


class EnableBankingProvider:
    """A `BankProvider` backed by the live Enable Banking API.

    `psu_headers` are forwarded on every call. Some banks require the end user's address and
    user agent on requests made while that user is present; background syncs construct this
    without them, which is correct for account information requests made with nobody there.
    """

    def __init__(
        self,
        app_id: str,
        private_key_pem: str,
        *,
        client: httpx.AsyncClient | None = None,
        base_url: str = BASE_URL,
        psu_headers: Mapping[str, str] | None = None,
    ) -> None:
        self._app_id = app_id
        self._private_key_pem = private_key_pem
        self._base_url = base_url.rstrip("/")
        # A client we build ourselves is ours to close; a client the caller handed us (every
        # test injects an `httpx.MockTransport` one) belongs to that caller and must survive
        # `aclose()` untouched.
        self._owns_client = client is None
        self._client = client or httpx.AsyncClient(timeout=_REQUEST_TIMEOUT_SECONDS)
        self._psu_headers = dict(psu_headers or {})
        self._token: str | None = None
        self._token_expires_at = datetime.fromtimestamp(0, UTC)

    async def aclose(self) -> None:
        """Close the client this provider opened itself. Safe to call more than once."""
        if self._owns_client:
            await self._client.aclose()

    async def __aenter__(self) -> EnableBankingProvider:
        return self

    async def __aexit__(self, *exc_info: object) -> None:
        await self.aclose()

    def _headers(self) -> dict[str, str]:
        now = datetime.now(UTC)
        if self._token is None or now >= self._token_expires_at:
            self._token = build_token(self._private_key_pem, self._app_id, now=now)
            self._token_expires_at = now + timedelta(
                seconds=TOKEN_TTL_SECONDS - _REFRESH_MARGIN_SECONDS
            )
        return {"Authorization": f"Bearer {self._token}", **self._psu_headers}

    @staticmethod
    def _raise_for_status(response: httpx.Response, *, consent_scope: bool) -> None:
        """Map a status code (and Enable Banking's error code) onto the provider errors.

        A refused redirect URL is told apart by its error code whatever the status: it is the
        operator's configuration, not an outage. Any other 4xx carrying an error code is a
        refusal with a reason (`ProviderMisconfigured`). Everything else is reported as
        unavailable, naming the error code but nothing else from the body.

        `consent_scope` is True for calls made against a stored session: there, a rejection
        means that one bank's consent is gone and the user should reconnect. Elsewhere it
        means this installation's own credentials are wrong and the operator should look at
        the Integrations card.
        """
        code = response.status_code
        if code < 400:
            return
        error_code = _error_code(response)
        if error_code == _REDIRECT_NOT_ALLOWED:
            raise ProviderRedirectNotAllowed("Enable Banking does not allow this redirect URL")
        if code == 429:
            retry_after = response.headers.get("Retry-After", "")
            # ASCII digits only (`'²'.isdigit()` is True but `int('²')` raises) and capped, so a
            # hostile or broken header never crashes a call or reaches the screen unbounded.
            seconds = int(retry_after) if retry_after.isascii() and retry_after.isdigit() else 60
            raise ProviderRateLimited(min(seconds, _MAX_RETRY_AFTER_SECONDS))
        if code in (401, 403) or (code == 404 and consent_scope):
            if consent_scope:
                raise ProviderConsentError("The bank no longer accepts this consent")
            raise ProviderAuthError("Enable Banking rejected this application's credentials")
        if 400 <= code < 500 and code != 404 and error_code:
            # Understood and refused, with a reason: something to fix, not an outage.
            raise ProviderMisconfigured(error_code)
        suffix = f" ({error_code})" if error_code else ""
        raise ProviderUnavailable(f"Enable Banking returned {code}{suffix}")

    async def _request(
        self,
        method: str,
        path: str,
        *,
        consent_scope: bool,
        params: dict[str, Any] | None = None,
        json_body: dict[str, Any] | None = None,
        explain_refusal: tuple[str, ...] | None = None,
    ) -> dict[str, Any]:
        """One call. With `explain_refusal` (the values sent that must never be logged), a
        refusal with a reason (`ProviderMisconfigured`) is explained in the log first."""
        try:
            response = await request(
                self._client,
                method,
                f"{self._base_url}{path}",
                max_bytes=_MAX_BODY_BYTES,
                deadline=_DEADLINE_SECONDS,
                params=params,
                json=json_body,
                headers=self._headers(),
            )
        except httpx.HTTPError as exc:
            raise ProviderUnavailable("Could not reach Enable Banking") from exc
        try:
            self._raise_for_status(response, consent_scope=consent_scope)
        except ProviderMisconfigured as exc:
            if explain_refusal is not None:
                _log_refusal(response, exc.code, explain_refusal)
            raise
        if not response.content:
            return {}
        try:
            body = response.json()
        except ValueError as exc:
            raise ProviderUnavailable("Enable Banking sent an unreadable response") from exc
        return body if isinstance(body, dict) else {}

    async def list_banks(self, country: str | None) -> list[ProviderBank]:
        body = await self._request(
            "GET",
            "/aspsps",
            consent_scope=False,
            params={"country": country} if country else None,
        )
        return [self._bank(entry) for entry in _entries(body, "aspsps")]

    @staticmethod
    def _bank(entry: dict[str, Any]) -> ProviderBank:
        # `maximum_consent_validity` is SECONDS: banks report 15552000, meaning 180 days.
        # Converting here is the single most important thing this adapter does; treating the
        # number as days would ask for a 180-year consent and break every connection.
        days = _consent_days(entry.get("maximum_consent_validity"))
        psu_types = entry.get("psu_types")
        return ProviderBank(
            name=str(entry.get("name") or ""),
            country=str(entry.get("country") or ""),
            bic=_text(entry.get("bic")),
            psu_types=tuple(str(p) for p in psu_types) if isinstance(psu_types, list) else (),
            beta=bool(entry.get("beta")),
            max_consent_days=days,
        )

    async def start_authorization(self, req: AuthorizationRequest) -> AuthorizationStart:
        body = await self._request(
            "POST",
            "/auth",
            consent_scope=False,
            json_body={
                "access": {"valid_until": req.valid_until.isoformat()},
                "aspsp": {"name": req.aspsp_name, "country": req.aspsp_country},
                "state": req.state,
                "redirect_url": req.redirect_url,
                "psu_type": req.psu_type,
            },
            explain_refusal=(req.state,),
        )
        url = _text(body.get("url"))
        if url is None:
            raise ProviderUnavailable("Enable Banking did not return an authorisation URL")
        # The browser is sent wherever this says: an https page with a host, nothing else.
        if not _https_page(url):
            raise ProviderUnavailable(
                "Enable Banking returned an authorisation URL that isn't https"
            )
        return AuthorizationStart(url=url)

    async def create_session(self, code: str) -> ProviderSession:
        body = await self._request(
            "POST", "/sessions", consent_scope=True, json_body={"code": code}
        )
        session_id = _text(body.get("session_id"))
        if session_id is None:
            raise ProviderUnavailable("Enable Banking did not return a session")
        access = body.get("access")
        return ProviderSession(
            session_id=session_id,
            accounts=tuple(self._account(e) for e in _entries(body, "accounts")),
            valid_until=_as_datetime(
                access.get("valid_until") if isinstance(access, dict) else None
            ),
        )

    @staticmethod
    def _account(entry: dict[str, Any]) -> ProviderAccount:
        identifier = entry.get("account_id")
        return ProviderAccount(
            uid=str(entry.get("uid") or ""),
            identification_hash=str(entry.get("identification_hash") or ""),
            iban=_text(identifier.get("iban")) if isinstance(identifier, dict) else None,
            name=_text(entry.get("name")),
            product=_text(entry.get("product")),
            currency=str(entry.get("currency") or ""),
        )

    async def delete_session(self, session_id: str) -> None:
        await self._request("DELETE", f"/sessions/{session_id}", consent_scope=True)

    async def fetch_balances(self, account_uid: str) -> list[ProviderBalance]:
        body = await self._request("GET", f"/accounts/{account_uid}/balances", consent_scope=True)
        return [self._balance(entry) for entry in _entries(body, "balances")]

    @staticmethod
    def _balance(entry: dict[str, Any]) -> ProviderBalance:
        amount, currency = _amount(entry.get("balance_amount"))
        return ProviderBalance(
            amount=amount,
            currency=currency,
            balance_type=str(entry.get("balance_type") or ""),
            reference_date=_as_date(entry.get("reference_date")),
        )

    async def fetch_transactions(
        self,
        account_uid: str,
        date_from: date,
        date_to: date,
        continuation_key: str | None,
    ) -> ProviderTransactionPage:
        params: dict[str, Any] = {
            "date_from": date_from.isoformat(),
            "date_to": date_to.isoformat(),
        }
        if continuation_key:
            params["continuation_key"] = continuation_key
        body = await self._request(
            "GET",
            f"/accounts/{account_uid}/transactions",
            consent_scope=True,
            params=params,
        )
        return ProviderTransactionPage(
            transactions=tuple(self._transaction(e) for e in _entries(body, "transactions")),
            continuation_key=_text(body.get("continuation_key")),
        )

    @staticmethod
    def _transaction(entry: dict[str, Any]) -> ProviderTransaction:
        amount, currency = _amount(entry.get("transaction_amount"))
        is_credit = str(entry.get("credit_debit_indicator") or "") == "CRDT"
        # Money in names the debtor who sent it; money out names the creditor who got it.
        party = entry.get("debtor") if is_credit else entry.get("creditor")
        party_account = entry.get("debtor_account") if is_credit else entry.get("creditor_account")
        iban = _text(party_account.get("iban")) if isinstance(party_account, dict) else None
        return ProviderTransaction(
            # Stored signed, negative for money out, so every later sum is a plain sum.
            amount=abs(amount) if is_credit else -abs(amount),
            currency=currency,
            booked=str(entry.get("status") or "") == "BOOK",
            booking_date=_as_date(entry.get("booking_date")),
            value_date=_as_date(entry.get("value_date")),
            transaction_date=_as_date(entry.get("transaction_date")),
            entry_reference=_text(entry.get("entry_reference")),
            provider_transaction_id=_text(entry.get("transaction_id")),
            counterparty_name=_text(party.get("name")) if isinstance(party, dict) else None,
            remittance_information=_remittance(entry.get("remittance_information")),
            merchant_category_code=_merchant_category_code(entry.get("merchant_category_code")),
            bank_transaction_code=_transaction_code(entry.get("bank_transaction_code")),
            raw=entry,
            counterparty_iban=_iban(iban),
        )
