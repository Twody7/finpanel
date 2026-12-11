from __future__ import annotations

import uuid
from datetime import date, datetime
from decimal import Decimal
from typing import Annotated, Literal

from pydantic import (
    BaseModel,
    Field,
    PlainSerializer,
    SecretStr,
    StringConstraints,
    field_validator,
    model_validator,
)

from finpanel.core.decimals import exact
from finpanel.modules.banking.schemas import AccountOut
from finpanel.modules.investments.pricing.provider import Listing
from finpanel.modules.jobs.schemas import JobRunOut

# Units and prices are stored as Numeric(28, 10), fees and cash as Numeric(18, 4).
Units = Annotated[Decimal, Field(max_digits=28, decimal_places=10, allow_inf_nan=False), exact(10)]
UnitPrice = Annotated[
    Decimal, Field(gt=0, max_digits=28, decimal_places=10, allow_inf_nan=False), exact(10)
]
Fees = Annotated[
    Decimal, Field(ge=0, max_digits=18, decimal_places=4, allow_inf_nan=False), exact(4)
]
# Signed cash, under 1e14 either way.
MAX_CASH = Decimal("1e14")
Cash = Annotated[
    Decimal,
    Field(gt=-MAX_CASH, lt=MAX_CASH, max_digits=18, decimal_places=4, allow_inf_nan=False),
    exact(4),
]
Currency = Annotated[str, Field(pattern=r"^[A-Z]{3}$")]
# Units and unit prices sent out in plain form: ten decimals of zero would otherwise read
# "0E-10", and a tiny holding "1E-7", which no decimal parser on the other end takes.
Plain = Annotated[Decimal, PlainSerializer(lambda v: format(v, "f"), return_type=str)]
Kind = Literal["etf", "stock", "fund", "crypto", "other"]
# `pricing.provider.SECTORS`, which a test holds this to.
SectorKey = Literal[
    "technology",
    "health_care",
    "financials",
    "consumer_discretionary",
    "consumer_staples",
    "communication_services",
    "industrials",
    "energy",
    "materials",
    "utilities",
    "real_estate",
    "crypto",
    "bonds_cash",
    "unknown",
]
# Kraken's keys are 56 characters and its private keys 88: room to spare, no more.
MAX_KRAKEN_KEY = 200


class ChildUnitsIn(BaseModel):
    """One child's part of an entry: of a buy, units above zero; of a unit edit, that child's
    own change, signed and other than zero (`EntryIn` checks the sign by type)."""

    child_id: uuid.UUID
    units: Units


class EntryIn(BaseModel):
    """A buy, a sale or a unit edit someone records by hand.

    `units` is what changes hands: above zero for a buy or a sale (the ledger stores a sale
    negative), signed and other than zero for an adjustment. `price` and `fees` are in the
    instrument's currency; an adjustment has neither, as it never moves cash.

    `owner_child_id` makes it a child's (None: the household's). A household buy can give some
    of its units to children (`children`, each child once, at most the buy's units): the ledger
    records one entry per child and one for the household's remainder, and moves the cash once.
    A household unit edit can change children's units too (`children`, each child's signed
    change): `units` is then the account's change for every owner together, so the household's
    own is `units` less the children's, and moving units to a child is `units` 0.
    """

    type: Literal["buy", "sell", "adjust"]
    instrument_id: uuid.UUID
    account_id: uuid.UUID
    day: date
    units: Units
    price: UnitPrice | None = None
    fees: Fees | None = None
    owner_child_id: uuid.UUID | None = None
    children: list[ChildUnitsIn] = Field(default_factory=list)
    note: Annotated[str, Field(max_length=200)] | None = None

    @model_validator(mode="after")
    def _check(self) -> EntryIn:
        if self.type == "adjust":
            # Moving units between owners changes the account's total by nothing.
            if self.units == 0 and not self.children:
                raise ValueError("Enter a number of units other than zero")
            if self.price is not None or self.fees is not None:
                raise ValueError("An adjustment has no price or fees")
        elif self.units <= 0:
            raise ValueError("Enter a number of units above zero")
        if self.fees is not None and self.price is None:
            raise ValueError("Fees go with a price: enter the price too, or leave fees empty")
        if self.children:
            if self.type == "sell":
                raise ValueError("Only a buy or a unit edit is shared with children")
            if self.owner_child_id is not None:
                raise ValueError("A child's own entry isn't shared again")
            if len({c.child_id for c in self.children}) != len(self.children):
                raise ValueError("Each child appears once")
            if self.type == "buy":
                if any(c.units <= 0 for c in self.children):
                    raise ValueError("Enter each child's units above zero")
                if sum(c.units for c in self.children) > self.units:
                    raise ValueError("The children's units add up to more than the buy")
            elif any(c.units == 0 for c in self.children):
                raise ValueError("Enter each child's change other than zero")
        return self


class DeletedEntry(BaseModel):
    """Everything needed to put a deleted entry back under its own id, cash move included.

    It comes back from the client on undo, so it is held to what the ledger writes: the
    holding it was in, units and cash signed by type, and the column bounds.
    """

    id: uuid.UUID
    holding_id: uuid.UUID
    account_id: uuid.UUID
    instrument_id: uuid.UUID
    owner_child_id: uuid.UUID | None
    day: date
    type: Literal["buy", "sell", "adjust", "opening"]
    # Signed, as stored.
    units: Units
    price: UnitPrice | None
    fees: Fees | None
    cash_amount: Cash | None
    cash_currency: Currency | None
    # Never "kraken": a Kraken entry is never deleted, so none comes back (Ruling 103).
    source: Literal["manual", "import_xtb", "import_degiro"]
    external_id: Annotated[str, Field(max_length=80)] | None
    note: Annotated[str, Field(max_length=200)] | None

    @model_validator(mode="after")
    def _check(self) -> DeletedEntry:
        if self.type == "adjust" and self.units == 0:
            raise ValueError("An adjustment moves some units")
        if self.type in ("buy", "opening") and self.units <= 0:
            raise ValueError("A buy or an opening adds units")
        if self.type == "sell" and self.units >= 0:
            raise ValueError("A sale takes units")
        if (self.cash_amount is None) != (self.cash_currency is None):
            raise ValueError("A cash amount goes with its currency")
        if self.type == "adjust" and (self.price is not None or self.fees is not None):
            raise ValueError("An adjustment has no price or fees")
        # Cash moves the way the entry says: out for a buy; for a sale, its proceeds less its
        # fees, which is money out when the fees are the larger (Ruling 35).
        if self.cash_amount is not None:
            if self.type in ("adjust", "opening"):
                raise ValueError("An adjustment or an opening moves no cash")
            if self.type == "buy" and self.cash_amount >= 0:
                raise ValueError("A buy's cash goes out: its amount is below zero")
            if self.type == "sell" and _sign(self.cash_amount) != _sale_sign(self):
                raise ValueError(
                    "A sale's cash is its proceeds less its fees: its sign doesn't match them"
                )
        return self


def _sign(value: Decimal) -> int:
    return (value > 0) - (value < 0)


def _sale_sign(entry: DeletedEntry) -> int:
    """The sign of what a sale moves: |units| x price less fees; 0 without a price (a sale
    with no price moves no cash, so any cash it carries is refused)."""
    if entry.price is None:
        return 0
    return _sign(-entry.units * entry.price - (entry.fees or Decimal(0)))


class DeletedEntryOut(DeletedEntry):
    """What `DELETE /investments/entries/{id}` answers, and what its undo sends back."""


class SaveUndoIn(BaseModel):
    """A save to take back: the ids of every entry `POST /investments/entries` answered."""

    entry_ids: Annotated[list[uuid.UUID], Field(min_length=1, max_length=50)]


# Listings and instruments


class ListingIn(BaseModel):
    """A listing from the search, sent back to add it: held to the instrument's columns."""

    kind: Kind
    name: Annotated[str, Field(min_length=1, max_length=140)]
    symbol: Annotated[str, Field(min_length=1, max_length=32)]
    exchange: Annotated[str, Field(min_length=1, max_length=32)]
    currency: Currency
    isin: Annotated[str, Field(pattern=r"^[A-Z0-9]{12}$")] | None = None
    yahoo_symbol: Annotated[str, Field(min_length=1, max_length=40)] | None = None
    av_symbol: Annotated[str, Field(min_length=1, max_length=40)] | None = None
    coingecko_id: Annotated[str, Field(min_length=1, max_length=80)] | None = None

    def to_listing(self) -> Listing:
        return Listing(**self.model_dump())


class ListingOut(BaseModel):
    kind: Kind
    name: str
    symbol: str
    # The source's code ("GER"), which identifies the listing; `exchange_name` is what to show.
    exchange: str
    exchange_name: str
    currency: str
    isin: str | None
    yahoo_symbol: str | None
    av_symbol: str | None
    coingecko_id: str | None


class InstrumentOut(BaseModel):
    id: uuid.UUID
    kind: Kind
    name: str
    symbol: str
    # The source's code ("GER"); `exchange_name` is the market's name to show ("Xetra").
    exchange: str
    exchange_name: str
    currency: str
    isin: str | None
    # A coin's identity beside its ticker, which two coins can share; None for a listing.
    coingecko_id: str | None
    # A logo is kept for it: GET /investments/instruments/{id}/logo serves it. False: show
    # none (finpanel fetches each listing's logo itself, so the page never asks elsewhere).
    has_logo: bool


class RelistIn(BaseModel):
    """Choose another market: move everything held on `instrument_id` to `listing`."""

    instrument_id: uuid.UUID
    listing: ListingIn


# Entries


class EntryOut(BaseModel):
    id: uuid.UUID
    holding_id: uuid.UUID
    account_id: uuid.UUID
    account_name: str
    instrument_id: uuid.UUID
    owner_child_id: uuid.UUID | None
    day: date
    type: Literal["buy", "sell", "adjust", "opening"]
    # Signed: a sale is negative.
    units: Plain
    # In the instrument's currency.
    price: Plain | None
    fees: Decimal | None
    # What moved in the account's cash, signed, in `cash_currency`.
    cash_amount: Decimal | None
    cash_currency: str | None
    source: Literal["manual", "import_xtb", "import_degiro", "kraken"]
    note: str | None
    created_at: datetime


class RecentEntryOut(EntryOut):
    """A buy or a sale with its instrument, for a list across instruments."""

    instrument: InstrumentOut


class RecentEntriesOut(BaseModel):
    """A page of buys and sales, newest first. `next` is the cursor of the page after it
    (`before=`), None on the last page."""

    items: list[RecentEntryOut]
    next: str | None


class CashMoveOut(BaseModel):
    """The account's cash before and after the entry, in the account's currency."""

    account_id: uuid.UUID
    before: Decimal
    after: Decimal


class PreviewCashOut(BaseModel):
    account_id: uuid.UUID
    currency: str
    before: Decimal
    after: Decimal


class ChildUnitsAfterOut(BaseModel):
    child_id: uuid.UUID
    units_after: Plain


class EntryPreviewOut(BaseModel):
    """What recording the entry would do, worked out the way recording works it out."""

    # What the account holds of the instrument (for the owner) once the entry is in.
    units_after: Plain
    cash: PreviewCashOut | None
    # True when the cash is the price converted into the account's currency.
    converted: bool
    # An entry shared with children: what each of them holds there once it is in.
    children_after: list[ChildUnitsAfterOut] = Field(default_factory=list)


class ChildUnitsOut(BaseModel):
    child_id: uuid.UUID
    units: Plain


class OwnerUnitsOut(BaseModel):
    """Who holds what of an instrument in one of the household's accounts, at the end of today
    (the overview's figure): the household's own units, and each child's (every child, oldest
    first, none while children's savings is off)."""

    account_id: uuid.UUID
    household: Plain
    children: list[ChildUnitsOut]


class RecordOut(BaseModel):
    # Every entry the save wrote: one, or a buy shared with children's household remainder and
    # each child's share. Undo sends all their ids to `POST /investments/entries/undo`.
    entries: list[EntryOut]
    cash: CashMoveOut | None


# The overview


class ChangeOut(BaseModel):
    # The day compared with: the base's last day, or the first snapshot after it.
    base_day: date
    # Everything the worth moved by, what was put in included.
    change: Decimal
    # The market's part: (change - added) in percent of (base + added). None when the base and
    # what was put in come to nothing.
    pct: Decimal | None
    # What the ledger's entries put in (or, negative, took out) since the base day.
    added: Decimal
    # Holdings held on the base day with no price on it, priced today: in none of these figures
    # (Ruling 42). One with no price today isn't counted here: `unpriced` names it.
    left_out: int


class SplitOut(BaseModel):
    kind: Kind
    value: Decimal
    pct: Decimal | None


class SectorSliceOut(BaseModel):
    """One sector's part of the worth: a coin is `crypto`, a fund's bonds, cash and anything
    else `bonds_cash`, a line with no sector data yet `unknown`."""

    sector: SectorKey
    # In the base currency; the slices add up to the worth.
    value: Decimal
    pct: Decimal
    # The lines in it, the largest part first.
    instrument_ids: list[uuid.UUID]


class PriceOut(BaseModel):
    """The price followed, in the listing's currency."""

    amount: Plain
    currency: str
    as_of: datetime
    # The day the price is for. A close (`is_close`) is that day's closing price: its `as_of`
    # is the day's last second (UTC), so the day says when it is from, not the time.
    day: date
    is_close: bool
    stale: bool
    # The day's move in percent (Ruling 45): this price against the last one stored for an
    # earlier day, at most a week before; None when there is none.
    day_change_pct: Decimal | None
    # This price in the household's currency at the latest rate, to order lines by price
    # across currencies; None without a rate.
    base_amount: Plain | None


class LineAccountOut(BaseModel):
    account_id: uuid.UUID
    display_name: str
    units: Plain
    # Units recorded by hand in an open account: entries can be recorded there.
    by_hand: bool


class UpcomingOut(BaseModel):
    """Units in entries dated after today (UTC): not in the worth, the split or the change."""

    units: Plain
    # The first such day.
    day: date


class LineOut(BaseModel):
    instrument: InstrumentOut
    units: Plain
    price: PriceOut | None
    # In the base currency; None when never priced (left out of the totals).
    value: Decimal | None
    accounts: list[LineAccountOut]
    can_buy_more: bool
    # Only on a never-priced line: when finpanel next tries to price it.
    next_price_at: datetime | None = None
    upcoming: UpcomingOut | None = None
    # Held no more: listed (units 0, value 0) for 30 days after its last entry, so History
    # can still correct a mistaken sale. In no total or count.
    sold_out: bool = False


class GroupOut(BaseModel):
    kind: Kind
    value: Decimal
    lines: list[LineOut]


class CashOut(BaseModel):
    amount: Decimal
    currency: str


class OwnedAccountOut(BaseModel):
    """An account in a child's name."""

    account_id: uuid.UUID
    display_name: str
    cash: CashOut | None
    holdings_value: Decimal


class AccountValueOut(BaseModel):
    account_id: uuid.UUID
    # What the owner's holdings in the account are worth, in the base currency.
    value: Decimal


class ExchangeOut(BaseModel):
    account_id: uuid.UUID
    display_name: str
    last_synced_at: datetime | None
    last_sync_status: str | None
    # Whether its key is stored: false once disconnected (the account and its history stay).
    connected: bool
    # When a sync Kraken didn't answer is tried again; None while no try is pending.
    retry_at: datetime | None = None


class OverviewOut(BaseModel):
    """The owner's holdings (never broker cash), in the base currency."""

    currency: str
    # The newest price among the lines held.
    prices_as_of: datetime | None
    # Lines whose price is stale (still counted) and lines never priced (left out).
    stale: int
    unpriced: int
    worth: Decimal
    # Against the snapshot of today less 30 days (or the first one after it).
    last_30_days: ChangeOut | None
    since_year: ChangeOut | None
    split: list[SplitOut]
    # The same lines as `split` by sector, the largest first; none while the setting
    # `investments.fetch_sectors` is off.
    by_sector: list[SectorSliceOut]
    # A lookup is queued or running while a line held has no sector data yet.
    sectors_pending: bool
    groups: list[GroupOut]
    # A child's only: the accounts in their name.
    owned_accounts: list[OwnedAccountOut]
    accounts: list[AccountValueOut]
    exchanges: list[ExchangeOut]
    # Refresh prices waits until then (five minutes from the last click's run); None: now.
    next_refresh_allowed_at: datetime | None


# Imports: a one-time start from a broker's export (Rulings 69-80)

# What one commit takes, so its JSON stays under the proxy's 1 MB (the preview refuses more).
MAX_IMPORT_POSITIONS = 200
MAX_IMPORT_LOTS = 2000
Broker = Literal["xtb", "degiro"]
LotType = Literal["buy", "sell", "adjust"]
ImportKey = Annotated[str, Field(min_length=1, max_length=80)]


class BrokerImportPositionOut(BaseModel):
    """A line of the broker's statement and the listings it may be."""

    # The statement's own key for the line: XTB's ticker, DEGIRO's ISIN.
    key: str
    name: str
    # The broker's ticker as written ("ABCD.DE"); None when the export has none (DEGIRO).
    symbol: str | None
    isin: str | None
    kind: Kind | None
    # What the broker says the account holds.
    units: Plain
    # The line's currency when the export says it (DEGIRO); None otherwise (XTB).
    currency: str | None
    # The household's own instrument first when it has one (then no source was asked), else
    # Yahoo's listings. Empty when none was found in time: the person chooses.
    candidates: list[ListingOut]
    # The candidate pre-chosen: only an exact match (the household's own instrument, or the
    # broker's symbol on the broker's market). None: the person chooses.
    selected: int | None
    # True when `selected` is such an exact match.
    certain: bool
    # What the chosen account held of the selected listing at the end of the statement's last
    # day (every owner's units; Ruling 90).
    already_units: Plain


class BrokerImportLotOut(BaseModel):
    """A buy, a sale or a unit edit as the broker recorded it."""

    # Stable within the statement: the review keys its rows by it.
    key: str
    position_key: str
    # The broker's id: a lot already imported into the account (`already`) is left as it is.
    external_id: str
    day: date
    type: LotType
    # Signed: a sale is negative.
    units: Plain
    price: Plain | None
    # The price's currency; None: the chosen listing's own (XTB). A London line's pence are
    # already pounds here.
    currency: str | None
    fees: Decimal | None
    fees_currency: str | None
    # Its external id is already in the account's holding of the selected listing, or it
    # matches an entry the household recorded by hand there, which the commit adopts (same
    # day, type and units; Ruling 91).
    already: bool


class BrokerImportReconciliationOut(BaseModel):
    """The broker's units against what the lots and the account add up to. The commit works
    the gap out again under the holding's lock: this figure is only shown."""

    key: str
    # The lots not imported yet.
    lots_units: Plain
    # What the account held of the selected listing at the end of the statement's last day.
    held_units: Plain
    statement_units: Plain
    # statement - (held + lots): above zero, the commit adds starting units for it; below,
    # a unit edit.
    gap: Plain


class BrokerImportSkippedOut(BaseModel):
    """A line of the export that isn't imported, and why (a CFD, no ISIN...)."""

    name: str
    reason: str


class BrokerImportPreviewOut(BaseModel):
    broker: Broker
    # The statement's cash currency: the account's must be the same for cash to be set.
    account_currency: str
    # The statement's cash, in `account_currency`; None when it has none.
    cash: Decimal | None
    # The chosen account's balance now; None without an account.
    cash_before: Decimal | None
    start_day: date | None
    end_day: date | None
    positions: list[BrokerImportPositionOut]
    lots: list[BrokerImportLotOut]
    reconciliation: list[BrokerImportReconciliationOut]
    skipped: list[BrokerImportSkippedOut]


class BrokerImportNewAccountIn(BaseModel):
    """Cash at a broker, created by the commit itself: nothing is saved before Save."""

    display_name: Annotated[
        str, StringConstraints(strip_whitespace=True, min_length=1, max_length=120)
    ]
    currency: Currency


class BrokerImportCashIn(BaseModel):
    """The statement's cash, to set as the account's balance. Its currency must be the
    account's."""

    amount: Cash
    currency: Currency


class BrokerImportPositionIn(BaseModel):
    """A line to import, on the listing chosen for it. A line left out is skipped: no holding
    and none of its lots."""

    key: ImportKey
    listing: ListingIn
    # The broker's units, which the lots and the account's units are reconciled to.
    units: Annotated[Units, Field(gt=0)]


class BrokerImportLotIn(BaseModel):
    position_key: ImportKey
    external_id: ImportKey
    day: date
    type: LotType
    # Signed as the preview gave it: a sale negative.
    units: Units
    price: UnitPrice | None = None
    # The price's and the fees' currencies, as the preview gave them; None: the listing's.
    # Another currency is converted at the lot's day's rate, or left out without one.
    currency: Currency | None = None
    fees: Fees | None = None
    fees_currency: Currency | None = None
    # A child's lot, in one of the household's own accounts, while children's savings is on.
    owner_child_id: uuid.UUID | None = None

    @model_validator(mode="after")
    def _check(self) -> BrokerImportLotIn:
        if self.type == "buy" and self.units <= 0:
            raise ValueError("A buy adds units")
        if self.type == "sell" and self.units >= 0:
            raise ValueError("A sale takes units")
        if self.type == "adjust":
            if self.units == 0:
                raise ValueError("A unit edit moves some units")
            if self.price is not None or self.fees is not None:
                raise ValueError("A unit edit has no price or fees")
        return self


class BrokerImportCommitIn(BaseModel):
    """Save an import: into an existing account (`account_id`) or one the commit creates
    (`new_account`), exactly one. `cash` None leaves the balance as it is."""

    broker: Broker
    account_id: uuid.UUID | None = None
    new_account: BrokerImportNewAccountIn | None = None
    cash: BrokerImportCashIn | None = None
    # The statement's range, from the preview: the days a gap is dated (Ruling 72).
    start_day: date | None = None
    end_day: date | None = None
    positions: Annotated[list[BrokerImportPositionIn], Field(max_length=MAX_IMPORT_POSITIONS)]
    lots: Annotated[list[BrokerImportLotIn], Field(max_length=MAX_IMPORT_LOTS)]

    @model_validator(mode="after")
    def _check(self) -> BrokerImportCommitIn:
        if (self.account_id is None) == (self.new_account is None):
            raise ValueError("Choose the account, or a new one")
        keys = [p.key for p in self.positions]
        if len(set(keys)) != len(keys):
            raise ValueError("Each line appears once")
        if any(lot.position_key not in keys for lot in self.lots):
            raise ValueError("A lot names a line that isn't imported")
        ids = {(lot.position_key, lot.external_id) for lot in self.lots}
        if len(ids) != len(self.lots):
            raise ValueError("Each lot appears once")
        if self.start_day and self.end_day and self.start_day > self.end_day:
            raise ValueError("The statement ends before it starts")
        return self


class BrokerImportCommitOut(BaseModel):
    account_id: uuid.UUID
    # The lines imported.
    holdings: int
    # The lots written.
    entries: int
    # The lots already in the account, left as they were: imported before, or recorded by hand
    # and given the broker's id (Ruling 91).
    already: int
    # Starting units added for a gap (Ruling 72), and unit edits taking one.
    starting: int
    edited: int
    # The balance set from the statement; None when it was left alone.
    cash: CashOut | None
    # The household's price refresh the import queued (or one already queued or running),
    # for the page to follow (Ruling 75); None when no entry was written.
    prices_run: JobRunOut | None


# Kraken


class KrakenConnectIn(BaseModel):
    """A Kraken API key with only "Query Funds" ticked, and its private key. Both are kept
    encrypted and never sent back; they are secrets in every schema (`SecretStr`), so no
    validation error, repr or log line shows them."""

    display_name: Annotated[
        str, StringConstraints(strip_whitespace=True, min_length=1, max_length=120)
    ]
    key: SecretStr
    secret: SecretStr
    # The person said the key is for another Kraken account than the household's (Ruling 114):
    # no `maybe_same` question. A key provably one of theirs is refused all the same.
    another: bool = False

    @field_validator("key", "secret")
    @classmethod
    def _sized(cls, value: SecretStr) -> SecretStr:
        return _sized_secret(value)


def _sized_secret(value: SecretStr) -> SecretStr:
    """Trimmed, and 1 to `MAX_KRAKEN_KEY` characters; still a secret."""
    plain = value.get_secret_value().strip()
    if not 1 <= len(plain) <= MAX_KRAKEN_KEY:
        raise ValueError(f"Paste the whole value: 1 to {MAX_KRAKEN_KEY} characters")
    return SecretStr(plain)


class KrakenKeyIn(BaseModel):
    """A new key for a Kraken account already there (Ruling 100): secrets, as on connect."""

    key: SecretStr
    secret: SecretStr

    @field_validator("key", "secret")
    @classmethod
    def _sized(cls, value: SecretStr) -> SecretStr:
        return _sized_secret(value)


class KrakenConnectOut(BaseModel):
    """The Kraken account just connected, and its first sync, queued: the page follows it."""

    account: AccountOut
    sync_run: JobRunOut


class ExchangeRunOut(BaseModel):
    """A Kraken account's sync, queued or already on its way."""

    account_id: uuid.UUID
    run: JobRunOut


class RefreshOut(JobRunOut):
    """The household's price refresh, and each Kraken account's sync queued with it
    (Ruling 96), for the page to follow."""

    exchange_runs: list[ExchangeRunOut] = []
