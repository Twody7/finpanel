"""Net worth's figures: today's, each month end's, and the history. Every name and figure is
invented."""

from __future__ import annotations

import uuid
from datetime import UTC, date, datetime, timedelta
from decimal import Decimal

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from finpanel.modules.banking.models import Account, AccountBalance
from finpanel.modules.household.models import Household, HouseholdChild
from finpanel.modules.investments import service as investments
from finpanel.modules.investments import valuation
from finpanel.modules.investments.models import (
    FxRate,
    Holding,
    Instrument,
    InvestmentMonthClose,
    LedgerEntry,
    Price,
)
from finpanel.modules.networth import figures
from finpanel.modules.networth.figures import LeftOut
from finpanel.modules.networth.models import NetWorthItem, NetWorthValue
from finpanel.modules.plan import closing
from finpanel.modules.plan.context import Ctx
from finpanel.modules.plan.models import MonthClose, MonthCloseBalance

D = Decimal
TODAY = date(2026, 11, 9)
OCTOBER = date(2026, 10, 1)
SEPTEMBER = date(2026, 9, 1)


@pytest.fixture(autouse=True)
def _clock(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(valuation, "today", lambda: TODAY)


def at(day: date, hour: int = 12) -> datetime:
    return datetime(day.year, day.month, day.day, hour, tzinfo=UTC)


# Seeding, shared with the API tests: each works on any session.


async def account(
    db: AsyncSession,
    household: Household,
    name: str,
    *,
    currency: str = "EUR",
    manual_kind: str = "other",
    child: uuid.UUID | None = None,
) -> Account:
    a = Account(
        household_id=household.id,
        kind="manual",
        manual_kind=manual_kind,
        display_name=name,
        currency=currency,
        owner_child_id=child,
    )
    db.add(a)
    await db.flush()
    return a


async def balance(db: AsyncSession, a: Account, amount: str, when: datetime) -> None:
    db.add(
        AccountBalance(
            account_id=a.id,
            amount=D(amount),
            currency=a.currency,
            balance_type="manual",
            reference_date=None,
            source="manual",
            captured_at=when,
        )
    )
    await db.flush()


async def item(
    db: AsyncSession,
    household: Household,
    name: str,
    kind: str,
    values: list[tuple[date, str]],
    *,
    currency: str = "EUR",
    liquid: bool = False,
) -> NetWorthItem:
    i = NetWorthItem(
        household_id=household.id, name=name, kind=kind, currency=currency, liquid=liquid
    )
    db.add(i)
    await db.flush()
    for day, amount in values:
        db.add(NetWorthValue(item_id=i.id, day=day, amount=D(amount)))
    await db.flush()
    return i


async def instrument(db: AsyncSession, household: Household, price: str) -> Instrument:
    """An ETF priced at `price` from 1 August on."""
    i = Instrument(
        household_id=household.id,
        kind="etf",
        name="Example World ETF",
        symbol="EXW",
        exchange="AMS",
        currency="EUR",
    )
    db.add(i)
    await db.flush()
    db.add(
        Price(
            instrument_id=i.id,
            as_of=at(date(2026, 8, 1)),
            day=date(2026, 8, 1),
            price=D(price),
            currency="EUR",
            provider="yahoo",
            is_close=True,
        )
    )
    await db.flush()
    return i


async def units(
    db: AsyncSession, a: Account, i: Instrument, count: str, day: date = date(2026, 8, 5)
) -> None:
    h = Holding(account_id=a.id, instrument_id=i.id, source="manual")
    db.add(h)
    await db.flush()
    db.add(
        LedgerEntry(
            holding_id=h.id,
            owner_child_id=a.owner_child_id,
            day=day,
            type="buy",
            units=D(count),
            source="manual",
        )
    )
    await db.flush()


async def child(db: AsyncSession, household: Household) -> uuid.UUID:
    c = HouseholdChild(household_id=household.id, name="Kiddo")
    db.add(c)
    await db.flush()
    return c.id


async def usd_rate(db: AsyncSession, day: date, per_eur: str) -> None:
    db.add(FxRate(day=day, currency="USD", per_eur=D(per_eur)))
    await db.flush()


async def base_data(db: AsyncSession, household: Household) -> Instrument:
    """€2,000 at the bank, €500 at the broker, €10,000 of an ETF, a €150,000 flat and a
    €20,000 loan."""
    bank = await account(db, household, "Joint current", manual_kind="other")
    await balance(db, bank, "2000", at(date(2026, 11, 1)))
    broker = await account(db, household, "Broker cash", manual_kind="broker_cash")
    await balance(db, broker, "500", at(date(2026, 11, 1)))
    etf = await instrument(db, household, "100")
    await units(db, broker, etf, "100")
    await item(db, household, "Hillside flat", "property", [(date(2020, 3, 1), "150000")])
    await item(db, household, "Bank loan", "loan", [(date(2021, 6, 1), "20000")])
    return etf


def _close_ctx() -> Ctx:
    return Ctx(today=TODAY, currency="EUR", rounding="none")


async def close(db: AsyncSession, household: Household, month: date) -> None:
    await closing.close_month(db, household.id, household.id, month, _close_ctx(), again=False)


# Today


async def test_today_adds_cash_investments_and_items(
    household: Household, db: AsyncSession
) -> None:
    await base_data(db, household)
    f = await figures.today_figures(db, household.id)
    assert (f.day, f.currency, f.closed) == (TODAY, "EUR", False)
    assert f.cash == D("2500")
    assert f.investments == D("10000")
    assert (f.owned_liquid, f.owned_other, f.owed) == (D("0"), D("150000"), D("20000"))
    assert f.liquid == D("12500")
    assert f.total == D("142500")
    assert f.left_out == ()
    assert f.total.as_tuple().exponent == -4


async def test_liquid_item_counts_in_liquid(household: Household, db: AsyncSession) -> None:
    await base_data(db, household)
    await item(
        db, household, "Blue hatchback", "vehicle", [(date(2024, 2, 1), "8000")], liquid=True
    )
    f = await figures.today_figures(db, household.id)
    assert f.owned_liquid == D("8000")
    assert f.liquid == D("20500")
    assert f.total == D("150500")


async def test_children_never_count(household: Household, db: AsyncSession) -> None:
    etf = await base_data(db, household)
    kid = await child(db, household)
    theirs = await account(db, household, "Kiddo savings", child=kid)
    await balance(db, theirs, "900", at(date(2026, 8, 10)))
    their_broker = await account(
        db, household, "Kiddo broker", manual_kind="broker_cash", child=kid
    )
    await units(db, their_broker, etf, "7")
    f = await figures.today_figures(db, household.id)
    assert (f.cash, f.investments, f.total) == (D("2500"), D("10000"), D("142500"))
    # On 31 October the household's own balances were not yet there; the child's was.
    worked_out = await figures.month_end_figures(db, household.id, OCTOBER)
    assert (worked_out.closed, worked_out.cash, worked_out.investments) == (
        False,
        D("0"),
        D("10000"),
    )
    # October's close keeps the child's balance too: net worth leaves it out.
    await close(db, household, OCTOBER)
    frozen = await figures.month_end_figures(db, household.id, OCTOBER)
    assert (frozen.closed, frozen.cash, frozen.investments) == (True, D("0"), D("10000"))


async def test_currency_without_rate_is_left_out(household: Household, db: AsyncSession) -> None:
    await base_data(db, household)
    dollars = await account(db, household, "Travel dollars", currency="USD")
    await balance(db, dollars, "1000", at(date(2026, 11, 2)))
    gold = await item(
        db, household, "Gold coins", "other_asset", [(date(2025, 1, 1), "300")], currency="USD"
    )
    f = await figures.today_figures(db, household.id)
    assert f.cash == D("2500")
    assert f.owned_other == D("150000")
    assert f.left_out == (LeftOut("Travel dollars", "USD"), LeftOut(gold.name, "USD"))

    # A rate five days old still converts: 1.25 dollars a euro, so a dollar is €0.80.
    await usd_rate(db, TODAY - timedelta(days=5), "1.25")
    f = await figures.today_figures(db, household.id)
    assert f.cash == D("3300")
    assert f.owned_other == D("150240")
    assert f.left_out == ()


# Month ends


async def test_month_end_uses_frozen_close_balances(household: Household, db: AsyncSession) -> None:
    joint = await account(db, household, "Joint current")
    await balance(db, joint, "1000", at(date(2026, 10, 20)))
    await close(db, household, OCTOBER)
    # Captured on October's last day, but written after the close: the close keeps €1,000.
    await balance(db, joint, "4000", datetime(2026, 10, 31, 23, tzinfo=UTC))
    f = await figures.month_end_figures(db, household.id, OCTOBER)
    assert (f.day, f.closed, f.cash) == (date(2026, 10, 31), True, D("1000"))
    october = [p for p in await figures.history(db, household.id) if p.day == f.day]
    assert [(p.cash, p.closed) for p in october] == [(D("1000"), True)]


async def test_unclosed_month_is_worked_out(household: Household, db: AsyncSession) -> None:
    joint = await account(db, household, "Joint current")
    await balance(db, joint, "700", at(date(2026, 9, 15)))
    await balance(db, joint, "1000", at(date(2026, 10, 20)))
    f = await figures.month_end_figures(db, household.id, SEPTEMBER)
    assert (f.day, f.closed, f.cash) == (date(2026, 9, 30), False, D("700"))


async def test_closed_month_without_investment_close(
    household: Household, db: AsyncSession
) -> None:
    """A month closed before investments existed has no `investment_month_close` row: its
    holdings are valued for the day instead."""
    broker = await account(db, household, "Broker cash", manual_kind="broker_cash")
    await balance(db, broker, "500", at(date(2026, 9, 10)))
    await units(db, broker, await instrument(db, household, "100"), "100")
    closed = MonthClose(
        household_id=household.id,
        month=SEPTEMBER,
        closed_at=at(date(2026, 10, 2)),
        spent=D("0"),
        income=D("0"),
        net=D("0"),
        currency="EUR",
    )
    db.add(closed)
    await db.flush()
    db.add(
        MonthCloseBalance(
            close_id=closed.id,
            account_id=broker.id,
            amount=D("500"),
            currency="EUR",
            as_of=at(date(2026, 9, 10)),
        )
    )
    await db.flush()
    f = await figures.month_end_figures(db, household.id, SEPTEMBER)
    assert (f.closed, f.cash, f.investments) == (True, D("500"), D("10000"))
    assert f.investments == await investments.household_value(
        db, household.id, date(2026, 9, 30), live=False
    )

    # With a frozen value, that is what counts, converted when it was frozen in another
    # currency (1.5 dollars a euro on the 28th, the newest rate on or before the 30th).
    frozen = InvestmentMonthClose(
        household_id=household.id, month=SEPTEMBER, value=D("9000"), currency="EUR"
    )
    db.add(frozen)
    await db.flush()
    assert (await figures.month_end_figures(db, household.id, SEPTEMBER)).investments == D("9000")
    frozen.currency = "USD"
    await usd_rate(db, date(2026, 9, 28), "1.5")
    assert (await figures.month_end_figures(db, household.id, SEPTEMBER)).investments == D("6000")


async def test_archived_account(household: Household, db: AsyncSession) -> None:
    old = await account(db, household, "Old savings")
    await balance(db, old, "600", at(date(2026, 9, 10)))
    old.archived_at = at(date(2026, 10, 10))
    await db.flush()
    assert (await figures.month_end_figures(db, household.id, SEPTEMBER)).cash == D("600")
    assert (await figures.today_figures(db, household.id)).cash == D("0")


# History and changes


async def test_history_starts_at_first_data(household: Household, db: AsyncSession) -> None:
    joint = await account(db, household, "Joint current")
    await balance(db, joint, "1000", at(date(2026, 8, 20)))
    await item(db, household, "Hillside flat", "property", [(date(2015, 4, 1), "90000")])
    points = await figures.history(db, household.id)
    assert [p.day for p in points] == [
        date(2026, 8, 31),
        date(2026, 9, 30),
        date(2026, 10, 31),
        TODAY,
    ]
    assert [p.closed for p in points] == [False, False, False, False]
    assert all(p.total == D("91000") for p in points)


async def test_history_starts_at_first_snapshot_when_earlier(
    household: Household, db: AsyncSession
) -> None:
    broker = await account(db, household, "Broker cash", manual_kind="broker_cash")
    await units(db, broker, await instrument(db, household, "100"), "100")
    await balance(db, broker, "500", at(date(2026, 10, 3)))
    await valuation.write_snapshots(db, household.id, date(2026, 9, 12), date(2026, 9, 12))
    points = await figures.history(db, household.id)
    assert [p.day for p in points] == [date(2026, 9, 30), date(2026, 10, 31), TODAY]
    assert [p.cash for p in points] == [D("0"), D("500"), D("500")]


async def test_history_skips_the_backfills_zero_snapshots(
    household: Household, db: AsyncSession
) -> None:
    # Bought on 5 August; the backfill values every day from 31 December, zero until then. The
    # chart starts with the first balance or the first day anything was worth something, never
    # with months of the flat alone.
    broker = await account(db, household, "Broker cash", manual_kind="broker_cash")
    await units(db, broker, await instrument(db, household, "100"), "100")
    await balance(db, broker, "500", at(date(2026, 10, 3)))
    await item(db, household, "Hillside flat", "property", [(date(2015, 4, 1), "90000")])
    await valuation.write_snapshots(db, household.id, date(2025, 12, 31), date(2026, 8, 31))
    points = await figures.history(db, household.id)
    assert [p.day for p in points] == [
        date(2026, 8, 31),
        date(2026, 9, 30),
        date(2026, 10, 31),
        TODAY,
    ]


async def test_late_item_changes_past_points(household: Household, db: AsyncSession) -> None:
    joint = await account(db, household, "Joint current")
    await balance(db, joint, "1000", at(date(2026, 8, 20)))
    await balance(db, joint, "1300", at(date(2026, 11, 3)))
    before = await figures.history(db, household.id)
    month_base, _year_base = await figures.change_bases(db, household.id)
    assert month_base is not None
    change = before[-1].total - month_base.total

    await item(db, household, "Blue hatchback", "vehicle", [(date(2018, 5, 1), "6000")])
    after = await figures.history(db, household.id)
    assert [p.day for p in after] == [p.day for p in before]
    assert [a.total - b.total for a, b in zip(after, before, strict=True)] == [D("6000")] * 4
    month_base, _year_base = await figures.change_bases(db, household.id)
    assert month_base is not None
    assert after[-1].total - month_base.total == change == D("300")


async def test_change_bases(household: Household, db: AsyncSession) -> None:
    joint = await account(db, household, "Joint current")
    await balance(db, joint, "1000", at(date(2026, 10, 20)))
    month_base, year_base = await figures.change_bases(db, household.id)
    assert month_base is not None and month_base.day == date(2026, 10, 31)
    # 31 December 2025 is before the first balance.
    assert year_base is None

    await balance(db, joint, "800", at(date(2025, 12, 10)))
    month_base, year_base = await figures.change_bases(db, household.id)
    assert year_base is not None
    assert (year_base.day, year_base.total) == (date(2025, 12, 31), D("800"))


async def test_empty_household(household: Household, db: AsyncSession) -> None:
    assert await figures.history(db, household.id) == []
    assert await figures.change_bases(db, household.id) == (None, None)
    f = await figures.today_figures(db, household.id)
    zero = D("0")
    assert (f.cash, f.investments, f.owned_liquid, f.owned_other, f.owed) == (zero,) * 5
    assert (f.liquid, f.total, f.left_out) == (zero, zero, ())


async def test_items_alone_make_no_history(household: Household, db: AsyncSession) -> None:
    await item(db, household, "Hillside flat", "property", [(date(2020, 3, 1), "150000")])
    assert await figures.history(db, household.id) == []
    assert (await figures.today_figures(db, household.id)).total == D("150000")


async def test_item_counts_its_newest_value_on_the_day(
    household: Household, db: AsyncSession
) -> None:
    joint = await account(db, household, "Joint current")
    await balance(db, joint, "0", at(date(2026, 8, 20)))
    await item(
        db,
        household,
        "Bank loan",
        "loan",
        [(date(2026, 9, 15), "5000"), (date(2026, 10, 31), "4000"), (date(2026, 11, 5), "3500")],
    )
    points = await figures.history(db, household.id)
    assert [(p.day, p.owed) for p in points] == [
        (date(2026, 8, 31), D("0")),
        (date(2026, 9, 30), D("5000")),
        (date(2026, 10, 31), D("4000")),
        (TODAY, D("3500")),
    ]
    assert points[1].total == D("-5000")
