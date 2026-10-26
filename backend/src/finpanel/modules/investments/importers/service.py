"""A one-time start from a broker's export: the preview the review screen shows, and the commit.

The preview reads the files in memory (they are never kept: Ruling 80 only lets the upload
spill to a temporary file for the request), works out which listing each line is
(`resolve`), and what is already in the chosen account. It writes nothing. The commit writes
everything in the caller's one transaction: the new account when one is asked for (Ruling 82),
the instruments, the lots, the gap against the broker's units (`ledger.record_import`) and the
cash. Then it queues what a first entry would (Ruling 76), the listings' logos and one price
refresh (Ruling 75): no source is asked while the request waits.

Prices: an XTB lot is in its chosen listing's own currency, a London (.UK) one in pence
(Ruling 78); a DEGIRO lot in its line's currency. A lot in another currency than its listing's
is converted at its day's ECB rate, or kept without its price when there is none: never refused.
"""

from __future__ import annotations

import asyncio
import time
import uuid
from collections import defaultdict
from datetime import date
from decimal import Decimal

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from finpanel.core.errors import Conflict
from finpanel.modules.banking import service as banking
from finpanel.modules.investments import fx, instruments, ledger, valuation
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
from finpanel.modules.investments.pricing._common import in_main_unit
from finpanel.modules.investments.pricing.provider import Listing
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
# London's lines on XTB: prices in pence (Ruling 78).
PENCE_MARKET = "UK"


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
    """The lot's price and its currency (None: the chosen listing's own)."""
    price = lot.price
    if broker == "xtb":
        if (position.exchange_hint or "").upper() == PENCE_MARKET:
            return (None if price is None else price / 100), "GBP"
        return price, None
    if position.currency is None:
        return price, None
    if price is None:
        return None, in_main_unit(ZERO, position.currency)[1]
    return in_main_unit(price, position.currency)


def _key(listing: Listing) -> tuple[str, str, str, str | None]:
    return (listing.kind, listing.symbol, listing.exchange, listing.coingecko_id)


async def _held(
    session: AsyncSession, account_id: uuid.UUID, instrument_ids: list[uuid.UUID]
) -> tuple[dict[uuid.UUID, Decimal], dict[uuid.UUID, set[str]]]:
    """What the account holds of each instrument (every owner), and the external ids there."""
    units: dict[uuid.UUID, Decimal] = defaultdict(Decimal)
    ids: dict[uuid.UUID, set[str]] = defaultdict(set)
    if not instrument_ids:
        return units, ids
    rows = await session.execute(
        select(Holding.instrument_id, LedgerEntry.units, LedgerEntry.external_id)
        .join(LedgerEntry, LedgerEntry.holding_id == Holding.id)
        .where(
            Holding.account_id == account_id,
            Holding.instrument_id.in_(instrument_ids),
            Holding.exchange_asset.is_(None),
        )
    )
    for instrument_id, amount, external_id in rows.tuples():
        units[instrument_id] += amount
        if external_id is not None:
            ids[instrument_id].add(external_id)
    return units, ids


async def preview(
    session: AsyncSession,
    settings: SettingsService,
    household_id: uuid.UUID,
    statement: Statement,
    *,
    account_id: uuid.UUID | None = None,
) -> BrokerImportPreviewOut:
    """What the commit would write for this statement, line by line. Writes nothing."""
    started = time.monotonic()
    if len(statement.positions) > MAX_IMPORT_POSITIONS:
        raise Unprocessable(TOO_MANY_LINES)
    if len(statement.lots) > MAX_IMPORT_LOTS:
        raise Unprocessable(TOO_MANY_LOTS)
    cash_before = None
    if account_id is not None:
        await ledger.import_account(session, household_id, account_id)
        cash_before = await banking.manual_balance(session, account_id)
    broker: Broker = statement.broker
    local = await resolve.Local.load(session, household_id, account_id)
    lot_ids: dict[str, set[str]] = defaultdict(set)
    for lot in statement.lots:
        lot_ids[lot.position_key].add(lot.external_id)
    unknown = any(local.match(p, broker, lot_ids[p.key]) is None for p in statement.positions)
    budget = PREVIEW_BUDGET_S - (time.monotonic() - started)
    if unknown:
        async with await pricing_service.FACTORY(settings) as pricing:
            matches = await resolve.resolve_all(
                local, pricing, statement.positions, statement.lots, broker, budget_s=budget
            )
    else:
        matches = await resolve.resolve_all(
            local, None, statement.positions, statement.lots, broker, budget_s=budget
        )

    owned = {_key(instruments.listing_of(i)): i.id for i in local.owned}
    chosen: dict[str, uuid.UUID] = {}
    for position, match in zip(statement.positions, matches, strict=True):
        if match.selected is not None:
            found = owned.get(_key(match.candidates[match.selected]))
            if found is not None:
                chosen[position.key] = found
    held: dict[uuid.UUID, Decimal] = {}
    imported: dict[uuid.UUID, set[str]] = {}
    if account_id is not None:
        held, imported = await _held(session, account_id, sorted(set(chosen.values())))

    by_key = {p.key: p for p in statement.positions}
    lots: list[BrokerImportLotOut] = []
    new_units: dict[str, Decimal] = defaultdict(Decimal)
    for lot in statement.lots:
        line = by_key.get(lot.position_key)
        if line is None:
            continue
        price, currency = _lot_price(line, lot, broker)
        if price is not None and _plain(price) <= 0:
            price = None
        instrument = chosen.get(line.key)
        already = instrument is not None and lot.external_id in imported.get(instrument, set())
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
    positions: list[BrokerImportPositionOut] = []
    reconciliation: list[BrokerImportReconciliationOut] = []
    for position, match in zip(statement.positions, matches, strict=True):
        instrument = chosen.get(position.key)
        holds = held.get(instrument, ZERO) if instrument is not None else ZERO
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
    price = max(value.quantize(UNITS), UNITS)
    return price if price < MAX_PRICE else None


def _stored_fees(value: Decimal) -> Decimal | None:
    fees = value.quantize(MONEY)
    return fees if fees < MAX_FEES else None


async def _rows(
    session: AsyncSession, body: BrokerImportCommitIn, rates: ledger.Rates
) -> dict[str, list[ledger.ImportRow]]:
    """Each line's lots in its listing's currency: another currency at the lot's day's rate,
    or with no price (and so no fees) when there is none (Ruling 78)."""
    currency_of = {p.key: p.listing.currency for p in body.positions}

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
    for position in body.positions:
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
    prices_run = await investments.queue_price_refresh(session, household_id) if added else None
    return BrokerImportCommitOut(
        account_id=account_id,
        holdings=outcome.holdings,
        entries=outcome.entries,
        skipped=outcome.skipped,
        starting=outcome.openings,
        edited=outcome.edits,
        cash=cash,
        prices_run=prices_run,
    )
