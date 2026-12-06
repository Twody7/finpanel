from __future__ import annotations

import uuid
from datetime import date, datetime
from decimal import Decimal
from typing import Annotated, Literal

from pydantic import AfterValidator, BaseModel, Field, StringConstraints, model_validator

from finpanel.core.decimals import exact

# Years 1000 to 2999: year 0 is no date, and a month after 9999-12 none either.
MONTH_PATTERN = r"^[12]\d{3}-(0[1-9]|1[0-2])$"
# A tracker page's period: all time, or a year from 2000 to 2100.
PERIOD_PATTERN = r"^(all|20\d\d|2100)$"
RuleAction = Literal["categorise", "transfer", "exclude"]
Frequency = Literal["monthly", "quarterly", "yearly", "custom"]
# The transaction list runs newest first by default.
Order = Literal["asc", "desc"]


def _check_options(action: str | None, category_ids: list[uuid.UUID] | None) -> None:
    if action is None or category_ids is None:
        return
    if len(set(category_ids)) != len(category_ids):
        raise ValueError("Each category can be offered once")
    if action == "categorise" and not category_ids:
        raise ValueError("Choose at least one category")
    if action != "categorise" and category_ids:
        raise ValueError("Only a categorise rule offers categories")


# An entry's amount, or one a rule matches: in cents, under a trillion.
MAX_ENTRY_AMOUNT = Decimal("1e12")


def check_entry_amount(value: Decimal) -> Decimal:
    if not value.is_finite() or value == 0:
        raise ValueError("Enter an amount other than zero")
    if abs(value) >= MAX_ENTRY_AMOUNT:
        raise ValueError("Amount out of range")
    if value != value.quantize(Decimal("0.01")):
        raise ValueError("Amounts have at most two decimal places")
    return value


def blank_to_none(value: str | None) -> str | None:
    if value is None:
        return None
    return value.strip() or None


# A signed, non-zero amount in cents: what an entry or a rule's amount may be.
EntryAmount = Annotated[Decimal, AfterValidator(check_entry_amount)]
# What people call a rule (the Monthly plan, the Rules table): trimmed before its length is
# checked, and blank is none.
RuleLabel = Annotated[
    Annotated[str, StringConstraints(strip_whitespace=True, max_length=80)] | None,
    AfterValidator(blank_to_none),
]


class RuleAmount(BaseModel):
    """The exact signed amount, in its currency, an entry must have for the rule to match."""

    value: EntryAmount
    currency: str = Field(pattern=r"^[A-Z]{3}$")


class MonthShift(BaseModel):
    """Which month a rule's entries count in: N months earlier, or the next month from day D."""

    months_earlier: int = Field(default=0, ge=0, le=12)
    next_month_from_day: int | None = Field(default=None, ge=2, le=31)

    @model_validator(mode="after")
    def _one(self) -> MonthShift:
        if self.months_earlier and self.next_month_from_day is not None:
            raise ValueError("A rule shifts by months or from a day, not both")
        return self


class Schedule(BaseModel):
    """How often a recurring bill falls due: quarterly and yearly from `due_month`, custom in
    the `months` ticked (kept in calendar order)."""

    frequency: Frequency = "monthly"
    due_month: int | None = Field(default=None, ge=1, le=12)
    months: list[Annotated[int, Field(ge=1, le=12)]] | None = None

    @model_validator(mode="after")
    def _month(self) -> Schedule:
        if (self.frequency in ("quarterly", "yearly")) != (self.due_month is not None):
            raise ValueError("Pick the month it's due")
        if self.frequency != "custom" and self.months == []:
            self.months = None  # an empty list from a form names no months
        if (self.frequency == "custom") != bool(self.months):
            raise ValueError("Pick at least one month")
        if self.months is not None:
            self.months = sorted(set(self.months))
        return self


BillLabel = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=80)]
BillAmount = Annotated[Decimal, Field(gt=0, lt=MAX_ENTRY_AMOUNT, decimal_places=2), exact(2)]


class PlannedBillIn(BaseModel):
    """A recurring bill added by hand, before any payment of it is seen."""

    label: BillLabel
    amount: BillAmount
    schedule: Schedule = Field(default_factory=Schedule)


class PlannedBillPatch(BaseModel):
    label: BillLabel | None = None
    amount: BillAmount | None = None
    schedule: Schedule | None = None


class PlannedBillOut(BaseModel):
    id: uuid.UUID
    label: str
    amount: Decimal
    currency: str
    schedule: Schedule


class RuleIn(BaseModel):
    pattern: str = Field(min_length=1, max_length=200)
    action: RuleAction
    category_ids: list[uuid.UUID] = Field(default_factory=list, max_length=9)
    is_recurring: bool = False
    enabled: bool = True
    apply: bool = True
    month_shift: MonthShift = Field(default_factory=MonthShift)
    # Hand-sorted entries the person confirmed this rule may take; each is re-checked on save.
    adopt_ids: list[uuid.UUID] = Field(default_factory=list, max_length=500)
    # Optional: only entries of exactly this signed amount, in its currency.
    amount: RuleAmount | None = None
    label: RuleLabel = None
    schedule: Schedule = Field(default_factory=Schedule)

    @model_validator(mode="after")
    def _options(self) -> RuleIn:
        _check_options(self.action, self.category_ids)
        return self


class RulePatch(BaseModel):
    pattern: str | None = Field(default=None, min_length=1, max_length=200)
    action: RuleAction | None = None
    category_ids: list[uuid.UUID] | None = Field(default=None, max_length=9)
    is_recurring: bool | None = None
    enabled: bool | None = None
    apply: bool = True
    month_shift: MonthShift | None = None
    adopt_ids: list[uuid.UUID] = Field(default_factory=list, max_length=500)
    # Changed only when sent; sent as null, cleared (`model_fields_set` tells the two apart).
    amount: RuleAmount | None = None
    label: RuleLabel = None
    schedule: Schedule | None = None


class RuleOut(BaseModel):
    id: uuid.UUID
    pattern: str
    action: RuleAction
    category_ids: list[uuid.UUID]
    is_recurring: bool
    enabled: bool
    paused: bool
    matched_this_year: int
    # The year `matched_this_year` covers, by effective date and Expenses accounts only: the
    # Rules tab's link lists `GET /transactions?rule_id=…&year=…` with it, so the server's
    # New Year and the browser's can never disagree.
    matched_year: int
    last_match: date | None
    created_at: datetime
    month_shift: MonthShift
    amount: RuleAmount | None = None
    label: str | None = None
    schedule: Schedule


class RuleSavedYear(BaseModel):
    """Of what a save sorted (`applied`) and took over (`adopted`), the entries the rule's
    list for `year` holds (`GET /transactions?rule_id=…&year=…`): accounts hidden from
    Expenses are left out, as that list leaves them out. `listed` is that list's total, which
    also counts what the rule sorted before this save: the figure beside the toast's View."""

    year: int
    applied: int
    adopted: int
    listed: int


class RuleSavedOut(BaseModel):
    rule: RuleOut
    # Every entry the save sorted, in any account and any year.
    applied: int
    # How many hand-sorted entries the rule took (they are also counted in `applied_ids`).
    adopted: int = 0
    # The rows this save newly sorted or adopted, so the list can show them where they stand.
    applied_ids: list[uuid.UUID]
    # The same rows by the year whose rule list shows them, newest year first: what the
    # toast counts and the year its View opens.
    years: list[RuleSavedYear]


class RulePreviewIn(BaseModel):
    pattern: str = Field(min_length=1, max_length=200)
    month: str | None = Field(default=None, pattern=MONTH_PATTERN)
    exclude_rule_id: uuid.UUID | None = None
    month_shift: MonthShift = Field(default_factory=MonthShift)
    # The rule as being edited, so the preview can tell which hand-sorted entries agree with it.
    action: RuleAction | None = None
    category_ids: list[uuid.UUID] = Field(default_factory=list, max_length=9)
    # The rule's "apply to matching entries" switch: off, a save sorts no unsorted entry, so
    # none of them moves month.
    apply: bool = True
    # The rule's amount as being edited: hits must have it, and other rules' entries of it
    # would be taken.
    amount: RuleAmount | None = None


class PreviewRowOut(BaseModel):
    id: uuid.UUID
    effective_date: date
    description: str
    amount: Decimal
    currency: str
    classification: str | None
    category_id: uuid.UUID | None


class RuleOverlapOut(BaseModel):
    id: uuid.UUID
    pattern: str
    # Two rules on one pattern differ by amount; the label is how people know each.
    amount: RuleAmount | None = None
    label: str | None = None


class RulePreviewOut(BaseModel):
    pattern: str
    matches: int
    unsorted_in_month: int
    samples: list[PreviewRowOut]
    already_sorted: int
    already_sorted_samples: list[PreviewRowOut]
    overlaps: list[RuleOverlapOut]
    # Entries the save would make (or keep) the rule's whose month its shift changes.
    moves_month: int
    # Hand-sorted entries that agree with the rule and whose month its shift would change.
    adoptable: list[PreviewRowOut]
    adoptable_total: int
    # Every adoptable id (capped like `adopt_ids`): a confirmation takes more than the rows shown.
    adoptable_ids: list[uuid.UUID] = Field(max_length=500)


class OutcomeCategory(BaseModel):
    kind: Literal["category"]
    category_id: uuid.UUID


class OutcomeTransfer(BaseModel):
    kind: Literal["transfer"]
    peer_id: uuid.UUID | None = None


class OutcomeExcluded(BaseModel):
    kind: Literal["excluded"]


Outcome = Annotated[
    OutcomeCategory | OutcomeTransfer | OutcomeExcluded, Field(discriminator="kind")
]


class TriageIn(BaseModel):
    outcome: Outcome
    remember: RuleIn | None = None


class BulkTriageIn(BaseModel):
    ids: list[uuid.UUID] = Field(min_length=1, max_length=100)
    outcome: Outcome

    @model_validator(mode="after")
    def _no_pairs(self) -> BulkTriageIn:
        if isinstance(self.outcome, OutcomeTransfer) and self.outcome.peer_id is not None:
            raise ValueError("Pair transfers one entry at a time")
        return self


class TriageSnapshot(BaseModel):
    """An entry's triage state before a write: what undo puts back. Mirrors the table's checks."""

    id: uuid.UUID
    classification: Literal["categorised", "transfer", "excluded"] | None
    category_id: uuid.UUID | None
    triage_source: Literal["manual", "rule", "transfer_match", "plan"] | None
    rule_id: uuid.UUID | None
    suggested_rule_id: uuid.UUID | None
    transfer_peer_id: uuid.UUID | None
    # Defaults keep payloads from older clients valid.
    counts_in_month: date | None = None
    counts_in_source: Literal["manual", "rule"] | None = None

    @model_validator(mode="after")
    def _consistent(self) -> TriageSnapshot:
        if (self.classification == "categorised") != (self.category_id is not None):
            raise ValueError("A category goes with a categorised entry, and only with one")
        if (self.classification is None) != (self.triage_source is None):
            raise ValueError("A sorted entry has a source, an unsorted one has none")
        if self.transfer_peer_id is not None and self.classification != "transfer":
            raise ValueError("Only a transfer has a peer")
        if (self.counts_in_month is None) != (self.counts_in_source is None):
            raise ValueError("A month and its source go together")
        if self.counts_in_month is not None and self.counts_in_month.day != 1:
            raise ValueError("A month is its first day")
        if self.counts_in_source == "rule" and self.triage_source != "rule":
            raise ValueError("Only a rule's entry carries a rule's month")
        return self


class BillLinkIn(BaseModel):
    """Link a bill added by hand to the payment that settles it: the bill becomes a rule."""

    transaction_id: uuid.UUID
    # The rule that already sorted that payment, to merge the bill into instead.
    rule_id: uuid.UUID | None = None
    pattern: str = Field(min_length=1, max_length=200)
    category_ids: list[uuid.UUID] = Field(min_length=1, max_length=1)
    label: RuleLabel = None
    schedule: Schedule
    month_shift: MonthShift = Field(default_factory=MonthShift)
    apply: bool = True
    adopt_ids: list[uuid.UUID] = Field(default_factory=list, max_length=500)


class RuleSnapshot(BaseModel):
    """A rule as it stood before a link: what undo puts back."""

    id: uuid.UUID
    # None for a bill added by hand.
    pattern: Annotated[str, Field(max_length=200)] | None
    label: RuleLabel
    is_recurring: bool
    enabled: bool
    schedule: Schedule
    category_ids: list[uuid.UUID] = Field(max_length=9)
    month_shift: MonthShift
    amount: RuleAmount | None
    planned_amount: BillAmount | None
    planned_currency: Annotated[str, Field(pattern=r"^[A-Z]{3}$")] | None


# The most entries a link's undo carries; a link that changed more offers no Undo.
UNDO_ENTRIES = 1000


class BillLinkUndo(BaseModel):
    bill: RuleSnapshot
    # In a merge, the rule the bill went into.
    merged_into: RuleSnapshot | None
    # Each entry the link changed, once, as it was before.
    entries: list[TriageSnapshot] = Field(max_length=UNDO_ENTRIES)


class BillLinkOut(BaseModel):
    saved: RuleSavedOut
    # None when the link changed more entries than an undo carries.
    undo: BillLinkUndo | None


class MonthIn(BaseModel):
    month: str | None = Field(default=None, pattern=MONTH_PATTERN)


class TriageOut(BaseModel):
    previous: list[TriageSnapshot]
    rule: RuleOut | None
    applied: int
    # After a Clear: the row's suggested categories again, and the rule they come from, so
    # the list can show them in place and a pick among them is that rule's.
    shortlist: list[uuid.UUID] = []
    suggested_rule: RuleRefOut | None = None


class RestoreIn(BaseModel):
    previous: list[TriageSnapshot] = Field(min_length=1, max_length=200)


class RuleRefOut(BaseModel):
    id: uuid.UUID
    pattern: str
    label: str | None = None


class PeerOut(BaseModel):
    id: uuid.UUID
    account_name: str
    amount: Decimal
    currency: str
    effective_date: date


class TransactionOut(BaseModel):
    id: uuid.UUID
    account_id: uuid.UUID
    account_name: str
    effective_date: date
    booking_date: date | None
    amount: Decimal
    currency: str
    status: Literal["booked", "pending"]
    description: str
    counterparty_name: str | None
    remittance_information: str | None
    classification: Literal["categorised", "transfer", "excluded"] | None
    category_id: uuid.UUID | None
    # The tracker the entry counts in: its category's, else its account's.
    tracker_id: uuid.UUID | None = None
    triage_source: Literal["manual", "rule", "transfer_match", "plan"] | None
    rule: RuleRefOut | None
    # While unsorted: the rule whose categories `shortlist` holds, for a pick among them.
    suggested_rule: RuleRefOut | None = None
    shortlist: list[uuid.UUID]
    transfer_peer: PeerOut | None
    possible_transfer: PeerOut | None
    counts_in_month: str
    counts_in_source: Literal["manual", "rule"] | None
    counted_elsewhere: bool
    # "manual": added by hand, so it can be edited and deleted; "bank": as the bank sent it.
    source: Literal["bank", "manual"]
    # The merchant part of the description (normalise.search_text): the only text a web search
    # sends anywhere. Empty when there is nothing to search for.
    search_text: str
    # False for an entry added by hand without a date (a Total-so-far tracker's): its
    # effective_date is only the day it was added.
    date_known: bool = True


class TransactionPageOut(BaseModel):
    items: list[TransactionOut]
    total: int
    start_index: int
    next_cursor: str | None
    prev_cursor: str | None


def _description(value: str) -> str:
    value = value.strip()
    if not value:
        raise ValueError("Describe the entry")
    return value


# What a person calls an entry they add by hand: trimmed, then 1 to 140 characters.
EntryText = Annotated[str, AfterValidator(_description), Field(min_length=1, max_length=140)]


class ManualEntryIn(BaseModel):
    """An entry added by hand: on any account, booked on its date, signed like the bank's."""

    account_id: uuid.UUID
    # None: no date, only for a Total-so-far tracker's entry (sent explicitly, never left out).
    effective_date: date | None
    amount: EntryAmount
    description: EntryText
    # A person's choice, as when they categorise any entry; without one, rules decide.
    category_id: uuid.UUID | None = None
    # Set by a tracker's page: the entry is added for that tracker.
    tracker_id: uuid.UUID | None = None


class ManualEntryPatch(BaseModel):
    """What changes on an entry added by hand. The account never does.

    `effective_date` sent as null takes the date away; left out, it stays. `undo`: the edit's
    Undo putting back what was, so taking the date away needs only that the entry is some
    tracker's (its tracker may have switched to Over time since), not a Total-so-far one's.
    """

    effective_date: date | None = None
    amount: EntryAmount | None = None
    description: EntryText | None = None
    undo: bool = False

    @property
    def removes_date(self) -> bool:
        return "effective_date" in self.model_fields_set and self.effective_date is None

    @model_validator(mode="after")
    def _something(self) -> ManualEntryPatch:
        if (
            self.effective_date is None
            and not self.removes_date
            and self.amount is None
            and self.description is None
        ):
            raise ValueError("Nothing to change")
        return self


class ManualFieldsOut(BaseModel):
    effective_date: date
    amount: Decimal
    description: str
    # False: the entry had no date (effective_date is only its stored day), so an undo sends
    # `effective_date: null`.
    date_known: bool = True


class DeletedEntry(ManualFieldsOut):
    """A deleted manual entry, sent back whole to undo the delete."""

    id: uuid.UUID
    account_id: uuid.UUID
    amount: EntryAmount
    description: EntryText


class ManualEditOut(BaseModel):
    entry: TransactionOut
    # The fields as they were: a PATCH with them undoes the edit.
    before: ManualFieldsOut
    # Outcomes the edit cleared (a rule's, a pair's), for /transactions/triage/restore.
    previous: list[TriageSnapshot]


class ManualDeletedOut(BaseModel):
    entry: DeletedEntry
    # The entry's own outcome first, then its released peer's.
    previous: list[TriageSnapshot]


class ManualRestoreIn(BaseModel):
    """Undo a delete: what DELETE /transactions/{id} returned."""

    entry: DeletedEntry
    previous: list[TriageSnapshot] = Field(default_factory=list, max_length=2)

    @model_validator(mode="after")
    def _own_outcomes(self) -> ManualRestoreIn:
        # Only the entry's own outcome and the far side of its own pair come back with it.
        peer = next((p.transfer_peer_id for p in self.previous if p.id == self.entry.id), None)
        if any(p.id not in (self.entry.id, peer) for p in self.previous):
            raise ValueError("Only the entry and its own pair can be put back")
        return self


class CountsOut(BaseModel):
    triage: int
    rule: int
    all: int
    latest_unsorted_month: str | None


class CategoryAmountOut(BaseModel):
    category_id: uuid.UUID
    total: Decimal


class MonthSummaryOut(BaseModel):
    month: str
    source: Literal["live", "imported"]
    currency: str
    spent: Decimal
    income: Decimal
    net: Decimal
    categories: list[CategoryAmountOut]
    booked: int
    sorted: int
    unsorted: int
    unsorted_out_total: Decimal
    pending_count: int
    pending_total: Decimal
    other_currency: int


class YearMonthOut(BaseModel):
    month: str
    source: Literal["live", "imported", "empty"]
    spent: Decimal
    income: Decimal
    net: Decimal
    categories: list[CategoryAmountOut]
    sorted_count: int
    # Every stored transaction booked in the month: what importing it would delete.
    transaction_count: int = 0
    unsorted_out_total: Decimal


class YearOut(BaseModel):
    year: int
    currency: str
    months: list[YearMonthOut]


class ImportHeaderOut(BaseModel):
    """A column as the person sees it (its letter; a row number when months go down)."""

    index: int
    text: str


class ImportLineOut(BaseModel):
    label: str
    values: dict[str, Decimal]
    # The row's other cells, as written, to show the sheet as it is.
    texts: dict[str, str]
    formula_cells: list[str]
    unreadable_cells: list[str]
    suggested_category_id: uuid.UUID | None


class ImportSheetOut(BaseModel):
    name: str
    orientation: Literal["columns", "rows"]
    headers: list[ImportHeaderOut]
    lines: list[ImportLineOut]
    warnings: list[str]


class ImportPreviewOut(BaseModel):
    kind: Literal["xlsx", "csv"]
    delimiter: str | None
    decimal_separator: Literal[",", "."]
    sheets: list[ImportSheetOut]


class ImportLineIn(BaseModel):
    sheet: str = Field(min_length=1, max_length=100)
    label: str = Field(min_length=1, max_length=200)
    category_id: uuid.UUID
    values: dict[int, Annotated[Decimal, exact(2)]]

    @model_validator(mode="after")
    def _values(self) -> ImportLineIn:
        for month, value in self.values.items():
            if not 1 <= month <= 12:
                raise ValueError("Months are 1 to 12")
            if not value.is_finite() or abs(value) >= MAX_ENTRY_AMOUNT:
                raise ValueError("Amount out of range")
            if value != value.quantize(Decimal("0.01")):
                raise ValueError("Amounts have at most two decimal places")
        return self


class ImportIn(BaseModel):
    file_name: str = Field(min_length=1, max_length=255)
    year: int = Field(ge=2000, le=2100)
    months: list[int] = Field(min_length=1, max_length=12)
    lines: list[ImportLineIn] = Field(min_length=1, max_length=1200)

    @model_validator(mode="after")
    def _months(self) -> ImportIn:
        if len(set(self.months)) != len(self.months) or not all(1 <= m <= 12 for m in self.months):
            raise ValueError("Months are distinct numbers from 1 to 12")
        return self


class ImportOut(BaseModel):
    """What an import did: the months it wrote, and how many bank transactions it replaced."""

    year: int
    months: list[int]
    deleted: int


class WebResultOut(BaseModel):
    title: str
    # Always http(s): anything else is dropped before it can become a link.
    url: str
    snippet: str


class WebSearchOut(BaseModel):
    # The cleaned text that was sent (normalise.search_text).
    query: str
    results: list[WebResultOut]
