"""A one-time start from a broker's export: the preview the review screen shows, and the commit.

The preview reads the files in memory (they are never kept: Ruling 80 only lets the upload
spill to a temporary file for the request), works out which listing each line is
(`resolve`), and what is already in the chosen account. It writes nothing. The commit writes
everything in the caller's one transaction: the new account when one is asked for (Ruling 82),
the instruments, the lots, the gap against the broker's units (`ledger.record_import`) and the
cash. Then it queues what a first entry would (Ruling 76), the listings' logos and, when it
wrote any entry, one price refresh (Ruling 75): no price or logo source is asked while the
request waits. Only the ECB's rates may be caught up then, as for a priced Trade, when a lot
in another currency is dated after the newest rates kept (`ledger.load_rates`).

Prices: an XTB lot is in its chosen listing's own currency, and a London (.UK) one in pence
when that listing is quoted in pounds (Ruling 86, decided at commit, where the listing is
known); a DEGIRO lot in its line's currency. A lot in another currency than its listing's is
converted at its day's ECB rate, or kept without its price when there is none: never refused.
"""

from __future__ import annotations

import asyncio
import time
import uuid
from collections import defaultdict
from dataclasses import dataclass, field
from datetime import date
from decimal import Decimal

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from finpanel.core.errors import Conflict
from finpanel.modules.banking import service as banking
from finpanel.modules.investments import fx, instruments, ledger, sectors, valuation
from finpanel.modules.investments import service as investments
from finpanel.modules.investments.errors import Unprocessable
from finpanel.modules.investments.importers import degiro, resolve, xtb
from finpanel.modules.investments.importers.statement import (
    MAX_FILE_BYTES,
    Lot,
    Position,
    Statement,
    StatementError,
)
from finpanel.modules.investments.logos import service as logos
from finpanel.modules.investments.models import Holding, Instrument, LedgerEntry
from finpanel.modules.investments.pricing import service as pricing_service
from finpanel.modules.investments.pricing.provider import Listing, in_main_unit
from finpanel.modules.investments.schemas import (
    MAX_IMPORT_LOTS,
    MAX_IMPORT_POSITIONS,
    Broker,
    BrokerImportCommitIn,
    BrokerImportCommitOut,
    BrokerImportLotIn,
    BrokerImportLotOut,
    BrokerImportPositionOut,
    BrokerImportPreviewOut,
    BrokerImportReconciliationOut,
    BrokerImportSkippedOut,
    CashOut,
)
from finpanel.modules.jobs import service as jobs_service
from finpanel.modules.settings.service import SettingsService

# The whole preview, reading and searching: a line not resolved by then is the person's to
# choose. nginx gives the request 60 s.
PREVIEW_BUDGET_S = 30.0
# POST /investments/imports/*, per client (main.py): previews and commits together.
RATE_PER_HOUR = 20
ZERO = Decimal(0)
UNITS = Decimal("1e-10")
MONEY = Decimal("0.0001")
MAX_PRICE = Decimal("1e18")
MAX_FEES = Decimal("1e14")
LABELS: dict[Broker, str] = {"xtb": "XTB's report", "degiro": "DEGIRO's export"}
TOO_LARGE = "{name} is larger than 5 MB"
TOO_MANY_LINES = (
    f"The statement has more than {MAX_IMPORT_POSITIONS} holdings: "
    f"finpanel imports up to {MAX_IMPORT_POSITIONS} at once"
)
TOO_MANY_LOTS = (
    f"The statement has more than {MAX_IMPORT_LOTS:,} lots: "
    f"finpanel imports up to {MAX_IMPORT_LOTS:,} at once"
)
CASH_CURRENCY = "{label} is in {statement} and {account} in {currency}: pick a {statement} account"
# London's lines on XTB: prices in pence when the listing is quoted in pounds (Ruling 86).
PENCE_SUFFIX = ".UK"


# Reading the files


def check_size(data: bytes, name: str = "The file") -> None:
    """Refused before it is parsed: the route reads at most one byte past the limit."""
    if len(data) > MAX_FILE_BYTES:
        raise Unprocessable(TOO_LARGE.format(name=name))


async def read_xtb(data: bytes, file_name: str | None) -> Statement:
    """XTB's report, parsed off the event loop. Its refusal is the person's message."""
    try:
        return await asyncio.to_thread(xtb.parse, data, file_name)
    except StatementError as exc:
        raise Unprocessable(str(exc)) from None


async def read_degiro(portfolio: bytes, transactions: bytes) -> Statement:
    try:
        return await asyncio.to_thread(degiro.parse, portfolio, transactions)
    except StatementError as exc:
        raise Unprocessable(str(exc)) from None


# The preview


def lot_key(position_key: str, external_id: str) -> str:
    return f"{position_key}|{external_id}"


def _plain(value: Decimal) -> Decimal:
    """Units and prices as stored (10 places), without trailing zeros."""
    return value.quantize(UNITS).normalize()


def _lot_price(position: Position, lot: Lot, broker: Broker) -> tuple[Decimal | None, str | None]:
    """The lot's price and its currency (None: the chosen listing's own). XTB's are always the
    listing's, as the broker wrote them: a London line's pence are decided at commit."""
    price = lot.price
    if broker == "xtb" or position.currency is None:
        return price, None
    if price is None:
        return None, in_main_unit(ZERO, position.currency)[1]
    return in_main_unit(price, position.currency)


def _key(listing: Listing) -> tuple[str, str, str, str | None]:
    return (listing.kind, listing.symbol, listing.exchange, listing.coingecko_id)


@dataclass
class _Held:
    """What the account has of one instrument: its entries' days and units (every owner), the
    broker ids among them, and the entries recorded by hand a new lot can adopt (Ruling 91)."""

    entries: list[tuple[date, Decimal]] = field(default_factory=list)
    ids: set[str] = field(default_factory=set)
    by_hand: dict[tuple[date, str, Decimal], int] = field(default_factory=lambda: defaultdict(int))

    def units(self, up_to: date) -> Decimal:
        """At the end of the statement's last day (Ruling 90), as the commit counts them."""
        return sum((units for day, units in self.entries if day <= up_to), ZERO)


async def _held(
    session: AsyncSession, account_id: uuid.UUID, in_name: bool
) -> dict[uuid.UUID, _Held]:
    """What the account holds of each instrument. A new lot is the household's until the
    review says otherwise, so only the household's entries by hand are offered for it to adopt
    (in an account in a child's name, everything is the account's)."""
    out: dict[uuid.UUID, _Held] = defaultdict(_Held)
    rows = await session.execute(
        select(
            Holding.instrument_id,
            LedgerEntry.day,
            LedgerEntry.type,
            LedgerEntry.units,
            LedgerEntry.source,
            LedgerEntry.external_id,
            LedgerEntry.owner_child_id,
        )
        .join(LedgerEntry, LedgerEntry.holding_id == Holding.id)
        .where(Holding.account_id == account_id, Holding.exchange_asset.is_(None))
    )
    for instrument_id, day, type_, units, source, external_id, owner in rows.tuples():
        held = out[instrument_id]
        held.entries.append((day, units))
        if external_id is not None:
            held.ids.add(external_id)
        elif source == "manual" and (in_name or owner is None):
            held.by_hand[(day, type_, units.quantize(UNITS))] += 1
    return out


async def preview(
    session: AsyncSession,
    settings: SettingsService,
    household_id: uuid.UUID,
    statement: Statement,
    *,
    account_id: uuid.UUID | None = None,
    started: float | None = None,
) -> BrokerImportPreviewOut:
    """What the commit would write for this statement, line by line. Writes nothing. `started`
    (`time.monotonic()`) is when the request began, so reading the files counts against the
    budget too."""
    started = time.monotonic() if started is None else started
    if len(statement.positions) > MAX_IMPORT_POSITIONS:
        raise Unprocessable(TOO_MANY_LINES)
    if len(statement.lots) > MAX_IMPORT_LOTS:
        raise Unprocessable(TOO_MANY_LOTS)
    cash_before = None
    in_name = False
    if account_id is not None:
        account = await ledger.import_account(session, household_id, account_id)
        in_name = account.owner is not None
        cash_before = await banking.manual_balance(session, account_id)
    broker: Broker = statement.broker
    local = await resolve.Local.load(session, household_id, account_id)
    lot_ids: dict[str, set[str]] = defaultdict(set)
    for lot in statement.lots:
        lot_ids[lot.position_key].add(lot.external_id)
    held: dict[uuid.UUID, _Held] = {}
    if account_id is not None:
        held = await _held(session, account_id, in_name)
    unknown = any(local.match(p, broker, lot_ids[p.key]) is None for p in statement.positions)
    pricing = await pricing_service.FACTORY(settings) if unknown else None
    # Everything is read: end the (read-only) transaction, so no connection sits idle in one
    # while the sources answer.
    await session.commit()
    budget = PREVIEW_BUDGET_S - (time.monotonic() - started)
    try:
        matches = await resolve.resolve_all(
            local, pricing, statement.positions, statement.lots, broker, budget_s=budget
        )
    finally:
        if pricing is not None:
            await pricing.aclose()

    owned = {_key(instruments.listing_of(i)): i.id for i in local.owned}
    chosen: dict[str, uuid.UUID] = {}
    for position, match in zip(statement.positions, matches, strict=True):
        if match.selected is not None:
            found = owned.get(_key(match.candidates[match.selected]))
            if found is not None:
                chosen[position.key] = found

    by_key = {p.key: p for p in statement.positions}
    lots: list[BrokerImportLotOut] = []
    new_units: dict[str, Decimal] = defaultdict(Decimal)
    # Each entry by hand is adopted by one lot at most, as at commit.
    by_hand = {i: dict(h.by_hand) for i, h in held.items()}
    for lot in statement.lots:
        line = by_key.get(lot.position_key)
        if line is None:
            continue
        price, currency = _lot_price(line, lot, broker)
        if price is not None and _plain(price) <= 0:
            price = None
        instrument = chosen.get(line.key)
        has = held.get(instrument) if instrument is not None else None
        already = has is not None and lot.external_id in has.ids
        if instrument is not None and has is not None and not already:
            pool = by_hand[instrument]
            hand = (lot.day, lot.type, lot.units.quantize(UNITS))
            if pool.get(hand, 0) > 0:
                pool[hand] -= 1
                already = True
        if not already:
            new_units[line.key] += lot.units
        lots.append(
            BrokerImportLotOut(
                key=lot_key(line.key, lot.external_id),
                position_key=line.key,
                external_id=lot.external_id,
                day=lot.day,
                type=lot.type,
                units=_plain(lot.units),
                price=None if price is None else _plain(price),
                currency=currency,
                fees=None if lot.fees is None else lot.fees.quantize(MONEY),
                fees_currency=lot.fees_currency,
                already=already,
            )
        )
    lot_days: dict[str, list[date]] = defaultdict(list)
    for lot in statement.lots:
        lot_days[lot.position_key].append(lot.day)
    positions: list[BrokerImportPositionOut] = []
    reconciliation: list[BrokerImportReconciliationOut] = []
    for position, match in zip(statement.positions, matches, strict=True):
        instrument = chosen.get(position.key)
        has = held.get(instrument) if instrument is not None else None
        # As of the day the commit dates a unit edit (`edit_day`): the statement's last.
        as_of = max([statement.end_day or valuation.today(), *lot_days[position.key]])
        holds = has.units(as_of) if has is not None else ZERO
        positions.append(
            BrokerImportPositionOut(
                key=position.key,
                name=position.name,
                symbol=position.symbol_hint,
                isin=position.isin,
                kind=position.kind_hint,
                units=_plain(position.units),
                currency=position.currency,
                candidates=[investments.listing_out(c) for c in match.candidates],
                selected=match.selected,
                certain=match.certain,
                already_units=_plain(holds),
            )
        )
        lots_units = new_units[position.key]
        reconciliation.append(
            BrokerImportReconciliationOut(
                key=position.key,
                lots_units=_plain(lots_units),
                held_units=_plain(holds),
                statement_units=_plain(position.units),
                gap=_plain(position.units - holds - lots_units),
            )
        )
    return BrokerImportPreviewOut(
        broker=broker,
        account_currency=statement.account_currency,
        cash=statement.cash,
        cash_before=cash_before,
        start_day=statement.start_day,
        end_day=statement.end_day,
        positions=positions,
        lots=lots,
        reconciliation=reconciliation,
        skipped=[
            BrokerImportSkippedOut(name=name, reason=reason) for name, reason in statement.skipped
        ],
    )


# The commit


def _stored_price(value: Decimal) -> Decimal | None:
    """None for a price too large to store: compared first, as quantizing it would overflow."""
    if value >= MAX_PRICE:
        return None
    return max(value.quantize(UNITS), UNITS)


def _stored_fees(value: Decimal) -> Decimal | None:
    if value >= MAX_FEES:
        return None
    return value.quantize(MONEY)


def _in_pence(broker: Broker, key: str, listing_currency: str) -> bool:
    """An XTB London line (its key is XTB's ticker, "VOD.UK") on a listing quoted in pounds:
    XTB writes its prices in pence (Ruling 86). On a listing in another currency (a London
    ETF quoted in dollars) they are that currency's, as on every other market."""
    return broker == "xtb" and key.upper().endswith(PENCE_SUFFIX) and listing_currency == "GBP"


async def _rows(
    session: AsyncSession, body: BrokerImportCommitIn, rates: ledger.Rates
) -> dict[str, list[ledger.ImportRow]]:
    """Each line's lots in its listing's currency: another currency at the lot's day's rate,
    or with no price (and so no fees) when there is none (Ruling 78)."""
    currency_of = {p.key: p.listing.currency for p in body.positions}
    pence = {p.key for p in body.positions if _in_pence(body.broker, p.key, p.listing.currency)}

    def source(lot: BrokerImportLotIn, given: str | None) -> str:
        return given or currency_of[lot.position_key]

    wanted: dict[str, set[str]] = defaultdict(set)
    days: list[date] = []
    for lot in body.lots:
        to = currency_of[lot.position_key]
        for amount, given in ((lot.price, lot.currency), (lot.fees, lot.fees_currency)):
            if amount is not None and source(lot, given) != to:
                wanted[to].add(source(lot, given))
                days.append(lot.day)
    if days and rates is not None and await fx.behind(session, max(days)):
        await ledger.load_rates(rates)
    factors: dict[tuple[date, str, str], Decimal | None] = {}
    for to, currencies in wanted.items():
        found = await fx.rates_between(session, currencies, to, min(days), max(days))
        factors.update({(day, src, to): f for (day, src), f in found.items()})

    def converted(
        amount: Decimal | None, lot: BrokerImportLotIn, given: str | None
    ) -> Decimal | None:
        if amount is None:
            return None
        to = currency_of[lot.position_key]
        src = source(lot, given)
        if src == to:
            return amount
        factor = factors.get((lot.day, src, to))
        return None if factor is None else amount * factor

    out: dict[str, list[ledger.ImportRow]] = defaultdict(list)
    for lot in body.lots:
        price = converted(lot.price, lot, lot.currency)
        fees = converted(lot.fees, lot, lot.fees_currency)
        if lot.position_key in pence:
            price = None if price is None else price / 100
            fees = None if fees is None else fees / 100
        price = None if price is None else _stored_price(price)
        # Fees go with a price, as for an entry recorded by hand.
        fees = None if fees is None or price is None else _stored_fees(fees)
        out[lot.position_key].append(
            ledger.ImportRow(
                external_id=lot.external_id,
                day=lot.day,
                type=lot.type,
                units=lot.units,
                price=price,
                fees=fees,
                owner_child_id=lot.owner_child_id,
            )
        )
    return out


async def commit(
    session: AsyncSession,
    settings: SettingsService,
    actor_id: uuid.UUID,
    household_id: uuid.UUID,
    body: BrokerImportCommitIn,
    *,
    rates: ledger.Rates = None,
    children_on: bool = False,
) -> BrokerImportCommitOut:
    """Save the import, all of it or none: a refusal raises and the caller's transaction is
    rolled back, the new account with it. Flushes; the caller commits."""
    seen: set[tuple[str, str, str, str | None]] = set()
    for position in body.positions:
        listing = position.listing.to_listing()
        if _key(listing) in seen:
            raise Conflict(ledger.TWO_LINES.format(symbol=listing.symbol))
        seen.add(_key(listing))
    if body.account_id is not None:
        target = await ledger.import_account(session, household_id, body.account_id)
        name = (await banking.get_account(session, body.account_id, household_id)).display_name
        currency = target.currency
    else:
        assert body.new_account is not None
        name, currency = body.new_account.display_name, body.new_account.currency
    if body.cash is not None and body.cash.currency != currency:
        raise Conflict(
            CASH_CURRENCY.format(
                label=LABELS[body.broker],
                statement=body.cash.currency,
                account=name,
                currency=currency,
            )
        )
    rows = await _rows(session, body, rates)
    first = not await investments.has_entries(session, household_id)

    if body.new_account is not None:
        account_id = (
            await banking.create_manual_account(
                session,
                household_id=household_id,
                actor_id=actor_id,
                display_name=body.new_account.display_name,
                manual_kind="broker_cash",
                currency=body.new_account.currency,
                amount=ZERO,
            )
        ).id
    else:
        assert body.account_id is not None
        account_id = body.account_id

    today = valuation.today()
    holdings: list[ledger.ImportHolding] = []
    added: list[Instrument] = []
    # One order for every import, so two at once never wait on each other's new instruments
    # the other way round.
    for position in sorted(body.positions, key=lambda p: _key(p.listing.to_listing())):
        instrument = await instruments.get_or_create_instrument(
            session, household_id, position.listing.to_listing()
        )
        added.append(instrument)
        lots = rows.get(position.key, [])
        lot_days = [row.day for row in lots]
        holdings.append(
            ledger.ImportHolding(
                instrument_id=instrument.id,
                symbol=instrument.symbol,
                statement_units=position.units,
                rows=tuple(lots),
                # Ruling 72: starting units held at least since the first lot (else the
                # statement's start); units gone by its end.
                opening_day=min(lot_days, default=body.start_day or body.end_day or today),
                edit_day=max([body.end_day or today, *lot_days]),
            )
        )
    outcome = await ledger.record_import(
        session,
        actor_id,
        household_id,
        account_id,
        holdings,
        source="import_xtb" if body.broker == "xtb" else "import_degiro",
        children_on=children_on,
    )

    cash = None
    if body.cash is not None:
        balance = await banking.set_manual_balance(
            session,
            actor_id,
            account_id,
            household_id,
            body.cash.amount,
            reason="investments.import",
        )
        cash = CashOut(amount=balance.amount, currency=balance.currency)
    if first and outcome.first_day is not None:
        # The household's first entries: the year's snapshots can be valued (Ruling 76).
        await jobs_service.enqueue(session, valuation.JOB_NAME, {"backfill": True})
    for instrument in added:
        await logos.queue_fetch(session, settings, household_id, instrument.id)
        await sectors.queue_fetch(session, settings, household_id, instrument.id)
    # Prices only for what was written: an export already imported starts no wait and no
    # cooldown on Refresh prices.
    wrote = outcome.entries or outcome.openings or outcome.edits
    prices_run = await investments.queue_price_refresh(session, household_id) if wrote else None
    return BrokerImportCommitOut(
        account_id=account_id,
        holdings=outcome.holdings,
        entries=outcome.entries,
        already=outcome.already,
        starting=outcome.openings,
        edited=outcome.edits,
        cash=cash,
        prices_run=prices_run,
    )
