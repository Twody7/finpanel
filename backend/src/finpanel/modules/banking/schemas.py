from __future__ import annotations

import uuid
from datetime import date, datetime
from decimal import Decimal
from typing import Annotated, Literal

from pydantic import AfterValidator, BaseModel, Field, StringConstraints, model_validator

from finpanel.modules.jobs.schemas import JobRunOut


class BankOut(BaseModel):
    name: str
    country: str
    bic: str | None
    logo: str | None
    psu_types: list[str]
    beta: bool
    max_consent_days: int


class CallbackUrlOut(BaseModel):
    url: str


class AuthorizationIn(BaseModel):
    aspsp_name: str = Field(min_length=1, max_length=120)
    aspsp_country: str = Field(min_length=2, max_length=2)
    psu_type: Literal["personal", "business"] = "personal"


class AuthorizationStartOut(BaseModel):
    url: str


class ConnectionOut(BaseModel):
    id: uuid.UUID
    aspsp_name: str
    aspsp_country: str
    status: str
    valid_until: datetime | None
    authorized_at: datetime
    account_count: int
    last_error: str | None


class BalanceOut(BaseModel):
    amount: Decimal
    currency: str
    balance_type: str
    reference_date: date | None
    source: str
    captured_at: datetime


class AccountOut(BaseModel):
    id: uuid.UUID
    kind: str
    connection_id: uuid.UUID | None
    aspsp_name: str | None
    # The bank connection's status ("active", "expired", "revoked"); None for manual accounts.
    # "revoked" means disconnected: kept with its history, no longer synced.
    connection_status: str | None
    display_name: str
    provider_name: str | None
    product: str | None
    iban_tail: str | None
    currency: str
    manual_kind: str | None
    in_expenses: bool
    # The tracker the account belongs to (its entries count there, not in Expenses).
    tracker_id: uuid.UUID | None = None
    # The child the account is in the name of; None: the household's own.
    owner_child_id: uuid.UUID | None
    sync_interval_hours: int
    history_days: int
    last_synced_at: datetime | None
    last_sync_status: str | None
    last_sync_error: str | None
    archived_at: datetime | None
    transaction_count: int
    balance: BalanceOut | None


# Trimmed, then at least one character: every account must be confirmable by typing its name.
AccountName = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=120)]


WALLET_HOLDS_NO_MONEY = (
    "A crypto wallet holds coins, not money: leave out the currency and opening balance"
)
NEEDS_MONEY = "Choose a currency and enter the opening balance"


_FOUR_PLACES = Decimal("0.0001")


def _four_places(value: Decimal) -> Decimal:
    # pydantic's decimal_places lets an exponent past -10^8 through (1e-999999999), which
    # asyncpg then can't send.
    if value.quantize(_FOUR_PLACES) != value:
        raise ValueError("At most four decimal places")
    return value


# A balance typed by hand, as Numeric(18, 4) stores it: under 1e14 either way, four places.
ManualAmount = Annotated[
    Decimal,
    Field(max_digits=18, decimal_places=4, allow_inf_nan=False),
    AfterValidator(_four_places),
]


class ManualAccountIn(BaseModel):
    display_name: AccountName
    manual_kind: Literal["broker_cash", "exchange_cash", "crypto_wallet", "cash", "other"]
    # Both for every type but a crypto wallet, which holds coins, never money: it takes
    # neither, and is stored in the household's base currency.
    currency: str | None = Field(default=None, min_length=3, max_length=3)
    amount: ManualAmount | None = None

    @model_validator(mode="after")
    def _money_of_the_kind(self) -> ManualAccountIn:
        if self.manual_kind == "crypto_wallet":
            if self.currency is not None or self.amount is not None:
                raise ValueError(WALLET_HOLDS_NO_MONEY)
        elif self.currency is None or self.amount is None:
            raise ValueError(NEEDS_MONEY)
        return self


class AccountPatch(BaseModel):
    display_name: AccountName | None = None
    in_expenses: bool | None = None
    sync_interval_hours: int | None = Field(default=None, ge=1, le=168)
    history_days: int | None = Field(default=None, ge=1, le=730)
    # Belongs to: a child of the household (only while children's savings is on), or null to
    # give it back to the household. Left out, the owner stays as it is.
    owner_child_id: uuid.UUID | None = None


class BalanceIn(BaseModel):
    amount: ManualAmount


class DeletionItemOut(BaseModel):
    # transactions | balances | paired_transfers | plan_role | plan_checklist_lines |
    # closed_month_rows (open-ended: modules add their own through `account_dependents`).
    key: str
    count: int


class AccountDeletionOut(BaseModel):
    account_id: uuid.UUID
    display_name: str
    items: list[DeletionItemOut]


class ConnectionDeletionAccountOut(BaseModel):
    id: uuid.UUID
    display_name: str
    archived_at: datetime | None


class ConnectionDeletionOut(BaseModel):
    connection_id: uuid.UUID
    aspsp_name: str
    # Every account `delete_accounts=true` would delete, archived ones included.
    accounts: list[ConnectionDeletionAccountOut]
    # Same keys as AccountDeletionOut, counted over the accounts as one set.
    items: list[DeletionItemOut]


class AccountSyncRunOut(BaseModel):
    account_id: uuid.UUID
    run: JobRunOut


class AccountSyncSkippedOut(BaseModel):
    account_id: uuid.UUID
    # rate_limited: the bank last limited it, so the next automatic sync retries it.
    # reconnect: its bank's consent has ended; the bank's card holds the Reconnect.
    # replace_key: Kraken refused its key; the account's card holds Replace key.
    reason: Literal["rate_limited", "reconnect", "replace_key"]


class SyncAllOut(BaseModel):
    """One run per account Sync all asked about, and the accounts it left waiting."""

    runs: list[AccountSyncRunOut]
    skipped: list[AccountSyncSkippedOut]
