from datetime import date
from decimal import Decimal

import pytest

from finpanel.core.errors import BadGateway
from finpanel.modules.banking.provider import (
    ProviderAuthError,
    ProviderConsentError,
    ProviderError,
    ProviderRateLimited,
    ProviderTransaction,
    ProviderUnavailable,
)


def _tx(**over: object) -> ProviderTransaction:
    base: dict[str, object] = dict(
        amount=Decimal("-12.3400"),
        currency="EUR",
        booked=True,
        booking_date=None,
        value_date=None,
        transaction_date=None,
        entry_reference=None,
        provider_transaction_id=None,
        counterparty_name=None,
        remittance_information=None,
        merchant_category_code=None,
        bank_transaction_code=None,
        raw={},
    )
    base.update(over)
    return ProviderTransaction(**base)  # type: ignore[arg-type]


def test_effective_date_prefers_booking_then_value_then_transaction() -> None:
    assert _tx(
        booking_date=date(2026, 1, 3),
        value_date=date(2026, 1, 2),
        transaction_date=date(2026, 1, 1),
    ).effective_date == date(2026, 1, 3)
    assert _tx(value_date=date(2026, 1, 2), transaction_date=date(2026, 1, 1)).effective_date == (
        date(2026, 1, 2)
    )
    assert _tx(transaction_date=date(2026, 1, 1)).effective_date == date(2026, 1, 1)


def test_effective_date_is_none_when_the_bank_sends_no_date_at_all() -> None:
    # Pending entries routinely have no booking date; a few banks send none of the three.
    # The sync layer substitutes the run date, so the property reports the absence honestly
    # rather than inventing one here.
    assert _tx().effective_date is None


def test_every_provider_error_shares_one_base() -> None:
    assert issubclass(ProviderAuthError, ProviderError)
    assert issubclass(ProviderConsentError, ProviderError)
    assert issubclass(ProviderRateLimited, ProviderError)
    assert issubclass(ProviderUnavailable, ProviderError)
    assert ProviderRateLimited(30).retry_after == 30


def test_bad_gateway_is_a_502_problem() -> None:
    with pytest.raises(BadGateway) as exc:
        raise BadGateway("The bank did not respond")
    assert exc.value.status == 502 and exc.value.type == "bad-gateway"
