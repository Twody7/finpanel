"""Kraken, read-only: connecting an account with a "Query Funds" key, and syncing it.

- **Connect.** One `BalanceEx` call proves the key before anything is stored; a refusal is
  said plainly with the next step. The key and the secret are encrypted with the data key
  (AAD `b"exchange.kraken"`), never returned and never logged. The account is banking's
  (`kind = "exchange"`, provider Kraken), in the first fiat Kraken returns, else the
  household's base currency. The same key connected twice is refused: its coins would count
  twice.
- **Units** live in the ledger (Ruling 94): each sync writes, per coin, the difference between
  Kraken's balance and the ledger as one entry dated that day (`ledger.record_exchange`).
  Staked and earn variants add to their coin's one holding (Ruling 97). A code with no coin
  behind it is an unpriced `other` instrument named after it: a visible line, never dropped.
- **Cash** is the fiat, summed into the account's currency at the day's ECB rate and recorded
  as the account's provider balance (Ruling 95). A fiat with no rate is left out and named.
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
from datetime import UTC, datetime
from decimal import Decimal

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
    ExchangePermissionError,
    ExchangeRateLimited,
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
from finpanel.modules.settings.service import DataKeyProvider, SettingsService

log = logging.getLogger("finpanel.investments")

JOB_NAME = "investments.kraken_sync"
# POST /investments/kraken, per client (main.py): each try hands a credential to Kraken.
CONNECT_PATH = "/api/v1/investments/kraken"
CONNECT_RATE_PER_HOUR = 10
PROVIDER = "kraken"
# Binds the ciphertexts to what they are: a Kraken key or secret, nothing else's.
AAD = b"exchange.kraken"
# What an unknown asset's `other` instrument is listed on.
EXCHANGE_NAME = "Kraken"
MONEY = Decimal("0.0001")
ZERO = Decimal(0)

# The spec's copy (§7): the problem, then the next step.
AUTH_REFUSED = (
    "Kraken refused the key. Create a key with only Query Funds ticked and paste both parts again."
)
NO_QUERY_FUNDS = (
    "This key can't query funds: tick Query Funds for it on Kraken (and nothing else), then "
    "paste both parts again."
)
UNAVAILABLE = "Kraken isn't answering: try again in a few minutes."
RATE_LIMITED = "Kraken is limiting requests: try again in a few minutes."
RATE_LIMITED_UNTIL = "Kraken is limiting requests: try again after {time} UTC."
ALREADY = "This Kraken key is connected already, to {name}: its coins would count twice."
NOT_KRAKEN = "Account not found"
NO_RATE = "No exchange rate for {currencies} yet: left out of the cash until there is one."
NOT_ASKED = "CoinGecko didn't answer about {codes}: they'll be added at the next sync."

# Builds the client for a key and its secret. Tests set a fake: nothing reaches Kraken.
FACTORY: Callable[[str, str], ExchangeClient] = KrakenClient


# Errors


def refusal(exc: ExchangeError) -> AppError:
    """What connecting says when Kraken refuses or doesn't answer: never the key, never a
    body. A rate limit carries when it ends (`retry_at`) when Kraken said."""
    if isinstance(exc, ExchangeAuthError):
        return Conflict(AUTH_REFUSED)
    if isinstance(exc, ExchangePermissionError):
        return Conflict(NO_QUERY_FUNDS)
    if isinstance(exc, ExchangeRateLimited):
        if exc.retry_at is not None:
            return Conflict(
                RATE_LIMITED_UNTIL.format(time=exc.retry_at.astimezone(UTC).strftime("%H:%M")),
                extra={"retry_at": exc.retry_at.isoformat()},
            )
        return Conflict(RATE_LIMITED)
    return Conflict(UNAVAILABLE)


def sync_status(exc: ExchangeError) -> str:
    """A failed sync's status, as bank sync names them: a key to replace is `credentials`."""
    if isinstance(exc, ExchangeAuthError | ExchangePermissionError):
        return "credentials"
    if isinstance(exc, ExchangeRateLimited):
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


async def _cash(
    session: AsyncSession, account_currency: str, fiat: dict[str, Decimal], result: ApplyResult
) -> Decimal:
    """The fiat in the account's currency, at today's ECB rate; a fiat without one is left out
    and named (`result.unrated`)."""
    day = valuation.today()
    total = ZERO
    for currency in sorted(fiat):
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
    # Which coin each is first: CoinGecko may be asked, and nothing is locked meanwhile.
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
    await banking.record_provider_balance(
        session, account.id, household_id, await _cash(session, account.currency, fiat, result)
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


def _encrypt(data_key: bytes, value: str) -> bytes:
    return crypto.encrypt(data_key, value.encode(), AAD)


def _decrypt(data_key: bytes, blob: bytes) -> str:
    return crypto.decrypt(data_key, blob, AAD).decode()


async def _connected_to(
    session: AsyncSession, keys: DataKeyProvider, household_id: uuid.UUID, key: str
) -> str | None:
    """The name of the household's account this key is connected to already, if any."""
    names = await banking.account_names(session, household_id)
    rows = (
        await session.execute(
            select(ExchangeConnection.account_id, ExchangeConnection.key_encrypted).where(
                ExchangeConnection.provider == PROVIDER,
                ExchangeConnection.account_id.in_(list(names)),
            )
        )
    ).tuples()
    data_key = await keys.get(session)
    for account_id, blob in rows:
        try:
            stored = _decrypt(data_key, blob)
        except crypto.DecryptionError:
            continue
        if hmac.compare_digest(stored.encode(), key.encode()):
            return names[account_id]
    return None


@dataclass(frozen=True)
class Connected:
    account_id: uuid.UUID
    result: ApplyResult


async def connect(
    session: AsyncSession,
    keys: DataKeyProvider,
    settings: SettingsService,
    pricing: Pricing,
    actor_id: uuid.UUID,
    household_id: uuid.UUID,
    *,
    display_name: str,
    key: SecretStr,
    secret: SecretStr,
) -> Connected:
    """Prove the key with one `BalanceEx` call, then store it encrypted, create the Kraken
    account and apply its first balances. Any refusal comes before anything is written. The
    key and secret stay `SecretStr` until here, and are unwrapped only to sign and to encrypt.
    Flushes; the caller commits, then prices the new coins (`price_new`)."""
    return await _connect(
        session,
        keys,
        settings,
        pricing,
        actor_id,
        household_id,
        display_name=display_name,
        key=key.get_secret_value(),
        secret=secret.get_secret_value(),
    )


async def _connect(
    session: AsyncSession,
    keys: DataKeyProvider,
    settings: SettingsService,
    pricing: Pricing,
    actor_id: uuid.UUID,
    household_id: uuid.UUID,
    *,
    display_name: str,
    key: str,
    secret: str,
) -> Connected:
    already = await _connected_to(session, keys, household_id, key)
    if already is not None:
        raise Conflict(ALREADY.format(name=already))
    try:
        balances = await _balances(key, secret)
    except ExchangeError as exc:
        log.info("kraken key refused", extra={"error": type(exc).__name__})
        raise refusal(exc) from None
    fiats = [symbol for symbol, is_fiat in (base_asset(b.asset) for b in balances) if is_fiat]
    currency = (
        fiats[0] if fiats else (await household_service.require_household(session)).base_currency
    )
    account = await banking.create_exchange_account(
        session,
        household_id=household_id,
        actor_id=actor_id,
        display_name=display_name,
        currency=currency,
    )
    data_key = await keys.get(session)
    session.add(
        ExchangeConnection(
            account_id=account.id,
            provider=PROVIDER,
            key_encrypted=_encrypt(data_key, key),
            secret_encrypted=_encrypt(data_key, secret),
            status="active",
        )
    )
    await session.flush()
    result = await apply_balances(session, settings, pricing, account.id, household_id, balances)
    await _mark_synced(session, account.id, result)
    await audit(
        session,
        "investments.exchange_connected",
        actor_user_id=actor_id,
        target_type="account",
        target_id=str(account.id),
        # Ids and counts only: never the key, the secret or what is held.
        metadata={"provider": PROVIDER, "holdings": result.holdings},
    )
    await session.flush()
    return Connected(account.id, result)


async def _kraken_account(
    session: AsyncSession, household_id: uuid.UUID, account_id: uuid.UUID
) -> None:
    """This household's Kraken account, or not found: another's is the same answer."""
    account = await banking.get_account(session, account_id, household_id)
    if account.kind != "exchange":
        raise NotFound(NOT_KRAKEN)


async def disconnect(
    session: AsyncSession, actor_id: uuid.UUID, household_id: uuid.UUID, account_id: uuid.UUID
) -> None:
    """Forget the key: the connection row only. The account, its cash and its holdings stay,
    and can be kept, archived or deleted like any other. Flushes; the caller commits."""
    await _kraken_account(session, household_id, account_id)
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
            metadata={"provider": PROVIDER},
        )
    await session.flush()


# Syncing


async def connected_accounts(
    session: AsyncSession, household_id: uuid.UUID | None = None
) -> list[uuid.UUID]:
    """The Kraken accounts with a key, not archived: what the sync walks (one household's, or
    every household's), oldest first."""
    query = (
        select(ExchangeConnection.account_id)
        .where(ExchangeConnection.provider == PROVIDER)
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
    active = await jobs_service.active_runs_by(session, JOB_NAME, "account_id")
    out: list[tuple[uuid.UUID, JobRunOut]] = []
    for account_id in await connected_accounts(session, household_id):
        run = active.get(str(account_id))
        if run is None:
            run = await jobs_service.enqueue(session, JOB_NAME, {"account_id": str(account_id)})
        out.append((account_id, jobs_service.run_out(run)))
    return out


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


CRASHED = "finpanel couldn't finish syncing Kraken: it will try again at the next sync."


async def record_crash(session: AsyncSession, account_id: uuid.UUID) -> None:
    """A sync that failed on finpanel's side: said on the account, as bank sync says it.
    Commits."""
    await banking.record_sync_result(
        session, account_id, status="error", error=CRASHED, synced_at=None
    )
    await session.commit()


async def sync_account(
    session: AsyncSession,
    keys: DataKeyProvider,
    settings: SettingsService,
    pricing: Pricing,
    account_id: uuid.UUID,
) -> Synced | None:
    """Sync one Kraken account: ask Kraken, then apply what it says. A refusal or no answer is
    recorded on the account (and a refused key on its connection) the way bank sync records
    one, leaving `last_synced_at` where it was. None when there is nothing to sync (no key, an
    archived or deleted account). Commits."""
    account = await banking.find_account(session, account_id)
    blobs = (
        await session.execute(
            select(ExchangeConnection.key_encrypted, ExchangeConnection.secret_encrypted).where(
                ExchangeConnection.account_id == account_id
            )
        )
    ).one_or_none()
    if account is None or account.kind != "exchange" or account.archived_at is not None:
        return None
    if blobs is None:
        return None
    household_id = account.household_id
    data_key = await keys.get(session)
    try:
        key, secret = (_decrypt(data_key, blob) for blob in blobs)
    except crypto.DecryptionError:
        # Stored under another data key: only a new key helps.
        log.warning("kraken key unreadable", extra={"account_id": str(account_id)})
        await banking.record_sync_result(
            session, account_id, status="credentials", error=AUTH_REFUSED, synced_at=None
        )
        await session.commit()
        return Synced(account_id, "credentials")
    # Nothing is held while Kraken is asked.
    await session.commit()
    try:
        balances = await _balances(key, secret)
    except ExchangeError as exc:
        status = sync_status(exc)
        log.warning(
            "kraken sync failed", extra={"account_id": str(account_id), "sync_status": status}
        )
        error = refusal(exc).detail
        await banking.record_sync_result(
            session, account_id, status=status, error=error, synced_at=None
        )
        if status == "credentials":
            await _connection_state(session, account_id, "failed", error)
        await session.commit()
        return Synced(account_id, status)
    result = await apply_balances(session, settings, pricing, account_id, household_id, balances)
    status = await _mark_synced(session, account_id, result)
    await _connection_state(session, account_id, "active", None)
    await session.commit()
    await price_new(session, pricing, household_id, result.new_instruments)
    return Synced(account_id, status, result)
