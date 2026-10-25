from __future__ import annotations

import uuid
from datetime import date, datetime
from decimal import Decimal
from typing import Annotated, Literal

from pydantic import BaseModel, Field, PlainSerializer, model_validator

from finpanel.modules.investments.pricing.provider import Listing

# Units and prices are stored as Numeric(28, 10), fees and cash as Numeric(18, 4).
Units = Annotated[Decimal, Field(max_digits=28, decimal_places=10, allow_inf_nan=False)]
UnitPrice = Annotated[Decimal, Field(gt=0, max_digits=28, decimal_places=10, allow_inf_nan=False)]
Fees = Annotated[Decimal, Field(ge=0, max_digits=18, decimal_places=4, allow_inf_nan=False)]
# Signed cash, under 1e14 either way.
MAX_CASH = Decimal("1e14")
Cash = Annotated[
    Decimal,
    Field(gt=-MAX_CASH, lt=MAX_CASH, max_digits=18, decimal_places=4, allow_inf_nan=False),
]
Currency = Annotated[str, Field(pattern=r"^[A-Z]{3}$")]
# Units and unit prices sent out in plain form: ten decimals of zero would otherwise read
# "0E-10", and a tiny holding "1E-7", which no decimal parser on the other end takes.
Plain = Annotated[Decimal, PlainSerializer(lambda v: format(v, "f"), return_type=str)]
Kind = Literal["etf", "stock", "fund", "crypto", "other"]


class ChildUnitsIn(BaseModel):
    """Part of a buy's units that is one child's."""

    child_id: uuid.UUID
    units: Annotated[Units, Field(gt=0)]


class EntryIn(BaseModel):
    """A buy, a sale or a unit edit someone records by hand.

    `units` is what changes hands: above zero for a buy or a sale (the ledger stores a sale
    negative), signed and other than zero for an adjustment. `price` and `fees` are in the
    instrument's currency; an adjustment has neither, as it never moves cash.

    `owner_child_id` makes it a child's (None: the household's). A household buy can give some
    of its units to children (`children`, each child once, at most the buy's units): the ledger
    records one entry per child and one for the household's remainder, and moves the cash once.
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
            if self.units == 0:
                raise ValueError("Enter a number of units other than zero")
            if self.price is not None or self.fees is not None:
                raise ValueError("An adjustment has no price or fees")
        elif self.units <= 0:
            raise ValueError("Enter a number of units above zero")
        if self.fees is not None and self.price is None:
            raise ValueError("Fees go with a price: enter the price too, or leave fees empty")
        if self.children:
            if self.type != "buy":
                raise ValueError("Only a buy is shared with children")
            if self.owner_child_id is not None:
                raise ValueError("A child's own buy isn't shared again")
            if len({c.child_id for c in self.children}) != len(self.children):
                raise ValueError("Each child appears once")
            if sum(c.units for c in self.children) > self.units:
                raise ValueError("The children's units add up to more than the buy")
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
    source: Literal["manual", "import_xtb", "import_degiro"]
    note: str | None
    created_at: datetime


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


class EntryPreviewOut(BaseModel):
    """What recording the entry would do, worked out the way recording works it out."""

    # What the account holds of the instrument (for the owner) once the entry is in.
    units_after: Plain
    cash: PreviewCashOut | None
    # True when the cash is the price converted into the account's currency.
    converted: bool


class RecordOut(BaseModel):
    # Every entry the save wrote: one, or a buy shared with children's household remainder and
    # each child's share. Undo sends all their ids to `POST /investments/entries/undo`.
    entries: list[EntryOut]
    cash: CashMoveOut | None


# The overview


class ChangeOut(BaseModel):
    # The day compared with: the base's last day, or the first snapshot after it.
    base_day: date
    # Everything the worth moved by, what was added included.
    change: Decimal
    # The market's part: (change - added) in percent of (base + added). None when the base and
    # what was added come to nothing.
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
    groups: list[GroupOut]
    # A child's only: the accounts in their name.
    owned_accounts: list[OwnedAccountOut]
    accounts: list[AccountValueOut]
    exchanges: list[ExchangeOut]
    # Refresh prices waits until then (five minutes from the last click's run); None: now.
    next_refresh_allowed_at: datetime | None


class ValuePointOut(BaseModel):
    day: date
    # In the base currency.
    value: Decimal
    # What the ledger's entries put in (or, negative, took out) since the first point, at the
    # prices of their days: 0 on the first point (Ruling 61).
    put_in: Decimal


class ValueHistoryOut(BaseModel):
    """The owner's value over a range, for the Value card."""

    currency: str
    range: Literal["last_30_days", "since_year", "all"]
    # Where the range would start: today less 30 days, 31 December, or (all) the first point.
    # A later first point means a shorter history ("From 24 Oct").
    nominal_start: date
    # "week" once "all" spans more than 400 days: the last snapshot of each ISO week.
    step: Literal["day", "week"]
    # Ascending by day; the last one is today, at the live quotes (the overview's worth).
    points: list[ValuePointOut]
    # The range's change from the first point's day: the overview's own figure for
    # `last_30_days` and `since_year`. None with fewer than two points.
    change: ChangeOut | None
