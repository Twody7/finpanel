"""Kraken, read-only: connecting an account with a "Query Funds" key, and syncing it.

- **Connect.** One `BalanceEx` call proves the key before anything is stored; a refusal is
  said plainly with the next step. The key and the secret are encrypted with the data key,
  each bound to its account and column (`aad`), never returned and never logged. The account
  is banking's (`kind = "exchange"`, provider Kraken, never in Expenses), in the household's
  base currency when Kraken lists it, else the fiat worth most today, else the base currency
  (Ruling 113). The same key connected twice is refused: its coins would count twice. With
  another Kraken account already there, a key that isn't provably that account's is asked
  about (`maybe_same`, Ruling 114) until the person says it is another Kraken account.
- **Units** live in the ledger (Ruling 94): each sync writes, per coin, the difference between
  Kraken's balance and the ledger as one entry dated that day (`ledger.record_exchange`).
  Staked and earn variants add to their coin's one holding (Ruling 98). A code with no coin
  behind it is an unpriced `other` instrument named after it: a visible line, never dropped.
- **Cash** is the fiat, summed into the account's currency at the day's ECB rate and recorded
  as the account's provider balance (Ruling 95). A fiat with no rate is left out and named,
  and the balance already there is kept rather than replaced by the smaller sum (M1).
- **Which coin** (Ruling 97): the coin the account's holding already is; else the household's
  own coin with that ticker (no source asked); else CoinGecko's coin with that ticker and the
  highest market cap; else an unpriced `other`. When CoinGecko can't be asked, the code waits
  for the next sync, named, rather than becoming an unknown line for good.
"""

from __future__ import annotations

import hmac
import logging
import uuid
from collections import defaultdict
from collections.abc import Callable
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from decimal import Decimal
from typing import Any, Literal

from pydantic import SecretStr
from sqlalchemy import delete, func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from finpanel.core import crypto
from finpanel.core.audit import record as audit
from finpanel.core.errors import AppError, Conflict, NotFound
from finpanel.modules.banking import service as banking
from finpanel.modules.household import service as household_service
from finpanel.modules.investments import fx, instruments, ledger, prices, valuation
from finpanel.modules.investments.exchange.kraken import KrakenClient, base_asset
from finpanel.modules.investments.exchange.provider import (
    ExchangeAuthError,
    ExchangeBalance,
    ExchangeClient,
    ExchangeError,
    ExchangeNonceRejected,
    ExchangePermissionError,
    ExchangeRateLimited,
    ExchangeUnavailable,
)
from finpanel.modules.investments.logos import service as logos
from finpanel.modules.investments.models import (
    ExchangeConnection,
    Holding,
    Instrument,
    LedgerEntry,
)
from finpanel.modules.investments.pricing.coingecko import EXCHANGE as COINGECKO
from finpanel.modules.investments.pricing.provider import Listing, PriceError
from finpanel.modules.investments.pricing.service import Pricing
from finpanel.modules.jobs import service as jobs_service
from finpanel.modules.jobs.schemas import JobRunOut
from finpanel.modules.settings.service import (
    DataKeyProvider,
    Reseal,
    SecretColumns,
    SettingsService,
)

log = logging.getLogger("finpanel.investments")

JOB_NAME = "investments.kraken_sync"
# Queues the tries of a sync Kraken didn't answer, each when it is due (`retry_trigger`).
RETRY_JOB = "investments.kraken_retry"
# How long after a sync Kraken didn't answer each try comes: the first try 10 minutes after
# it, then 15 and 20 minutes after the try before; after the third, the six-hourly sync.
RETRY_AFTER = (timedelta(minutes=10), timedelta(minutes=15), timedelta(minutes=20))
# POST /investments/kraken, per client (main.py): each try hands a credential to Kraken.
CONNECT_PATH = "/api/v1/investments/kraken"
CONNECT_RATE_PER_HOUR = 10
PROVIDER = "kraken"
# Binds the ciphertexts to what they are: a Kraken key or secret, nothing else's (`aad`).
AAD = b"exchange.kraken"
# What an unknown asset's `other` instrument is listed on.
EXCHANGE_NAME = "Kraken"
MONEY = Decimal("0.0001")
ZERO = Decimal(0)

# The spec's copy (§7): the problem, then the next step.
AUTH_REFUSED = (
    "Kraken refused the key. Create a key with only Funds › Query ticked and paste both parts "
    "again."
)
NO_QUERY_FUNDS = (
    "This key can't query funds: tick Funds › Query for it on Kraken (and nothing else), then "
    "Connect again."
)
NONCE = "Kraken refused the request's timing: try again in a minute."
UNAVAILABLE = "Kraken isn't answering: try again in a few minutes."
# The same, said on the account: the page adds the next step (its row's Sync, or the next try).
SYNC_UNAVAILABLE = "Kraken isn't answering."
RATE_LIMITED = "Kraken is limiting requests: try again in a few minutes."
RATE_LIMITED_UNTIL = "Kraken is limiting requests: try again after {time} UTC."
ALREADY = "This Kraken key is connected already, to {name}: its coins would count twice."
# Another key to a Kraken account connected already: its coins are exactly that account's.
TWIN = "A key to this Kraken account is connected already, to {name}: its coins would count twice."
# A key to a disconnected Kraken account of the household's: its holdings still count.
DISCONNECTED_TWIN = "This key belongs to {name}. Use Replace key on it to connect it again."
# A key that may be one of the household's Kraken accounts' (Ruling 114): the page offers to
# put it on that account, or to connect it as another Kraken account (`another`).
MAYBE_SAME = (
    "Is this key for {names}? If so, connect it there: a second account would count its "
    "coins twice."
)
# Replacing a key with one another Kraken account of the household already has (Ruling 100).
BELONGS = "This key belongs to {name}, connected already. Use a key from this Kraken account."
NOT_KRAKEN = "Account not found"
# A key another Kraken account of the household's has: of no use here (`reason`, for the page).
TAKEN = {"reason": "taken"}
NO_RATE = "No exchange rate for {currencies} yet: left out of the cash until there is one."
NOT_ASKED = "CoinGecko didn't answer about {codes}: they'll be added at the next sync."

# Builds the client for a key and its secret. Tests set a fake: nothing reaches Kraken.
FACTORY: Callable[[str, str], ExchangeClient] = KrakenClient


def _now() -> datetime:
    return datetime.now(UTC)


# Errors


def refusal(exc: ExchangeError) -> AppError:
    """What connecting says when Kraken refuses or doesn't answer: never the key, never a
    body. A rate limit carries when it ends (`retry_at`) when Kraken said. `reason` tells the
    page whether the key is worth keeping in its fields: one Kraken refused (`key_refused`)
    isn't, one missing a permission (`no_query_funds`, fixed on Kraken without a new key) or
    one that met a passing problem (`unavailable`, `rate_limited`) is."""
    if isinstance(exc, ExchangeAuthError):
        return Conflict(AUTH_REFUSED, extra={"reason": "key_refused"})
    if isinstance(exc, ExchangePermissionError):
        return Conflict(NO_QUERY_FUNDS, extra={"reason": "no_query_funds"})
    if isinstance(exc, ExchangeNonceRejected):
        return Conflict(NONCE, extra={"reason": "rate_limited"})
    if isinstance(exc, ExchangeRateLimited):
        if exc.retry_at is not None:
            return Conflict(
                RATE_LIMITED_UNTIL.format(time=exc.retry_at.astimezone(UTC).strftime("%H:%M")),
                extra={"reason": "rate_limited", "retry_at": exc.retry_at.isoformat()},
            )
        return Conflict(RATE_LIMITED, extra={"reason": "rate_limited"})
    return Conflict(UNAVAILABLE, extra={"reason": "unavailable"})


def sync_status(exc: ExchangeError) -> str:
    """A failed sync's status, as bank sync names them: a key to replace is `credentials`."""
    if isinstance(exc, ExchangeAuthError | ExchangePermissionError):
        return "credentials"
    if isinstance(exc, ExchangeRateLimited | ExchangeNonceRejected):
        # Both pass at the next try: nothing to fix.
        return "rate_limited"
    return "error"


async def _balances(key: str, secret: str) -> list[ExchangeBalance]:
    """One `BalanceEx` call through the client `FACTORY` builds, closed on every path."""
    client = FACTORY(key, secret)
    try:
        return await client.balances()
    finally:
        await client.aclose()


# Applying a sync


@dataclass
class ApplyResult:
    # Coins held at Kraken after the sync.
    holdings: int = 0
    # Codes with no coin behind them: unpriced `other` lines.
    unknown: list[str] = field(default_factory=list)
    entries: int = 0
    # Fiat with no exchange rate today: left out of the cash.
    unrated: list[str] = field(default_factory=list)
    # Codes CoinGecko couldn't be asked about: left as they were until the next sync.
    pending: list[str] = field(default_factory=list)
    # Coins the account holds for the first time: to price and fetch logos of.
    new_instruments: list[uuid.UUID] = field(default_factory=list)

    @property
    def problem(self) -> str | None:
        """What the sync left out, in words; None when nothing was."""
        parts = []
        if self.unrated:
            parts.append(NO_RATE.format(currencies=", ".join(sorted(self.unrated))))
        if self.pending:
            parts.append(NOT_ASKED.format(codes=", ".join(sorted(self.pending))))
        return " ".join(parts) or None


async def _lock_account(session: AsyncSession, account_id: uuid.UUID) -> None:
    """One sync of an account at a time: a scheduled run and Sync all's never interleave."""
    await session.execute(
        select(func.pg_advisory_xact_lock(func.hashtext(f"{JOB_NAME}:{account_id}")))
    )


async def _lock_household(session: AsyncSession, household_id: uuid.UUID) -> None:
    """One connect or key replacement of a household's at a time (Ruling 116 M2), taken before
    any key is looked for: two tabs sending one key can't both find it new. Always before an
    account's sync lock (`_lock_account`), never after."""
    await session.execute(
        select(
            func.pg_advisory_xact_lock(func.hashtext(f"investments.kraken_connect:{household_id}"))
        )
    )


async def _cash(
    session: AsyncSession, account_currency: str, fiat: dict[str, Decimal], result: ApplyResult
) -> Decimal:
    """The fiat in the account's currency, at today's ECB rate; a fiat without one is left out
    and named (`result.unrated`). A zero balance (Kraken lists old ones) needs no rate."""
    day = valuation.today()
    total = ZERO
    for currency in sorted(fiat):
        if fiat[currency] == 0:
            continue
        amount = await fx.convert(session, day, fiat[currency], currency, account_currency)
        if amount is None:
            result.unrated.append(currency)
            continue
        total += amount
    return total.quantize(MONEY)


async def _account_coin(
    session: AsyncSession, account_id: uuid.UUID, asset: str
) -> uuid.UUID | None:
    """The coin the account's holding of this asset already is."""
    found: uuid.UUID | None = (
        await session.execute(
            select(Holding.instrument_id).where(
                Holding.account_id == account_id,
                Holding.source == "exchange",
                Holding.exchange_asset == asset,
            )
        )
    ).scalar_one_or_none()
    return found


async def _household_coin(
    session: AsyncSession, household_id: uuid.UUID, symbol: str
) -> uuid.UUID | None:
    """The household's own coin with this ticker, when there is exactly one CoinGecko id for
    it: two would be a guess."""
    rows = list(
        (
            await session.execute(
                select(Instrument.id, Instrument.coingecko_id).where(
                    Instrument.household_id == household_id,
                    Instrument.kind == "crypto",
                    Instrument.symbol == symbol,
                    Instrument.coingecko_id.is_not(None),
                )
            )
        ).tuples()
    )
    return rows[0][0] if len({cid for _, cid in rows}) == 1 and len(rows) == 1 else None


async def _resolve(
    session: AsyncSession,
    pricing: Pricing,
    household_id: uuid.UUID,
    account_id: uuid.UUID,
    symbol: str,
    units: Decimal,
    result: ApplyResult,
) -> uuid.UUID | None:
    """Which instrument the asset is (Ruling 97); None when it waits for the next sync (nothing
    held of it yet and CoinGecko not answering) or holds nothing and never did."""
    known = await _account_coin(session, account_id, symbol)
    if known is not None:
        return known
    if units <= 0:
        return None  # nothing there, and nothing to take away: not worth a search
    own = await _household_coin(session, household_id, symbol)
    if own is not None:
        return own
    currency = (await household_service.require_household(session)).base_currency
    try:
        coin = await pricing.find_coin(symbol, currency=currency)
    except PriceError:
        result.pending.append(symbol)
        return None
    listing = coin or Listing(
        kind="other", name=symbol, symbol=symbol, exchange=EXCHANGE_NAME, currency=currency
    )
    instrument = await instruments.get_or_create_instrument(session, household_id, listing)
    return instrument.id


async def apply_balances(
    session: AsyncSession,
    settings: SettingsService,
    pricing: Pricing,
    account_id: uuid.UUID,
    household_id: uuid.UUID,
    balances: list[ExchangeBalance],
) -> ApplyResult:
    """Bring the Kraken account to what Kraken reports: its fiat as the provider balance, its
    coins in the ledger (`ledger.record_exchange`). A coin held for the first time has its logo
    queued; the household's first entries queue the year's backfill, as an import's do. Asks
    CoinGecko only about a coin the account doesn't hold yet. Flushes; the caller commits."""
    account = await banking.get_account(session, account_id, household_id)
    if account.kind != "exchange":
        raise NotFound(NOT_KRAKEN)
    result = ApplyResult()
    fiat: dict[str, Decimal] = defaultdict(Decimal)
    coins: dict[str, Decimal] = defaultdict(Decimal)
    for item in balances:
        symbol, is_fiat = base_asset(item.asset)
        (fiat if is_fiat else coins)[symbol] += item.units
    # Which coin each is first; CoinGecko may be asked. Only this account's sync lock is held
    # meanwhile (`sync_account` takes it before asking Kraken): no row or holding lock.
    reported: dict[uuid.UUID, ledger.ExchangeUnits] = {}
    for symbol in sorted(coins):
        instrument_id = await _resolve(
            session, pricing, household_id, account.id, symbol, coins[symbol], result
        )
        if instrument_id is None:
            continue
        if instrument_id in reported:
            # Two tickers on one coin (a household coin found under both): one holding.
            previous = reported[instrument_id]
            reported[instrument_id] = ledger.ExchangeUnits(
                instrument_id, previous.asset, previous.units + coins[symbol]
            )
            continue
        reported[instrument_id] = ledger.ExchangeUnits(instrument_id, symbol, coins[symbol])
    await _lock_account(session, account.id)
    cash = await _cash(session, account.currency, fiat, result)
    # A fiat left out (no rate yet) keeps the balance already there, named in the status.
    await banking.record_provider_balance(
        session, account.id, household_id, cash, partial=bool(result.unrated)
    )
    first = not await _has_entries(session, household_id)
    # A coin waiting on CoinGecko has no holding yet, so nothing is taken from it meanwhile.
    outcome = await ledger.record_exchange(
        session, household_id, account.id, list(reported.values())
    )
    result.holdings, result.entries = outcome.held, outcome.entries
    found = {
        i.id: i
        for i in (
            await session.execute(select(Instrument).where(Instrument.id.in_(list(reported))))
        ).scalars()
    }
    result.unknown = sorted(
        item.asset
        for item in reported.values()
        if item.units > 0 and found[item.instrument_id].kind == "other"
    )
    # A coin held for the first time: priced at once (`price_new`) and its logo fetched.
    result.new_instruments = [i for i in outcome.new_holdings if found[i].exchange == COINGECKO]
    if first and outcome.entries:
        await jobs_service.enqueue(session, valuation.JOB_NAME, {"backfill": True})
    for instrument_id in result.new_instruments:
        await logos.queue_fetch(session, settings, household_id, instrument_id)
    return result


async def _has_entries(session: AsyncSession, household_id: uuid.UUID) -> bool:
    found = await session.execute(
        select(LedgerEntry.id)
        .join(Holding, Holding.id == LedgerEntry.holding_id)
        .join(Instrument, Instrument.id == Holding.instrument_id)
        .where(Instrument.household_id == household_id)
        .limit(1)
    )
    return found.first() is not None


async def _mark_synced(session: AsyncSession, account_id: uuid.UUID, result: ApplyResult) -> str:
    """The account's sync status, as bank sync keeps it: synced now, and `error` naming what
    was left out when something was (a fiat without a rate, a coin CoinGecko wasn't asked
    about): the rest is current. Returns the status."""
    problem = result.problem
    status = "ok" if problem is None else "error"
    await banking.record_sync_result(
        session, account_id, status=status, error=problem, synced_at=datetime.now(UTC)
    )
    return status


async def price_new(
    session: AsyncSession, pricing: Pricing, household_id: uuid.UUID, ids: list[uuid.UUID]
) -> None:
    """Price the coins a sync just brought, at once. A source that can't answer leaves them for
    the next hourly run, never failing the sync. Commits."""
    if not ids:
        return
    try:
        await prices.refresh(session, pricing, household_id, instrument_ids=ids)
    except PriceError as exc:
        log.info("price on kraken sync unavailable", extra={"error": type(exc).__name__})
        await session.rollback()
        return
    await session.commit()


# Connecting


Part = Literal["key", "secret"]


def aad(account_id: uuid.UUID, part: Part) -> bytes:
    """What a stored key or secret is bound to (Ruling 116 M4): Kraken's, this account's, and
    this column's. A blob copied to another row or column no longer decrypts."""
    return AAD + b":" + account_id.bytes + b":" + part.encode()


def _encrypt(data_key: bytes, value: str, account_id: uuid.UUID, part: Part) -> bytes:
    return crypto.encrypt(data_key, value.encode(), aad(account_id, part))


def _decrypt(data_key: bytes, blob: bytes, account_id: uuid.UUID, part: Part) -> str:
    return crypto.decrypt(data_key, blob, aad(account_id, part)).decode()


async def _kraken_account(
    session: AsyncSession, household_id: uuid.UUID, account_id: uuid.UUID
) -> str:
    """This household's Kraken account's name, or not found: another's is the same answer."""
    account = await banking.get_account(session, account_id, household_id)
    if account.kind != "exchange":
        raise NotFound(NOT_KRAKEN)
    return account.display_name


async def _key_holder(
    session: AsyncSession,
    keys: DataKeyProvider,
    household_id: uuid.UUID,
    key: str,
    *,
    besides: uuid.UUID | None = None,
) -> str | None:
    """The name of the household's Kraken account (other than `besides`) this key is stored
    for already, if any. Compared in constant time."""
    names = await banking.account_names(session, household_id)
    rows = (
        await session.execute(
            select(ExchangeConnection.account_id, ExchangeConnection.key_encrypted).where(
                ExchangeConnection.provider == PROVIDER,
                ExchangeConnection.account_id.in_([a for a in names if a != besides]),
            )
        )
    ).tuples()
    data_key = await keys.get(session)
    for account_id, blob in rows:
        try:
            stored = _decrypt(data_key, blob, account_id, "key")
        except crypto.DecryptionError:
            continue
        if hmac.compare_digest(stored.encode(), key.encode()):
            return names[account_id]
    return None


def _coins(balances: list[ExchangeBalance]) -> dict[str, Decimal]:
    """What a key holds in coins, by base asset, without the nothing-held ones."""
    out: dict[str, Decimal] = defaultdict(Decimal)
    for item in balances:
        symbol, is_fiat = base_asset(item.asset)
        if not is_fiat:
            out[symbol] += item.units
    return {k: v.quantize(ledger.UNITS) for k, v in out.items() if v.quantize(ledger.UNITS) != 0}


@dataclass(frozen=True)
class _Twin:
    account_id: uuid.UUID
    name: str
    # False: disconnected, its holdings still counted; connect it again with Replace key.
    connected: bool


@dataclass(frozen=True)
class _Held:
    """One of the household's Kraken accounts and the coins its ledger holds now."""

    twin: _Twin
    coins: dict[str, Decimal]


async def _kraken_accounts(
    session: AsyncSession, household_id: uuid.UUID, *, besides: uuid.UUID | None = None
) -> list[_Held]:
    """The household's Kraken accounts (connected or not, archived too: their holdings still
    count) other than `besides`, each with its coins, oldest first."""
    exchanges = {
        row.account.id: row.account.display_name
        for row in await banking.list_accounts(session, household_id, include_archived=True)
        if row.account.kind == "exchange" and row.account.id != besides
    }
    if not exchanges:
        return []
    connected = set(
        (
            await session.execute(
                select(ExchangeConnection.account_id).where(
                    ExchangeConnection.account_id.in_(list(exchanges))
                )
            )
        ).scalars()
    )
    out = []
    for account_id, name in exchanges.items():
        rows = (
            await session.execute(
                select(Holding.exchange_asset, func.sum(LedgerEntry.units))
                .join(LedgerEntry, LedgerEntry.holding_id == Holding.id)
                .where(Holding.account_id == account_id, Holding.source == "exchange")
                .group_by(Holding.exchange_asset)
            )
        ).tuples()
        held = {asset or "": Decimal(units) for asset, units in rows if units != 0}
        out.append(_Held(_Twin(account_id, name, account_id in connected), held))
    return out


def _same_coins_as(accounts: list[_Held], balances: list[ExchangeBalance]) -> _Twin | None:
    """The account holding exactly these coins now: the same Kraken account, whose coins
    would count twice. None when the key holds no coins (nothing to tell them apart by)."""
    coins = _coins(balances)
    if not coins:
        return None
    return next((a.twin for a in accounts if a.coins == coins), None)


def _maybe_same(accounts: list[_Held], balances: list[ExchangeBalance]) -> Conflict:
    """Ruling 114: the household has Kraken accounts and the key isn't provably one of them.
    Names them, the most coins in common first, for the page to offer putting the key on one
    (`replace_key`) or connecting it as another Kraken account (`another`)."""
    coins = set(_coins(balances))
    ranked = sorted(accounts, key=lambda a: (-len(coins & set(a.coins)), a.twin.name.casefold()))
    return Conflict(
        MAYBE_SAME.format(names=" or ".join(a.twin.name for a in ranked)),
        extra={
            "reason": "maybe_same",
            "accounts": [
                {
                    "account_id": str(a.twin.account_id),
                    "account_name": a.twin.name,
                    "connected": a.twin.connected,
                }
                for a in ranked
            ],
        },
    )


async def _currency(session: AsyncSession, balances: list[ExchangeBalance]) -> str:
    """A new Kraken account's currency (Ruling 113): the household's base currency when Kraken
    lists it at all (a zero too); else the fiat held that is worth most in it at today's rate
    (one with no rate ranks below any with one); else the base currency. Never the order of
    Kraken's list, where an old zero balance can come first."""
    base = (await household_service.require_household(session)).base_currency
    fiat: dict[str, Decimal] = defaultdict(Decimal)
    for item in balances:
        symbol, is_fiat = base_asset(item.asset)
        if is_fiat:
            fiat[symbol] += item.units
    if base in fiat:
        return base
    day = valuation.today()
    ranked: list[tuple[bool, Decimal, str]] = []
    for symbol, units in fiat.items():
        if units <= 0:
            continue
        worth = await fx.convert(session, day, units, symbol, base)
        ranked.append((worth is not None, worth or ZERO, symbol))
    if not ranked:
        return base
    # The most worth first; between equals (or none rated), the code, so the choice is stable.
    return min(ranked, key=lambda r: (not r[0], -r[1], r[2]))[2]


def _twin_refusal(twin: _Twin, connected_copy: str) -> Conflict:
    """A key to a disconnected account of the household's is the one that account needs
    (Ruling 110): the page keeps it and offers to connect that account again with it."""
    if not twin.connected:
        return Conflict(
            DISCONNECTED_TWIN.format(name=twin.name),
            extra={
                "reason": "disconnected_twin",
                "account_id": str(twin.account_id),
                "account_name": twin.name,
            },
        )
    return Conflict(connected_copy.format(name=twin.name), extra=TAKEN)


async def _prove(key: str, secret: str) -> list[ExchangeBalance]:
    """One `BalanceEx` call; a refusal is said plainly, never naming the key."""
    try:
        return await _balances(key, secret)
    except ExchangeError as exc:
        log.info("kraken key refused", extra={"error": type(exc).__name__})
        raise refusal(exc) from None


async def queue_sync(
    session: AsyncSession, account_id: uuid.UUID, *, fresh: bool = False
) -> JobRunOut:
    """The account's sync, queued, or the one already queued or running. With `fresh` (a key
    just replaced), a running one isn't handed back: it read the old key; a new run is queued
    unless one is still waiting, which will read the new key. Flushes."""
    run = (await jobs_service.active_runs_by(session, JOB_NAME, "account_id")).get(str(account_id))
    if run is not None and fresh and run.status != "queued":
        run = None
    if run is None:
        run = await jobs_service.enqueue(session, JOB_NAME, {"account_id": str(account_id)})
    return jobs_service.run_out(run)


@dataclass(frozen=True)
class Connected:
    account_id: uuid.UUID
    # The first sync, queued: the page follows it to its end.
    sync_run: JobRunOut


async def connect(
    session: AsyncSession,
    keys: DataKeyProvider,
    actor_id: uuid.UUID,
    household_id: uuid.UUID,
    *,
    display_name: str,
    key: SecretStr,
    secret: SecretStr,
    another: bool = False,
) -> Connected:
    """Prove the key with one `BalanceEx` call, then store it encrypted and create the Kraken
    account, and queue its first sync (`investments.kraken_sync`): coins are resolved in the
    worker, never while the request waits. Any refusal comes before anything is written. The
    key and secret stay `SecretStr` until here, unwrapped only to sign and to encrypt.

    A key one of the household's Kraken accounts has, or one holding exactly its coins, is
    refused. Any other key, while the household has a Kraken account, is asked about
    (`maybe_same`, Ruling 114) unless the person said it is another Kraken account
    (`another`). Serialised per household (`_lock_household`). Flushes; the caller commits."""
    await _lock_household(session, household_id)
    plain_key, plain_secret = key.get_secret_value(), secret.get_secret_value()
    already = await _key_holder(session, keys, household_id, plain_key)
    if already is not None:
        raise Conflict(ALREADY.format(name=already), extra=TAKEN)
    balances = await _prove(plain_key, plain_secret)
    accounts = await _kraken_accounts(session, household_id)
    twin = _same_coins_as(accounts, balances)
    if twin is not None:
        raise _twin_refusal(twin, TWIN)
    if accounts and not another:
        raise _maybe_same(accounts, balances)
    account = await banking.create_exchange_account(
        session,
        household_id=household_id,
        actor_id=actor_id,
        display_name=display_name,
        currency=await _currency(session, balances),
    )
    data_key = await keys.get(session)
    session.add(
        ExchangeConnection(
            account_id=account.id,
            provider=PROVIDER,
            key_encrypted=_encrypt(data_key, plain_key, account.id, "key"),
            secret_encrypted=_encrypt(data_key, plain_secret, account.id, "secret"),
            status="active",
        )
    )
    await session.flush()
    await audit(
        session,
        "investments.exchange_connected",
        actor_user_id=actor_id,
        target_type="account",
        target_id=str(account.id),
        # Ids only: never the key, the secret or what is held.
        metadata={"provider": PROVIDER},
    )
    return Connected(account.id, await queue_sync(session, account.id))


async def replace_key(
    session: AsyncSession,
    keys: DataKeyProvider,
    actor_id: uuid.UUID,
    household_id: uuid.UUID,
    account_id: uuid.UUID,
    *,
    key: SecretStr,
    secret: SecretStr,
) -> JobRunOut:
    """Put a new key on the same Kraken account (Ruling 100), its holdings, entries and history
    kept; on a disconnected one, connect it again. One `BalanceEx` call proves the key first:
    any refusal leaves the old key and the account's status as they were. A key another of the
    household's Kraken accounts has (the same key, or one holding exactly its coins) is
    refused. The account's `credentials` is cleared and its sync queued. Serialised with
    connects per household (`_lock_household`). Flushes; the caller commits."""
    await _kraken_account(session, household_id, account_id)
    await _lock_household(session, household_id)
    plain_key, plain_secret = key.get_secret_value(), secret.get_secret_value()
    holder = await _key_holder(session, keys, household_id, plain_key, besides=account_id)
    if holder is not None:
        raise Conflict(BELONGS.format(name=holder), extra=TAKEN)
    balances = await _prove(plain_key, plain_secret)
    twin = _same_coins_as(
        await _kraken_accounts(session, household_id, besides=account_id), balances
    )
    if twin is not None:
        raise _twin_refusal(twin, BELONGS)
    # The account's sync lock before any write, as the sync takes it first: a sync running
    # with the old key finishes (and records what it records) before the new key is stored.
    await _lock_account(session, account_id)
    # The account's row before the connection's, the order deleting the account takes them.
    await banking.lock_account_row(session, account_id)
    data_key = await keys.get(session)
    blobs = {
        "key_encrypted": _encrypt(data_key, plain_key, account_id, "key"),
        "secret_encrypted": _encrypt(data_key, plain_secret, account_id, "secret"),
        "status": "active",
        "last_error": None,
        # A new key ends the tries of the old one's sync.
        "retry_attempts": 0,
        "retry_at": None,
    }
    updated = await session.execute(
        update(ExchangeConnection)
        .where(ExchangeConnection.account_id == account_id)
        .values(**blobs)
        .returning(ExchangeConnection.id)
    )
    reconnected = updated.first() is None
    if reconnected:
        session.add(ExchangeConnection(account_id=account_id, provider=PROVIDER, **blobs))
    await banking.record_sync_result(session, account_id, status=None, error=None, synced_at=None)
    await audit(
        session,
        "investments.exchange_key_replaced",
        actor_user_id=actor_id,
        target_type="account",
        target_id=str(account_id),
        metadata={"provider": PROVIDER, "reconnected": reconnected},
    )
    await session.flush()
    return await queue_sync(session, account_id, fresh=True)


async def disconnect(
    session: AsyncSession, actor_id: uuid.UUID, household_id: uuid.UUID, account_id: uuid.UUID
) -> None:
    """Forget the key: the connection row only. The account, its cash and its holdings stay,
    and can be kept, archived, deleted, or connected again (`replace_key`). Flushes; the caller
    commits."""
    await _kraken_account(session, household_id, account_id)
    await _forget_key(session, actor_id, account_id)


async def before_account_archived(
    session: AsyncSession,
    household_id: uuid.UUID,
    account_id: uuid.UUID,
    actor_id: uuid.UUID,
) -> None:
    """Archiving a Kraken account forgets its key (`account_archiving`): it syncs no more, and
    comes back disconnected when restored (Connect again puts a key on it). The account's sync
    lock first, then its row, as a sync and a key replacement take them: a sync in flight
    finishes before the key goes, and none starts with it after. So the archive waits for that
    sync, which can last as long as Kraken's answer and, for coins new to the account,
    CoinGecko's (`apply_balances`), as `replace_key` waits. Another account: nothing."""
    account = await banking.get_account(session, account_id, household_id)
    if account.kind != "exchange":
        return
    await _lock_account(session, account_id)
    await banking.lock_account_row(session, account_id)
    await _forget_key(session, actor_id, account_id, reason="account_archived")


async def _forget_key(
    session: AsyncSession, actor_id: uuid.UUID, account_id: uuid.UUID, **why: str
) -> None:
    """Delete the account's connection row, audited when there was one. Flushes."""
    removed = await session.execute(
        delete(ExchangeConnection)
        .where(ExchangeConnection.account_id == account_id)
        .returning(ExchangeConnection.id)
    )
    if removed.first() is not None:
        await audit(
            session,
            "investments.exchange_disconnected",
            actor_user_id=actor_id,
            target_type="account",
            target_id=str(account_id),
            metadata={"provider": PROVIDER, **why},
        )
    await session.flush()


async def connection_statuses(
    session: AsyncSession, account_ids: list[uuid.UUID]
) -> dict[uuid.UUID, str]:
    """Each Kraken account's key, as banking shows it (`connection_status`): `active` or
    `failed` (Kraken refused it) while one is stored, `revoked` once disconnected."""
    rows = await session.execute(
        select(ExchangeConnection.account_id, ExchangeConnection.status).where(
            ExchangeConnection.account_id.in_(account_ids)
        )
    )
    # Not dict(rows): a result has `keys()` (its columns), so dict() would read it as a mapping.
    stored = {account_id: status for account_id, status in rows.tuples()}
    return {a: stored.get(a, "revoked") for a in account_ids}


# Syncing


async def connected_accounts(
    session: AsyncSession, household_id: uuid.UUID | None = None
) -> list[uuid.UUID]:
    """The Kraken accounts with a key Kraken hasn't refused, not archived: what the sync walks
    (one household's, or every household's), oldest first. A refused key waits for a new one
    (`replace_key`): asking again with it changes nothing."""
    query = (
        select(ExchangeConnection.account_id)
        .where(ExchangeConnection.provider == PROVIDER, ExchangeConnection.status == "active")
        .order_by(ExchangeConnection.created_at, ExchangeConnection.id)
    )
    found = list((await session.execute(query)).scalars())
    out = []
    for account_id in found:
        row = await banking.find_account(session, account_id)
        if row is None or row.kind != "exchange" or row.archived_at is not None:
            continue
        if household_id is not None and row.household_id != household_id:
            continue
        out.append(account_id)
    return out


async def skipped_targets(
    session: AsyncSession, household_id: uuid.UUID
) -> list[tuple[uuid.UUID, str]]:
    """Sync all's Kraken accounts left waiting, with why (`external_sync`): a key Kraken
    refused waits for Replace key (`replace_key`), as a bank waits for a reconnect."""
    rows = (
        await session.execute(
            select(ExchangeConnection.account_id)
            .where(ExchangeConnection.provider == PROVIDER, ExchangeConnection.status == "failed")
            .order_by(ExchangeConnection.created_at, ExchangeConnection.id)
        )
    ).scalars()
    out = []
    for account_id in list(rows):
        row = await banking.find_account(session, account_id)
        if row is None or row.archived_at is not None or row.household_id != household_id:
            continue
        out.append((account_id, "replace_key"))
    return out


async def sync_targets(
    session: AsyncSession, household_id: uuid.UUID
) -> list[tuple[str, uuid.UUID]]:
    """Sync all's Kraken accounts (`external_sync`): each through `investments.kraken_sync`."""
    return [(JOB_NAME, a) for a in await connected_accounts(session, household_id)]


async def queue_syncs(
    session: AsyncSession, household_id: uuid.UUID
) -> list[tuple[uuid.UUID, JobRunOut]]:
    """Queue each of the household's Kraken accounts' sync, or hand back the one already queued
    or running (Ruling 96: the Investments ↻ refreshes Kraken with the prices). Flushes; the
    caller commits."""
    return [
        (a, await queue_sync(session, a)) for a in await connected_accounts(session, household_id)
    ]


@dataclass(frozen=True)
class Synced:
    account_id: uuid.UUID
    status: str
    result: ApplyResult | None = None


async def _connection_state(
    session: AsyncSession, account_id: uuid.UUID, status: str, error: str | None
) -> None:
    await session.execute(
        update(ExchangeConnection)
        .where(ExchangeConnection.account_id == account_id)
        .values(status=status, last_error=error)
    )


CRASHED = "finpanel couldn't finish syncing Kraken."

_NO_RETRY: dict[str, Any] = {"retry_attempts": 0, "retry_at": None}


async def _retry_series(session: AsyncSession, account_id: uuid.UUID, *, unreachable: bool) -> None:
    """What a sync's outcome does to the account's tries (`retry_attempts`, `retry_at`).

    Only a sync Kraken didn't answer (`ExchangeUnavailable`) is tried again. The first starts
    the series: a try 10 minutes on. A run failing that way once the try is due is that try,
    whichever run it is (the retry job's, or the six-hourly run, Sync all or the row's Sync,
    which the retry job leaves the account to): it sets the next one, 15 then 20 minutes on,
    and after the third there is none (the six-hourly sync is next). A run failing that way
    while the try is still to come leaves it be, a retry run whose try another run already
    made included: one try is never counted twice. Any other outcome (synced, partly,
    limited, a refused key, a crash) ends the series. Called under the account's sync lock."""
    if not unreachable:
        values = _NO_RETRY
    else:
        row = (
            await session.execute(
                select(ExchangeConnection.retry_attempts, ExchangeConnection.retry_at).where(
                    ExchangeConnection.account_id == account_id
                )
            )
        ).one_or_none()
        if row is None:
            return
        now = _now()
        if row.retry_at is None:
            values = {"retry_attempts": 0, "retry_at": now + RETRY_AFTER[0]}
        elif row.retry_at <= now:
            attempts = row.retry_attempts + 1
            values = (
                {"retry_attempts": attempts, "retry_at": now + RETRY_AFTER[attempts]}
                if attempts < len(RETRY_AFTER)
                else _NO_RETRY
            )
        else:
            return
    await session.execute(
        update(ExchangeConnection)
        .where(ExchangeConnection.account_id == account_id)
        .values(**values)
    )


async def retry_times(
    session: AsyncSession, account_ids: list[uuid.UUID]
) -> dict[uuid.UUID, datetime]:
    """When each of these Kraken accounts' sync is tried again, for those with a try to come
    (`external_sync`: the account's `sync_retry_at`)."""
    rows = await session.execute(
        select(ExchangeConnection.account_id, ExchangeConnection.retry_at).where(
            ExchangeConnection.account_id.in_(account_ids),
            ExchangeConnection.status == "active",
            ExchangeConnection.retry_at.is_not(None),
        )
    )
    return {account_id: at for account_id, at in rows.tuples() if at is not None}


_PENDING = select(func.min(ExchangeConnection.retry_at)).where(
    ExchangeConnection.status == "active", ExchangeConnection.retry_at.is_not(None)
)


@dataclass(frozen=True)
class OnTheWay:
    """The Kraken syncs queued or running: a whole run (every account), and one account's."""

    whole: bool
    accounts: frozenset[str]

    def covers(self, account_id: uuid.UUID) -> bool:
        return self.whole or str(account_id) in self.accounts


async def syncs_on_the_way(session: AsyncSession) -> OnTheWay:
    whole = await jobs_service.active_whole_run(session, JOB_NAME)
    one = await jobs_service.active_runs_by(session, JOB_NAME, "account_id")
    return OnTheWay(whole is not None, frozenset(one))


async def retry_trigger(settings: SettingsService) -> dict[str, Any] | None:
    """`investments.kraken_retry`'s schedule: the earliest try still to queue, else off.

    The worker queues the job once per date after its newest run (`runner.enqueue_due`). A try
    whose time came before that run and is still set was cut short: its sync never finished
    (a worker stopped mid-run, the job failed) or the run skipped it for a sync that had
    already passed the account. Once no sync of the account is on its way, that try is due
    again, at once (just after that run, so the worker queues the job again); otherwise the
    earliest try set since that run comes first."""
    session = settings.session
    last = await jobs_service.latest_run(session, RETRY_JOB)
    if last is None:
        at = await session.scalar(_PENDING)
        return None if at is None else {"trigger": "date", "run_date": at.isoformat()}
    behind = list(
        (
            await session.execute(
                select(ExchangeConnection.account_id).where(
                    ExchangeConnection.status == "active",
                    ExchangeConnection.retry_at <= last.created_at,
                )
            )
        ).scalars()
    )
    if behind:
        on_the_way = await syncs_on_the_way(session)
        if any(not on_the_way.covers(a) for a in behind):
            at = last.created_at + timedelta(microseconds=1)
            return {"trigger": "date", "run_date": at.isoformat()}
    at = await session.scalar(_PENDING.where(ExchangeConnection.retry_at > last.created_at))
    if at is None:
        # Only tries a sync on its way will make: shown, never queued again for them.
        at = await session.scalar(_PENDING)
    return None if at is None else {"trigger": "date", "run_date": at.isoformat()}


async def due_retries(session: AsyncSession) -> list[uuid.UUID]:
    """The Kraken accounts whose next try is due, the earliest first: a try cut short too
    (see `retry_trigger`)."""
    rows = await session.execute(
        select(ExchangeConnection.account_id)
        .where(ExchangeConnection.status == "active", ExchangeConnection.retry_at <= _now())
        .order_by(ExchangeConnection.retry_at, ExchangeConnection.account_id)
    )
    return list(rows.scalars())


async def is_gone(session: AsyncSession, account_id: uuid.UUID) -> bool:
    """The account was deleted (a sync that failed into the deletion has nothing to say)."""
    return await banking.find_account(session, account_id) is None


async def record_crash(session: AsyncSession, account_id: uuid.UUID) -> None:
    """A sync that failed on finpanel's side: said on the account, as bank sync says it. Its
    tries end: the row's Sync is there for it. Commits."""
    await banking.record_sync_result(
        session, account_id, status="error", error=CRASHED, synced_at=None
    )
    await _retry_series(session, account_id, unreachable=False)
    await session.commit()


async def sync_account(
    session: AsyncSession,
    keys: DataKeyProvider,
    settings: SettingsService,
    pricing: Pricing,
    account_id: uuid.UUID,
) -> Synced | None:
    """Sync one Kraken account: ask Kraken, then apply what it says. One sync of an account at
    a time (`_lock_account`, held from before Kraken is asked to the commit): a second waits,
    then asks Kraken itself, so the newest answer is the one written. A refusal or no answer is
    recorded on the account (and a refused key on its connection) the way bank sync records
    one, leaving `last_synced_at` where it was; no answer is tried again (`_retry_series`).
    None when there is nothing to sync (no key, a refused one, an archived or deleted
    account). Commits."""
    await _lock_account(session, account_id)
    account = await banking.find_account(session, account_id)
    connection = (
        await session.execute(
            select(
                ExchangeConnection.key_encrypted,
                ExchangeConnection.secret_encrypted,
                ExchangeConnection.status,
            ).where(ExchangeConnection.account_id == account_id)
        )
    ).one_or_none()
    if account is None or account.kind != "exchange" or account.archived_at is not None:
        await session.commit()
        return None
    if connection is None or connection.status != "active":
        await session.commit()
        return None
    household_id = account.household_id
    data_key = await keys.get(session)
    try:
        key = _decrypt(data_key, connection.key_encrypted, account_id, "key")
        secret = _decrypt(data_key, connection.secret_encrypted, account_id, "secret")
    except crypto.DecryptionError:
        # Stored under another data key: only a new key helps.
        log.warning("kraken key unreadable", extra={"account_id": str(account_id)})
        await banking.record_sync_result(
            session, account_id, status="credentials", error=AUTH_REFUSED, synced_at=None
        )
        await _connection_state(session, account_id, "failed", AUTH_REFUSED)
        await _retry_series(session, account_id, unreachable=False)
        await session.commit()
        return Synced(account_id, "credentials")
    try:
        balances = await _balances(key, secret)
    except ExchangeError as exc:
        status = sync_status(exc)
        log.warning(
            "kraken sync failed", extra={"account_id": str(account_id), "sync_status": status}
        )
        # Nothing to fix on finpanel's side: the page says what to do next.
        error = SYNC_UNAVAILABLE if status == "error" else refusal(exc).detail
        await banking.record_sync_result(
            session, account_id, status=status, error=error, synced_at=None
        )
        if status == "credentials":
            await _connection_state(session, account_id, "failed", error)
        await _retry_series(session, account_id, unreachable=isinstance(exc, ExchangeUnavailable))
        await session.commit()
        return Synced(account_id, status)
    result = await apply_balances(session, settings, pricing, account_id, household_id, balances)
    status = await _mark_synced(session, account_id, result)
    await _retry_series(session, account_id, unreachable=False)
    await session.commit()
    await price_new(session, pricing, household_id, result.new_instruments)
    return Synced(account_id, status, result)


async def _reseal_keys(session: AsyncSession, reseal: Reseal) -> None:
    """A master-key rotation's step (`settings.service.rotate_master_key`): every Kraken key
    and secret sealed again under the new data key, each bound to its account and column."""
    for connection in (
        await session.execute(select(ExchangeConnection).with_for_update())
    ).scalars():
        connection.key_encrypted = reseal(
            connection.key_encrypted, aad(connection.account_id, "key")
        )
        connection.secret_encrypted = reseal(
            connection.secret_encrypted, aad(connection.account_id, "secret")
        )


SECRET_COLUMNS = SecretColumns(
    columns=("exchange_connection.key_encrypted", "exchange_connection.secret_encrypted"),
    reseal=_reseal_keys,
)
