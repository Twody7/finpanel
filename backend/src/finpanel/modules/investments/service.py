"""What the investments API serves: the overview, the listing search, adding an instrument,
the ledger's entries, and choosing another market for a holding.

Investments means the holdings only. Broker cash is a balance (the Accounts tab's), never in
the worth, the split or the variation. A stale price still counts and is flagged, and a listing
never priced is left out and counted. A child's units and accounts appear only in that child's
own overview, never in the household's.
"""

from __future__ import annotations

import base64
import logging
import uuid
from collections import defaultdict
from datetime import UTC, date, datetime, timedelta
from decimal import Decimal
from typing import Any

from sqlalchemy import delete, func, or_, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from finpanel.core.audit import record as audit
from finpanel.core.errors import BadGateway, BadRequest, Conflict, NotFound
from finpanel.modules.banking import service as banking
from finpanel.modules.household import service as household_service
from finpanel.modules.investments import (
    fx,
    instruments,
    jobs,
    ledger,
    prices,
    sectors,
    valuation,
)
from finpanel.modules.investments.errors import RefreshTooSoon
from finpanel.modules.investments.logos import service as logos
from finpanel.modules.investments.models import (
    ExchangeConnection,
    Holding,
    Instrument,
    InvestmentMonthClose,
    LedgerEntry,
    ValuationSnapshot,
)
from finpanel.modules.investments.pricing import service as pricing_service
from finpanel.modules.investments.pricing.exchanges import exchange_name
from finpanel.modules.investments.pricing.provider import Listing, PriceError, PriceRateLimited
from finpanel.modules.investments.schemas import (
    AccountValueOut,
    CashMoveOut,
    CashOut,
    ChangeOut,
    ChildUnitsAfterOut,
    ChildUnitsOut,
    DeletedEntry,
    DeletedEntryOut,
    EntryIn,
    EntryOut,
    EntryPreviewOut,
    ExchangeOut,
    GroupOut,
    InstrumentOut,
    LineAccountOut,
    LineOut,
    ListingOut,
    OverviewOut,
    OwnedAccountOut,
    OwnerUnitsOut,
    PreviewCashOut,
    PriceOut,
    RecentEntriesOut,
    RecentEntryOut,
    RecordOut,
    SectorSliceOut,
    SplitOut,
    UpcomingOut,
)
from finpanel.modules.jobs import service as jobs_service
from finpanel.modules.jobs.schemas import JobRunOut
from finpanel.modules.settings.service import SettingsService

log = logging.getLogger("finpanel.investments")

# GET /investments/search, per client (main.py): each search asks Yahoo and CoinGecko.
SEARCH_RATE_PER_MINUTE = 60
# Groups and the split, in this order.
KINDS = ("etf", "stock", "fund", "crypto", "other")
MONEY = Decimal("0.0001")
PERCENT = Decimal("0.01")
# Units and prices are stored as Numeric(28, 10), fees as money.
UNITS = Decimal("1e-10")
MAX_PRICE = Decimal("1e18")
MAX_FEES = Decimal("1e14")
ZERO = Decimal(0)
INSTRUMENT_NOT_FOUND = "Instrument not found"


def today() -> date:
    """The UTC day other modules (net worth) judge "not in the future" by: `valuation.today`,
    called each time so a test patching it there takes effect."""
    return valuation.today()


async def rate(session: AsyncSession, day: date, from_ccy: str, to_ccy: str) -> Decimal | None:
    """`fx.rate`, for net worth: how many `to_ccy` one `from_ccy` buys on `day`, or None."""
    return await fx.rate(session, day, from_ccy, to_ccy)


async def household_value(
    session: AsyncSession, household_id: uuid.UUID, day: date, *, live: bool
) -> Decimal:
    """What the household's own holdings were worth at the end of `day`, in its base currency
    (no child's): the overview's worth."""
    return (await valuation.value_on(session, household_id, None, day, live=live)).value


async def month_close_values(
    session: AsyncSession, household_id: uuid.UUID
) -> dict[date, tuple[Decimal, str]]:
    """The investments value frozen at each month close, by the month's first day."""
    rows = await session.execute(
        select(
            InvestmentMonthClose.month, InvestmentMonthClose.value, InvestmentMonthClose.currency
        ).where(InvestmentMonthClose.household_id == household_id)
    )
    return {month: (value, currency) for month, value, currency in rows.tuples()}


async def first_snapshot_day(session: AsyncSession, household_id: uuid.UUID) -> date | None:
    """The first day the household's own investments were worth something (a child's never
    counts). The backfill values every day back to 31 December, at zero before anything was
    held: those days are no start, or net worth's history would open on months of nothing."""
    first: date | None = await session.scalar(
        select(func.min(ValuationSnapshot.day)).where(
            ValuationSnapshot.household_id == household_id,
            ValuationSnapshot.owner_child_id.is_(None),
            ValuationSnapshot.value > 0,
        )
    )
    return first


def now() -> datetime:
    """When staleness is judged from. Tests patch this."""
    return datetime.now(UTC)


# Refresh prices (Ruling 52): one forced run per household in this long, from its start. The
# sources are rate-limited (Alpha Vantage: 25 requests a day), so a click can't spend them.
REFRESH_COOLDOWN = timedelta(minutes=5)


async def next_refresh_allowed_at(
    session: AsyncSession, household_id: uuid.UUID, at: datetime
) -> datetime | None:
    """When Refresh prices may queue a run again: five minutes after the household's last
    forced run started (queued and not started yet: after it was queued). None when it may
    now. The hourly run never counts."""
    last = await jobs_service.latest_run_by(
        session, jobs.JOB_NAME, "household_id", str(household_id)
    )
    if last is None:
        return None
    allowed = (last.started_at or last.created_at) + REFRESH_COOLDOWN
    return allowed if allowed > at else None


async def refresh_prices_now(session: AsyncSession, household_id: uuid.UUID) -> JobRunOut:
    """Queue the household's forced price refresh, or hand back the one already queued or
    running, so a second click (another tab, a reload) follows it. Outside that, at most one
    every five minutes (`RefreshTooSoon`). Two requests at once queue nothing twice: the
    second waits for the first's commit (a transaction lock per household). Flushes; the
    caller commits."""
    return await _queue_refresh(session, household_id, cooldown=True)


async def queue_price_refresh(session: AsyncSession, household_id: uuid.UUID) -> JobRunOut:
    """Queue the household's forced price refresh after an import (Ruling 75), or hand back the
    one already queued or running, for the page to follow. Not held back by Refresh prices'
    five minutes, though it starts them. Flushes; the caller commits."""
    return await _queue_refresh(session, household_id, cooldown=False)


async def _queue_refresh(
    session: AsyncSession, household_id: uuid.UUID, *, cooldown: bool
) -> JobRunOut:
    await session.execute(
        select(func.pg_advisory_xact_lock(func.hashtext(f"investments.refresh:{household_id}")))
    )
    key = str(household_id)
    run = (await jobs_service.active_runs_by(session, jobs.JOB_NAME, "household_id")).get(key)
    if run is None:
        at = now()
        allowed = await next_refresh_allowed_at(session, household_id, at) if cooldown else None
        if allowed is not None:
            raise RefreshTooSoon(allowed, at)
        run = await jobs_service.enqueue(
            session, jobs.JOB_NAME, {"household_id": key, "force": True}
        )
    return jobs_service.run_out(run)


def _money(amount: Decimal) -> Decimal:
    return amount.quantize(MONEY)


async def _instrument(
    session: AsyncSession, household_id: uuid.UUID, instrument_id: uuid.UUID
) -> Instrument:
    instrument = await session.get(Instrument, instrument_id)
    if instrument is None or instrument.household_id != household_id:
        raise NotFound(INSTRUMENT_NOT_FOUND)
    return instrument


async def _check_owner(
    session: AsyncSession, household_id: uuid.UUID, owner: uuid.UUID | None
) -> None:
    if owner is not None and owner not in await household_service.child_ids(session, household_id):
        raise NotFound("Child not found")


def instrument_out(instrument: Instrument, *, has_logo: bool) -> InstrumentOut:
    return InstrumentOut(
        id=instrument.id,
        kind=instrument.kind,
        name=instrument.name,
        symbol=instrument.symbol,
        exchange=instrument.exchange,
        exchange_name=exchange_name(instrument.exchange),
        currency=instrument.currency,
        isin=instrument.isin,
        coingecko_id=instrument.coingecko_id,
        has_logo=has_logo,
    )


def _entry_out(
    row: LedgerEntry, account_id: uuid.UUID, account_name: str, instrument_id: uuid.UUID
) -> EntryOut:
    return EntryOut(
        id=row.id,
        holding_id=row.holding_id,
        account_id=account_id,
        account_name=account_name,
        instrument_id=instrument_id,
        owner_child_id=row.owner_child_id,
        day=row.day,
        type=row.type,
        units=row.units,
        price=row.price,
        fees=row.fees,
        cash_amount=row.cash_amount,
        cash_currency=row.cash_currency,
        source=row.source,
        note=row.note,
        created_at=row.created_at,
    )


# The overview


def _change(change: valuation.Change | None) -> ChangeOut | None:
    if change is None:
        return None
    return ChangeOut(
        base_day=change.base_day,
        change=_money(change.change),
        pct=change.pct,
        added=_money(change.added),
        left_out=change.left_out,
    )


def _line_order(line: LineOut) -> tuple[bool, bool, Decimal, str]:
    # By value, highest first; never-priced lines, then sold-out ones, last.
    return (
        line.sold_out,
        line.value is None,
        -(line.value or ZERO),
        line.instrument.name.lower(),
    )


async def overview(
    session: AsyncSession,
    settings: SettingsService,
    household_id: uuid.UUID,
    owner: uuid.UUID | None,
) -> OverviewOut:
    """The owner's holdings today (`owner` None: the household's), grouped by kind, split by
    kind and (unless `investments.fetch_sectors` is off) by sector."""
    await _check_owner(session, household_id, owner)
    today = valuation.today()
    at = now()
    # A missed market slot is made up by the next hourly run (`jobs.market_behind`).
    behind = await jobs.market_behind(session, household_id, at)
    found = await valuation.positions(session, household_id, owner, today)
    variation = await valuation.variation(session, household_id, owner, today)
    accounts = {
        row.account.id: row
        for row in await banking.list_accounts(session, household_id, include_archived=True)
    }
    held = (
        await session.execute(
            select(Instrument).where(Instrument.id.in_([p.instrument_id for p in found.lines]))
        )
    ).scalars()
    by_id = {i.id: i for i in held}
    with_logo = await logos.kept(session, list(by_id))

    latest = {p.instrument_id: p.price for p in found.lines if p.price is not None}
    # A line held no more shows no day move: its rows are not read for one.
    before = await prices.days_before(
        session,
        {p.instrument_id: p.price for p in found.lines if p.price is not None and not p.sold_out},
    )
    rates: dict[str, Decimal | None] = {}
    for currency in {row.currency for row in latest.values()}:
        rates[currency] = await fx.rate(session, today, currency, found.total.currency)

    lines: dict[str, list[LineOut]] = defaultdict(list)
    per_account: dict[uuid.UUID, Decimal] = defaultdict(Decimal)
    stale = 0
    as_of: datetime | None = None
    for position in found.lines:
        price: PriceOut | None = None
        if position.price is not None:
            is_stale = prices.is_stale(position.kind, position.price.as_of, at)
            if not position.sold_out:
                # A line held no more says nothing of how fresh the page's prices are.
                stale += is_stale
                as_of = max(as_of, position.price.as_of) if as_of else position.price.as_of
            price = PriceOut(
                amount=position.price.price,
                currency=position.price.currency,
                as_of=position.price.as_of,
                day=position.price.day,
                is_close=position.price.is_close,
                stale=is_stale,
                day_change_pct=prices.day_move(position.price, before.get(position.instrument_id)),
                base_amount=(
                    None
                    if (rate := rates[position.price.currency]) is None
                    else (position.price.price * rate).quantize(UNITS)
                ),
            )
        line_accounts: list[LineAccountOut] = []
        for h in position.holdings:
            account = accounts[h.scope.account_id].account
            if not position.sold_out:
                per_account[account.id] += h.value or ZERO
            line_accounts.append(
                LineAccountOut(
                    account_id=account.id,
                    display_name=account.display_name,
                    units=h.units.quantize(UNITS),
                    by_hand=(
                        h.scope.source == "manual"
                        and account.kind != "exchange"
                        and account.archived_at is None
                    ),
                )
            )
        line_accounts.sort(key=lambda a: (a.display_name.lower(), str(a.account_id)))
        lines[position.kind].append(
            LineOut(
                instrument=instrument_out(
                    by_id[position.instrument_id],
                    has_logo=position.instrument_id in with_logo,
                ),
                units=position.units.quantize(UNITS),
                price=price,
                value=None if position.value is None else _money(position.value),
                accounts=line_accounts,
                # A sold-out line offers History only: buying it again is Trade. A coin held at
                # Kraken alone can be bought into another account (never Kraken's), unless no
                # price source knows it.
                can_buy_more=not position.sold_out
                and (
                    any(a.by_hand for a in line_accounts)
                    or (
                        position.kind != "other"
                        and any(h.scope.source == "exchange" for h in position.holdings)
                    )
                ),
                next_price_at=(
                    jobs.next_refresh_at(position.kind, at, behind=behind)
                    if position.price is None and not position.sold_out
                    else None
                ),
                sold_out=position.sold_out,
                upcoming=(
                    None
                    if position.upcoming is None
                    else UpcomingOut(
                        units=position.upcoming.units.quantize(UNITS), day=position.upcoming.day
                    )
                ),
            )
        )

    total = found.total
    worth = _money(total.value)
    split = [
        SplitOut(
            kind=kind,
            value=_money(total.by_kind[kind]),
            pct=None if worth == 0 else (total.by_kind[kind] * 100 / worth).quantize(PERCENT),
        )
        for kind in KINDS
        if kind in total.by_kind
    ]
    by_sector: list[SectorSliceOut] = []
    sectors_pending = False
    if await sectors.enabled(settings):
        valued = [
            sectors.Valued(p.instrument_id, p.kind, p.value)
            for p in found.lines
            if p.value is not None and not p.sold_out
        ]
        held_ids = [v.instrument_id for v in valued]
        weights = await sectors.kept(session, held_ids)
        by_sector = [
            SectorSliceOut(
                sector=s.sector,
                value=s.value,
                pct=s.pct,
                instrument_ids=s.instrument_ids,
            )
            for s in sectors.split(valued, weights, worth)
        ]
        sectors_pending = await sectors.pending(session, held_ids, weights)
    groups = [
        GroupOut(
            kind=kind,
            value=_money(total.by_kind.get(kind, ZERO)),
            lines=sorted(lines[kind], key=_line_order),
        )
        for kind in KINDS
        if lines.get(kind)
    ]
    open_accounts = [
        row
        for row in accounts.values()
        if row.account.archived_at is None and row.account.owner_child_id == owner
    ]
    owned = [
        OwnedAccountOut(
            account_id=row.account.id,
            display_name=row.account.display_name,
            cash=(
                None
                if row.balance is None
                else CashOut(amount=row.balance.amount, currency=row.balance.currency)
            ),
            holdings_value=_money(per_account.get(row.account.id, ZERO)),
        )
        for row in open_accounts
        if owner is not None
    ]
    # Each stored key, and when its account's failed sync is tried again (if it is).
    keys = await session.execute(
        select(ExchangeConnection.account_id, ExchangeConnection.retry_at).where(
            ExchangeConnection.account_id.in_(
                [r.account.id for r in open_accounts if r.account.kind == "exchange"]
            )
        )
    )
    # Not dict(keys): a result has `keys()` (its columns), so dict() would read it as a mapping.
    connected = {account_id: retry_at for account_id, retry_at in keys.tuples()}
    exchanges = [
        ExchangeOut(
            account_id=row.account.id,
            display_name=row.account.display_name,
            last_synced_at=row.account.last_synced_at,
            last_sync_status=row.account.last_sync_status,
            connected=row.account.id in connected,
            retry_at=connected.get(row.account.id),
        )
        for row in open_accounts
        if row.account.kind == "exchange"
    ]
    return OverviewOut(
        currency=total.currency,
        prices_as_of=as_of,
        stale=stale,
        unpriced=sum(1 for p in found.lines if p.value is None),
        worth=worth,
        last_30_days=_change(variation.last_30_days),
        since_year=_change(variation.since_year),
        split=split,
        by_sector=by_sector,
        sectors_pending=sectors_pending,
        groups=groups,
        owned_accounts=owned,
        accounts=[
            AccountValueOut(account_id=account_id, value=_money(value))
            for account_id, value in per_account.items()
        ],
        exchanges=exchanges,
        next_refresh_allowed_at=await next_refresh_allowed_at(session, household_id, at),
    )


# Search and instruments


def listing_out(listing: Listing) -> ListingOut:
    return ListingOut(
        kind=listing.kind,
        name=listing.name,
        symbol=listing.symbol,
        exchange=listing.exchange,
        exchange_name=exchange_name(listing.exchange),
        currency=listing.currency,
        isin=listing.isin,
        yahoo_symbol=listing.yahoo_symbol,
        av_symbol=listing.av_symbol,
        coingecko_id=listing.coingecko_id,
    )


async def search(
    session: AsyncSession, settings: SettingsService, query: str, *, coins: bool = True
) -> list[ListingOut]:
    """Listings matching a name, ticker or ISIN; coins in the household's currency. Without
    `coins`, exchange listings only, and CoinGecko isn't asked (the import's review)."""
    currency = (await household_service.require_household(session)).base_currency
    async with await pricing_service.FACTORY(settings) as pricing:
        try:
            found = await pricing.search(query, crypto_currency=currency, coins=coins)
        except PriceRateLimited:
            raise BadGateway("The price sources are busy: try again in a minute") from None
        except PriceError:
            raise BadGateway("The price sources aren't answering: try again in a minute") from None
    return [listing_out(listing) for listing in found]


async def add_instrument(
    session: AsyncSession, household_id: uuid.UUID, listing: Listing
) -> Instrument:
    """The household's instrument for this listing, created on first use. Flushes; the caller
    commits before pricing it (`price_now`), so no lock waits on a price source."""
    return await instruments.get_or_create_instrument(session, household_id, listing)


async def price_now(
    session: AsyncSession,
    settings: SettingsService,
    household_id: uuid.UUID,
    instrument_id: uuid.UUID,
) -> None:
    """Ask for the instrument's latest price at once. A source that can't answer leaves it
    unpriced until the next scheduled refresh, and never fails the caller. Commits."""
    try:
        async with await pricing_service.FACTORY(settings) as pricing:
            # The Alpha Vantage budget is written on this session: committed before the request.
            pricing.after_budget_write = session.commit
            result = await prices.refresh(
                session, pricing, household_id, instrument_ids=[instrument_id]
            )
    except PriceError as exc:
        log.info(
            "price on add unavailable",
            extra={"instrument_id": str(instrument_id), "error": type(exc).__name__},
        )
        await session.rollback()
        return
    if result.failed:
        log.info("price on add unavailable", extra={"instrument_id": str(instrument_id)})
    await session.commit()


async def queue_logo(
    session: AsyncSession,
    settings: SettingsService,
    household_id: uuid.UUID,
    instrument_id: uuid.UUID,
) -> bool:
    """Queue a listing's logo fetch once it is added; whether one is kept already
    (`logos.queue_fetch`: no source is asked here). Flushes; the caller commits."""
    return await logos.queue_fetch(session, settings, household_id, instrument_id)


async def queue_sectors(
    session: AsyncSession,
    settings: SettingsService,
    household_id: uuid.UUID,
    instrument_id: uuid.UUID,
) -> None:
    """Queue a listing's sector lookup once it is added or relisted (`sectors.queue_fetch`:
    Yahoo isn't asked here). Flushes; the caller commits."""
    await sectors.queue_fetch(session, settings, household_id, instrument_id)


async def logo(
    session: AsyncSession, household_id: uuid.UUID, instrument_id: uuid.UUID
) -> logos.Stored:
    """The listing's kept logo; not found when there is none or the listing isn't this
    household's (the same answer: it proves nothing)."""
    found = await logos.stored(session, household_id, instrument_id)
    if found is None:
        raise NotFound("No logo")
    return found


# Entries


async def carries_broker_cash(
    session: AsyncSession, account_id: uuid.UUID, household_id: uuid.UUID
) -> bool:
    """Whether an account is cash at a broker or an exchange: a manual account whose kind says
    so (`ledger.CASH_KINDS`). The same accounts a priced buy or sale moves the cash of, so a
    wallet or any other manual account, whatever it holds, is never credited on its own."""
    account = await banking.get_account(session, account_id, household_id)
    return account.kind == "manual" and account.manual_kind in ledger.CASH_KINDS


async def deletion_counts(
    session: AsyncSession, household_id: uuid.UUID, account_id: uuid.UUID
) -> list[tuple[str, int]]:
    """What deleting an account takes from investments (the rows cascade with it): the
    holdings that hold something there, and every buy, sale and unit edit recorded in it."""
    in_account = (
        select(Holding.id)
        .join(Instrument, Instrument.id == Holding.instrument_id)
        .where(Holding.account_id == account_id, Instrument.household_id == household_id)
    )
    held = (
        select(LedgerEntry.holding_id)
        .where(LedgerEntry.holding_id.in_(in_account))
        .group_by(LedgerEntry.holding_id)
        .having(func.sum(LedgerEntry.units) != 0)
        .subquery()
    )
    holdings = (await session.execute(select(func.count()).select_from(held))).scalar_one()
    entries = (
        await session.execute(select(func.count()).where(LedgerEntry.holding_id.in_(in_account)))
    ).scalar_one()
    return [("holdings", int(holdings)), ("investment_entries", int(entries))]


async def before_account_deleted(
    session: AsyncSession, household_id: uuid.UUID, account_id: uuid.UUID
) -> None:
    """The account's entries are about to go with it: the snapshots are recomputed from its
    first one, so its removal never reads as the market's doing, and the closed months from
    then on are frozen again without it."""
    earliest = (
        await session.execute(
            select(func.min(LedgerEntry.day))
            .join(Holding, Holding.id == LedgerEntry.holding_id)
            .where(Holding.account_id == account_id)
        )
    ).scalar_one()
    if earliest is not None:
        await valuation.queue_recompute(session, household_id, earliest)


# Children


IN_ANOTHER_NAME = "{name} has units here: it can belong only to {name} or the household."


async def child_counts(
    session: AsyncSession, household_id: uuid.UUID, child_id: uuid.UUID
) -> list[tuple[str, int]]:
    """The holdings where a child's own entries leave them units, in the household's accounts
    (`child_dependents`). What sits in an account in their name is counted with the account."""
    household_accounts = [
        account_id
        for account_id, owner in (await banking.account_owners(session, household_id)).items()
        if owner is None
    ]
    if not household_accounts:
        return [("holdings", 0)]
    held = (
        select(LedgerEntry.holding_id)
        .join(Holding, Holding.id == LedgerEntry.holding_id)
        .join(Instrument, Instrument.id == Holding.instrument_id)
        .where(
            Instrument.household_id == household_id,
            Holding.account_id.in_(household_accounts),
            LedgerEntry.owner_child_id == child_id,
        )
        .group_by(LedgerEntry.holding_id)
        .having(func.sum(LedgerEntry.units) != 0)
        .subquery()
    )
    count = (await session.execute(select(func.count()).select_from(held))).scalar_one()
    return [("holdings", int(count))]


async def _first_day(session: AsyncSession, *where: Any) -> date | None:
    day: date | None = (
        await session.execute(
            select(func.min(LedgerEntry.day))
            .join(Holding, Holding.id == LedgerEntry.holding_id)
            .where(*where)
        )
    ).scalar_one()
    return day


async def before_owner_changed(
    session: AsyncSession,
    household_id: uuid.UUID,
    account_id: uuid.UUID,
    new_owner: uuid.UUID | None,
) -> None:
    """An account is about to be put in a child's name, or back in the household's. Refused
    while another child holds units there: everything in a child's account is theirs. The
    snapshots are recomputed from the account's first entry, as its holdings change hands;
    closed months keep their frozen figure (Ruling 56)."""
    if new_owner is not None:
        other = (
            await session.execute(
                select(LedgerEntry.owner_child_id)
                .join(Holding, Holding.id == LedgerEntry.holding_id)
                .where(
                    Holding.account_id == account_id,
                    LedgerEntry.owner_child_id.is_not(None),
                    LedgerEntry.owner_child_id != new_owner,
                )
                .group_by(LedgerEntry.holding_id, LedgerEntry.owner_child_id)
                .having(func.sum(LedgerEntry.units) != 0)
                .limit(1)
            )
        ).scalar_one_or_none()
        if other is not None:
            child = await household_service.get_child(session, household_id, other)
            raise Conflict(IN_ANOTHER_NAME.format(name=child.name))
    earliest = await _first_day(session, Holding.account_id == account_id)
    if earliest is not None:
        await valuation.queue_recompute(session, household_id, earliest, refreeze=False)


async def before_child_removed(
    session: AsyncSession, household_id: uuid.UUID, child_id: uuid.UUID
) -> None:
    """A child is about to be removed: their entries and accounts become the household's, so
    the snapshots are recomputed from the first of them; closed months keep their frozen
    figure (Ruling 56)."""
    theirs = [
        account_id
        for account_id, owner in (await banking.account_owners(session, household_id)).items()
        if owner == child_id
    ]
    earliest = await _first_day(
        session,
        or_(LedgerEntry.owner_child_id == child_id, Holding.account_id.in_(theirs)),
    )
    if earliest is not None:
        await valuation.queue_recompute(session, household_id, earliest, refreeze=False)


async def freeze_month(session: AsyncSession, household_id: uuid.UUID, month: date) -> None:
    """Keep the household's investments value on a month's last day as it is closed (the
    plan's month close): `valuation.freeze_month`."""
    await valuation.freeze_month(session, household_id, month)


async def has_entries(session: AsyncSession, household_id: uuid.UUID) -> bool:
    found = await session.execute(
        select(LedgerEntry.id)
        .join(Holding, Holding.id == LedgerEntry.holding_id)
        .join(Instrument, Instrument.id == Holding.instrument_id)
        .where(Instrument.household_id == household_id)
        .limit(1)
    )
    return found.first() is not None


async def _account_name(
    session: AsyncSession, household_id: uuid.UUID, account_id: uuid.UUID
) -> str:
    return (await banking.get_account(session, account_id, household_id)).display_name


async def preview_entry(
    session: AsyncSession,
    household_id: uuid.UUID,
    entry: EntryIn,
    *,
    rates: ledger.Rates = None,
    children_on: bool = False,
) -> EntryPreviewOut:
    """What `record_entry` would do, refusing what it would refuse; writes nothing."""
    plan = await ledger.preview(session, household_id, entry, rates=rates, children_on=children_on)
    cash = None
    if plan.cash is not None:
        cash = PreviewCashOut(
            account_id=plan.cash.account_id,
            currency=plan.cash.currency,
            before=_money(plan.cash.before),
            after=_money(plan.cash.after),
        )
    return EntryPreviewOut(
        units_after=plan.units_after.normalize(),
        cash=cash,
        converted=plan.converted,
        children_after=[
            ChildUnitsAfterOut(child_id=child_id, units_after=units.normalize())
            for child_id, units in plan.children_after
        ],
    )


async def record_entry(
    session: AsyncSession,
    actor_id: uuid.UUID,
    household_id: uuid.UUID,
    entry: EntryIn,
    *,
    rates: ledger.Rates = None,
    children_on: bool = False,
) -> RecordOut:
    """Record an entry (a buy, a sale or a unit edit). The household's first entry ever queues the
    backfill of the year's snapshots (`investments.snapshot {"backfill": true}`): from then on
    it holds something whose history can be valued."""
    first = not await has_entries(session, household_id)
    result = await ledger.record(
        session, actor_id, household_id, entry, rates=rates, children_on=children_on
    )
    if first:
        await jobs_service.enqueue(session, valuation.JOB_NAME, {"backfill": True})
    name = await _account_name(session, household_id, entry.account_id)
    cash = None
    if result.cash is not None:
        cash = CashMoveOut(
            account_id=result.cash.account_id,
            before=_money(result.cash.balance - result.cash.amount),
            after=_money(result.cash.balance),
        )
    return RecordOut(
        entries=[
            _entry_out(row, entry.account_id, name, entry.instrument_id) for row in result.entries
        ],
        cash=cash,
    )


async def list_entries(
    session: AsyncSession,
    household_id: uuid.UUID,
    instrument_id: uuid.UUID,
    owner: uuid.UUID | None,
) -> list[EntryOut]:
    """The owner's entries in the instrument, across accounts, newest first."""
    await _check_owner(session, household_id, owner)
    instrument = await _instrument(session, household_id, instrument_id)
    scopes = [
        s
        for s in await valuation.scope(session, household_id, owner)
        if s.instrument_id == instrument.id
    ]
    names = await banking.account_names(session, household_id)
    account_of = {s.holding_id: s.account_id for s in scopes}
    return [
        _entry_out(
            row, account_of[row.holding_id], names[account_of[row.holding_id]], instrument.id
        )
        for row in await valuation.owner_entries(session, scopes, owner)
    ]


async def owner_units(
    session: AsyncSession,
    household_id: uuid.UUID,
    instrument_id: uuid.UUID,
    account_id: uuid.UUID,
    *,
    children_on: bool,
) -> OwnerUnitsOut:
    """Who holds what of the instrument in one of the household's own accounts, at the end of
    today (the overview's figure): the household's units and each child's, every child listed
    (none while children's savings is off). Edit units reads it to split a change between
    them. An account in a child's name is all theirs (`IN_NAME`), and an exchange's units are
    its exchange's (`FROM_KRAKEN`); another household's account or instrument is not found."""
    instrument = await _instrument(session, household_id, instrument_id)
    account = await banking.get_account(session, account_id, household_id)
    if account.kind == "exchange":
        raise Conflict(ledger.FROM_KRAKEN)
    if account.owner_child_id is not None:
        await ledger.refuse_in_name(session, household_id, account.owner_child_id)
    rows = await session.execute(
        select(LedgerEntry.owner_child_id, func.sum(LedgerEntry.units))
        .join(Holding, Holding.id == LedgerEntry.holding_id)
        .where(
            Holding.account_id == account.id,
            Holding.instrument_id == instrument.id,
            Holding.exchange_asset.is_(None),
            LedgerEntry.day <= valuation.today(),
        )
        .group_by(LedgerEntry.owner_child_id)
    )
    held = {owner: Decimal(units) for owner, units in rows.tuples()}
    children = await household_service.child_ids(session, household_id) if children_on else []
    return OwnerUnitsOut(
        account_id=account.id,
        household=held.get(None, ZERO).quantize(UNITS),
        children=[
            ChildUnitsOut(child_id=child, units=held.get(child, ZERO).quantize(UNITS))
            for child in children
        ],
    )


RECENT_CURSOR = "That page of history is out of date: reload it"


def _cursor(row: LedgerEntry) -> str:
    raw = f"{row.day.isoformat()}|{row.created_at.isoformat()}|{row.id}"
    return base64.urlsafe_b64encode(raw.encode()).decode().rstrip("=")


def _read_cursor(cursor: str) -> valuation.Cursor:
    try:
        raw = base64.urlsafe_b64decode(cursor + "=" * (-len(cursor) % 4)).decode()
        day, created_at, entry_id = raw.split("|")
        at = datetime.fromisoformat(created_at)
        if at.tzinfo is None:
            raise ValueError("naive")
        return date.fromisoformat(day), at, uuid.UUID(entry_id)
    except ValueError as exc:  # also binascii.Error and UnicodeDecodeError
        raise BadRequest(RECENT_CURSOR) from exc


async def recent_entries(
    session: AsyncSession,
    household_id: uuid.UUID,
    owner: uuid.UUID | None,
    *,
    limit: int,
    before: str | None = None,
) -> RecentEntriesOut:
    """The owner's buys and sales across every instrument, newest first, by pages: the same
    entries the lines' History lists (an archived account's and a sold-out holding's
    included), with each one's instrument."""
    await _check_owner(session, household_id, owner)
    after = None if before is None else _read_cursor(before)
    scopes = await valuation.scope(session, household_id, owner)
    rows = await valuation.recent_trades(session, scopes, owner, limit=limit + 1, before=after)
    page, more = rows[:limit], len(rows) > limit
    by_holding = {s.holding_id: s for s in scopes}
    instrument_ids = sorted({by_holding[r.holding_id].instrument_id for r in page})
    found = (
        await session.execute(select(Instrument).where(Instrument.id.in_(instrument_ids)))
        if instrument_ids
        else None
    )
    by_id = {i.id: i for i in found.scalars()} if found is not None else {}
    with_logo = await logos.kept(session, instrument_ids)
    names = await banking.account_names(session, household_id)
    items = []
    for row in page:
        holding = by_holding[row.holding_id]
        out = _entry_out(row, holding.account_id, names[holding.account_id], holding.instrument_id)
        instrument = instrument_out(
            by_id[holding.instrument_id], has_logo=holding.instrument_id in with_logo
        )
        items.append(RecentEntryOut(**out.model_dump(), instrument=instrument))
    return RecentEntriesOut(items=items, next=_cursor(page[-1]) if more else None)


async def delete_entry(
    session: AsyncSession,
    actor_id: uuid.UUID,
    household_id: uuid.UUID,
    entry_id: uuid.UUID,
    owner: uuid.UUID | None = None,
) -> DeletedEntryOut:
    """Delete an entry seen from `owner`'s view (None: the household's)."""
    await _check_owner(session, household_id, owner)
    deleted = await ledger.delete_entry(session, actor_id, household_id, entry_id, owner)
    return DeletedEntryOut(**deleted.model_dump())


async def undo_save(
    session: AsyncSession,
    actor_id: uuid.UUID,
    household_id: uuid.UUID,
    entry_ids: list[uuid.UUID],
    owner: uuid.UUID | None = None,
) -> list[DeletedEntryOut]:
    """Take back a save, every entry it wrote and its cash once (`ledger.undo_save`)."""
    await _check_owner(session, household_id, owner)
    deleted = await ledger.undo_save(session, actor_id, household_id, entry_ids, owner)
    return [DeletedEntryOut(**d.model_dump()) for d in deleted]


async def restore_entry(
    session: AsyncSession,
    actor_id: uuid.UUID,
    household_id: uuid.UUID,
    deleted: DeletedEntry,
    owner: uuid.UUID | None = None,
    *,
    children_on: bool = False,
) -> EntryOut:
    """Undo a delete, from the view it was deleted in."""
    await _check_owner(session, household_id, owner)
    row = await ledger.restore_entry(
        session, actor_id, household_id, deleted, owner, children_on=children_on
    )
    name = await _account_name(session, household_id, deleted.account_id)
    return _entry_out(row, deleted.account_id, name, deleted.instrument_id)


# Choosing another market


NO_RELIST_RATE = (
    "There's no exchange rate from {old} to {new} for some of the entries' dates, so the "
    "prices paid can't be converted: choose a market that trades in {old}"
)


async def _converted_prices(
    session: AsyncSession,
    holding_ids: list[uuid.UUID],
    old: str,
    new: str,
    rates: ledger.Rates,
) -> list[tuple[LedgerEntry, Decimal | None, Decimal | None]]:
    """The moved entries' prices and fees in the new listing's currency, each at its own
    day's rate (prices and fees are in the listing's currency): what was paid stays what was
    paid. Refused, before anything moves, when a rate is missing. When the stored rates stop
    before those days the ECB is asked first, in a session of its own (`ledger.load_rates`)."""
    entries = list(
        (
            await session.execute(
                select(LedgerEntry)
                .where(
                    LedgerEntry.holding_id.in_(holding_ids),
                    (LedgerEntry.price.is_not(None)) | (LedgerEntry.fees.is_not(None)),
                )
                .order_by(LedgerEntry.day)
                .with_for_update()
            )
        ).scalars()
    )
    if not entries:
        return []

    async def factors() -> dict[date, Decimal | None]:
        return {e.day: await fx.rate(session, e.day, old, new) for e in entries}

    found = await factors()
    if any(f is None for f in found.values()):
        answered = True
        if rates is not None and await fx.behind(session, max(e.day for e in entries)):
            answered = await ledger.load_rates(rates)
            found = await factors()
        empty, _ = await fx.missing_currencies(session, (old, new))
        if any(f is None for f in found.values()):
            if not answered:
                raise Conflict(ledger.ECB_DOWN)
            raise Conflict(ledger.NO_RATES if empty else NO_RELIST_RATE.format(old=old, new=new))
    out: list[tuple[LedgerEntry, Decimal | None, Decimal | None]] = []
    for e in entries:
        factor = found[e.day]
        assert factor is not None
        price = None if e.price is None else max((e.price * factor).quantize(UNITS), UNITS)
        fees = None if e.fees is None else (e.fees * factor).quantize(MONEY)
        if (price is not None and price >= MAX_PRICE) or (fees is not None and fees >= MAX_FEES):
            raise BadRequest("Converted, a price paid would be too large to store")
        out.append((e, price, fees))
    return out


async def relist(
    session: AsyncSession,
    actor_id: uuid.UUID,
    household_id: uuid.UUID,
    instrument_id: uuid.UUID,
    listing: Listing,
    *,
    rates: ledger.Rates = None,
) -> Instrument:
    """Move every hand-kept holding of `instrument_id`, with its entries, to the listing's
    instrument (created if needed). A holding meeting a hand-kept one already there in the same
    account becomes one with it. A Kraken holding is never moved or merged: which instrument it
    is follows Kraken's asset code. The old instrument, once nothing holds it, is deleted with
    its prices. The snapshots are queued for a recompute from the earliest entry moved. In
    another currency, each moved entry's price and fees are converted at its day's rate
    (`_converted_prices`). Flushes; the caller commits, then prices the new listing
    (`price_now`)."""
    old = await _instrument(session, household_id, instrument_id)
    moving = list(
        (
            await session.execute(
                select(Holding)
                .where(Holding.instrument_id == old.id, Holding.source == "manual")
                .order_by(Holding.created_at, Holding.id)
                .with_for_update()
            )
        ).scalars()
    )
    # A crypto wallet holds coins only (`ledger.WALLET_COINS_ONLY`): a coin held in one moves
    # onto another coin's listing, never a share's or a fund's.
    if listing.kind != "crypto":
        for holding in moving:
            if banking.is_wallet(
                await banking.get_account(session, holding.account_id, household_id)
            ):
                raise Conflict(ledger.WALLET_COINS_ONLY)
    new = await instruments.get_or_create_instrument(session, household_id, listing)
    if new.id == old.id:
        return new
    earliest = (
        await session.execute(
            select(func.min(LedgerEntry.day)).where(
                LedgerEntry.holding_id.in_([h.id for h in moving])
            )
        )
    ).scalar_one()
    if old.currency != new.currency:
        converted = await _converted_prices(
            session, [h.id for h in moving], old.currency, new.currency, rates
        )
        for entry, price, fees in converted:
            entry.price, entry.fees = price, fees
        await session.flush()
    for holding in moving:
        target = (
            await session.execute(
                select(Holding)
                .where(
                    Holding.account_id == holding.account_id,
                    Holding.instrument_id == new.id,
                    Holding.source == "manual",
                    Holding.exchange_asset.is_(None),
                )
                .with_for_update()
            )
        ).scalar_one_or_none()
        if target is None:
            holding.instrument_id = new.id
            continue
        await _merge(session, holding, target)
    await session.flush()
    await audit(
        session,
        "investments.relisted",
        actor_user_id=actor_id,
        target_type="instrument",
        target_id=str(new.id),
        metadata={"from": str(old.id), "holdings": len(moving)},
    )
    still_held = await session.execute(
        select(Holding.id).where(Holding.instrument_id == old.id).limit(1)
    )
    if still_held.first() is None:
        await session.delete(old)
        await session.flush()
    if earliest is not None:
        await valuation.queue_recompute(session, household_id, earliest)
    return new


async def _merge(session: AsyncSession, holding: Holding, target: Holding) -> None:
    """Move `holding`'s entries into `target`, in the same account, and drop `holding`."""
    theirs = select(LedgerEntry.external_id).where(
        LedgerEntry.holding_id == target.id, LedgerEntry.external_id.is_not(None)
    )
    clash = await session.execute(
        select(LedgerEntry.id)
        .where(LedgerEntry.holding_id == holding.id, LedgerEntry.external_id.in_(theirs))
        .limit(1)
    )
    if clash.first() is not None:
        raise Conflict(
            "That market already holds the same imported entries in this account: delete one "
            "of them first"
        )
    await session.execute(
        update(LedgerEntry)
        .where(LedgerEntry.holding_id == holding.id)
        .values(holding_id=target.id)
        .execution_options(synchronize_session=False)
    )
    await session.execute(delete(Holding).where(Holding.id == holding.id))
    session.expunge(holding)
