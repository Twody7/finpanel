"""Requests and responses of the monthly plan API. Money is a decimal string on the wire."""

from __future__ import annotations

import uuid
from datetime import date, datetime
from decimal import Decimal
from typing import Annotated, Any, Literal

from pydantic import BaseModel, Field, field_validator, model_validator

from finpanel.core.decimals import exact
from finpanel.modules.expenses.schemas import RuleAmount, Schedule
from finpanel.modules.plan.compute import RoundingStep

Role = Literal["everyday", "savings", "investing"]
PlanStatus = Literal["waiting", "ready", "planned", "done", "closed"]
TransferState = Literal["todo", "matched", "manual", "skipped"]
AmountIn = Annotated[Decimal, Field(ge=0, max_digits=18, decimal_places=4), exact(4)]
ShareIn = Annotated[Decimal, Field(ge=0, le=100, max_digits=5, decimal_places=2), exact(2)]
OneOffAmount = Annotated[Decimal, Field(gt=0, max_digits=18, decimal_places=4), exact(4)]


class PlanAccountIn(BaseModel):
    role: Role
    buffer: AmountIn | None = None
    share: ShareIn | None = None
    match_text: str | None = Field(default=None, max_length=140)

    @field_validator("match_text")
    @classmethod
    def _blank_is_none(cls, v: str | None) -> str | None:
        return (v or "").strip() or None

    @model_validator(mode="after")
    def _fields_of_the_role(self) -> PlanAccountIn:
        # A field left out is filled in by `accounts.set_role` from what is stored, so it is
        # not defaulted here; only one that belongs to another role is refused.
        if self.role == "everyday":
            if self.share is not None or self.match_text is not None:
                raise ValueError("An everyday account has a buffer, not a share or match text")
        elif self.buffer is not None:
            raise ValueError("Only an everyday account has a buffer")
        return self


class PlanAccountOut(BaseModel):
    account_id: uuid.UUID
    display_name: str
    kind: Literal["bank", "manual", "exchange"]
    currency: str
    # False in another currency than the household's: such accounts join once FX lands.
    eligible: bool
    balance: Decimal | None
    role: Role | None
    buffer: Decimal | None
    share: Decimal | None
    match_text: str | None


class ExpectationOut(BaseModel):
    rule_id: uuid.UUID
    label: str
    # `label` is the rule's own name; else it is the rule's pattern, and `rule_amount` (when
    # the rule has one) tells it from another rule on that pattern.
    named: bool
    rule_amount: RuleAmount | None
    kind: Literal["income", "bill"]
    # None only for a bill added by hand (`planned`), until it is linked.
    category_id: uuid.UUID | None
    estimate: Decimal
    months: int
    schedule: Schedule
    basis: Literal["average", "last_payment", "entered", "none"]
    planned: bool
    planned_amount: Decimal | None


class PlanSettingsOut(BaseModel):
    currency: str
    accounts: list[PlanAccountOut]
    shares_total: Decimal
    rounding_step: RoundingStep
    expectations: list[ExpectationOut]


class IncomeLineOut(BaseModel):
    rule_id: uuid.UUID
    label: str
    # As on ExpectationOut. Defaults: a plan frozen before these fields reads without them.
    named: bool = False
    rule_amount: RuleAmount | None = None
    category_id: uuid.UUID
    estimate: Decimal
    months: int
    # The person's amount for this month when they set one, else the estimate.
    amount: Decimal
    overridden: bool
    # Live on a confirmed plan too: an income can arrive after Confirm.
    arrived: bool
    arrived_amount: Decimal | None
    # `amount` is inside breakdown.incomes_expected. Frozen with the plan on Confirm.
    counted_as_estimate: bool


class BillLineOut(BaseModel):
    rule_id: uuid.UUID
    label: str
    # As on ExpectationOut. Defaults: a plan frozen before these fields reads without them.
    named: bool = False
    rule_amount: RuleAmount | None = None
    schedule: Schedule = Field(default_factory=Schedule)
    planned: bool = False
    # What the estimate rests on, as on ExpectationOut.
    basis: Literal["average", "last_payment", "entered", "none"] = "average"
    category_id: uuid.UUID | None
    estimate: Decimal
    months: int
    amount: Decimal
    overridden: bool
    included: bool
    paid: bool
    paid_amount: Decimal | None


class OneOffOut(BaseModel):
    id: uuid.UUID
    label: str
    amount: Decimal
    category_id: uuid.UUID | None


class BalanceOut(BaseModel):
    account_id: uuid.UUID
    display_name: str
    balance: Decimal | None
    buffer: Decimal


class BreakdownOut(BaseModel):
    everyday_total: Decimal
    bills_to_come: Decimal
    one_offs_total: Decimal
    buffers_total: Decimal
    incomes_expected: Decimal
    available: Decimal
    short: Decimal
    # What rounding left in everyday.
    remainder: Decimal


class FrozenPlan(BaseModel):
    """The breakdown as it stood on Confirm (monthly_plan.frozen)."""

    incomes: list[IncomeLineOut]
    bills: list[BillLineOut]
    one_offs: list[OneOffOut]
    balances: list[BalanceOut]
    breakdown: BreakdownOut

    @model_validator(mode="before")
    @classmethod
    def _counted_as_estimate(cls, data: Any) -> Any:
        """Plans frozen before `counted_as_estimate` existed: an income was counted when it
        hadn't arrived and the breakdown counted any income at all."""
        if not isinstance(data, dict) or not isinstance(data.get("incomes"), list):
            return data
        breakdown = data.get("breakdown")
        expected = breakdown.get("incomes_expected") if isinstance(breakdown, dict) else None
        counting = expected is not None and Decimal(str(expected)) > 0
        return {
            **data,
            "incomes": [
                {**i, "counted_as_estimate": counting and not i.get("arrived")}
                if isinstance(i, dict) and "counted_as_estimate" not in i
                else i
                for i in data["incomes"]
            ],
        }


class MatchedEntryOut(BaseModel):
    id: uuid.UUID
    account_name: str
    description: str
    amount: Decimal
    effective_date: date


class TransferOut(BaseModel):
    # None until the plan is confirmed: before that the lines are a preview.
    id: uuid.UUID | None
    account_id: uuid.UUID
    display_name: str
    # None when the account no longer has a destination role.
    role: Literal["savings", "investing"] | None
    kind: Literal["bank", "manual", "exchange"]
    share: Decimal
    amount: Decimal
    state: TransferState
    matched: MatchedEntryOut | None
    # Ticked, tracked by hand, and its balance not yet brought up to date.
    can_record_balance: bool


class CategoryChangeOut(BaseModel):
    category_id: uuid.UUID
    before: Decimal
    after: Decimal
    delta: Decimal


class CloseOut(BaseModel):
    # From the first day of the next month.
    closable: bool
    closed_at: datetime | None
    open_unsorted: int
    open_transfers: int
    # The snapshot, once closed.
    spent: Decimal | None
    income: Decimal | None
    net: Decimal | None
    # Live figures against the snapshot, per category, when they differ.
    changes: list[CategoryChangeOut]
    changed: bool


class PlanOut(BaseModel):
    month: str
    status: PlanStatus
    # At least one account has the everyday role.
    configured: bool
    plannable: bool
    currency: str
    rounding_step: RoundingStep
    shares_total: Decimal
    incomes: list[IncomeLineOut]
    bills: list[BillLineOut]
    one_offs: list[OneOffOut]
    balances: list[BalanceOut]
    breakdown: BreakdownOut
    transfers: list[TransferOut]
    can_reopen: bool
    # When the plan was confirmed; None while it isn't (or after a reopen).
    confirmed_at: datetime | None
    # "YYYY-MM" of the month before once it has ended, when it isn't closed and had anything
    # in it.
    previous_open: str | None
    close: CloseOut


class LineIn(BaseModel):
    # None keeps the estimate.
    amount: AmountIn | None = None
    included: bool = True


class OneOffIn(BaseModel):
    label: str = Field(min_length=1, max_length=120)
    amount: OneOffAmount
    category_id: uuid.UUID | None = None

    @model_validator(mode="after")
    def _strip(self) -> OneOffIn:
        self.label = self.label.strip()
        if not self.label:
            raise ValueError("A one-off amount needs a name")
        return self


class OneOffPatch(BaseModel):
    label: str | None = Field(default=None, min_length=1, max_length=120)
    amount: OneOffAmount | None = None
    category_id: uuid.UUID | None = None
    clear_category: bool = False


class ConfirmIn(BaseModel):
    # Set after the person chose "Plan anyway" in the gate dialog.
    acknowledge_open_previous: bool = False


class TransferStateIn(BaseModel):
    state: Literal["todo", "manual", "skipped"]


class PlanCurrentOut(BaseModel):
    month: str
    configured: bool
    status: PlanStatus
    available: Decimal
    short: Decimal
    transfers_done: int
    transfers_total: int
    previous_open: str | None


class EverydayCashOut(BaseModel):
    """What sits in the everyday accounts now, for Home's Cash available."""

    currency: str
    # Everyday accounts in the household's currency, archived ones aside. 0: Home shows nothing.
    accounts: int
    # Those accounts, so Home can say how fresh their balances are.
    account_ids: list[uuid.UUID]
    # Their latest balances; an account with none yet counts as 0.
    total: Decimal
    buffers: Decimal
    # total - buffers; negative when the buffers are more than what is there.
    after_buffers: Decimal
