"""Which listing each line of a broker's statement is.

The household's own instruments come first (Ruling 70): a line whose lots are already in the
chosen account, or whose ISIN or Yahoo symbol (after the market maps below) is an instrument's,
is that instrument, and nothing about it leaves finpanel. Otherwise Yahoo alone is asked, never
CoinGecko. A line with an ISIN on a known market: its ISIN and its name, once each (Ruling 87).
Any other: its ISIN, then its ticker on Yahoo's market, then its name, until one answers.

Only an exact match is pre-chosen: the household's instrument, the broker's own symbol on the
broker's own market, or the ISIN's fund on that market. Anything else is offered for the person
to choose, the broker's market first.
"""

from __future__ import annotations

import asyncio
import logging
import uuid
from collections.abc import Iterable, Sequence
from dataclasses import dataclass, replace
from typing import Literal

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from finpanel.modules.investments.importers.statement import Lot, Position
from finpanel.modules.investments.instruments import listing_of
from finpanel.modules.investments.models import Holding, Instrument, LedgerEntry
from finpanel.modules.investments.pricing.provider import Listing, PriceError
from finpanel.modules.investments.pricing.service import Pricing

log = logging.getLogger("finpanel.investments")

Broker = Literal["xtb", "degiro"]

# XTB's ticker suffix -> Yahoo's ("" is a US listing, which Yahoo writes bare).
XTB_SUFFIXES = {
    "US": "",
    "DE": ".DE",
    "UK": ".L",
    "NL": ".AS",
    "FR": ".PA",
    "ES": ".MC",
    "IT": ".MI",
    "PL": ".WA",
    "CH": ".SW",
    "BE": ".BR",
    "PT": ".LS",
    "DK": ".CO",
    "SE": ".ST",
    "NO": ".OL",
    "FI": ".HE",
}
# DEGIRO's exchange codes -> Yahoo's suffix.
DEGIRO_EXCHANGES = {
    "XET": ".DE",
    "TDG": ".DE",
    "EAM": ".AS",
    "LSE": ".L",
    "EPA": ".PA",
    "MIL": ".MI",
    "NDQ": "",
    "NSY": "",
    "NYSE": "",
    "NASDAQ": "",
}
# Lines searched at once.
CONCURRENCY = 4


@dataclass(frozen=True)
class Match:
    candidates: tuple[Listing, ...]
    # The pre-chosen candidate: only an exact match.
    selected: int | None

    @property
    def certain(self) -> bool:
        return self.selected is not None


NO_MATCH = Match((), None)


def suffix(position: Position, broker: Broker) -> str | None:
    """Yahoo's suffix for the line's market ("" for a US one); None when it isn't known."""
    hint = (position.exchange_hint or "").strip().upper()
    if not hint:
        return None
    return (XTB_SUFFIXES if broker == "xtb" else DEGIRO_EXCHANGES).get(hint)


def yahoo_symbol(position: Position, broker: Broker) -> str | None:
    """The broker's ticker as Yahoo writes it (XTB's "VUAA.DE" stays, "AAPL.US" is "AAPL",
    "VOD.UK" is "VOD.L"); None without a ticker or a known market."""
    if broker != "xtb" or not position.symbol_hint:
        return None
    base, dot, _ = position.symbol_hint.strip().upper().rpartition(".")
    market = suffix(position, broker)
    if not dot or not base or market is None:
        return None
    return base + market


def _yahoo_suffix(symbol: str | None) -> str | None:
    if not symbol:
        return None
    base, dot, tail = symbol.upper().rpartition(".")
    return "." + tail if dot and base else ""


def _exact(found: Sequence[Listing], position: Position, broker: Broker) -> int | None:
    """The broker's own symbol on its own market, when exactly one listing is."""
    wanted = yahoo_symbol(position, broker)
    if wanted is not None:
        hits = [i for i, f in enumerate(found) if (f.yahoo_symbol or "").upper() == wanted]
    else:
        market = suffix(position, broker)
        isin = position.isin
        if market is None or isin is None:
            return None
        hits = [
            i
            for i, f in enumerate(found)
            if f.isin == isin and _yahoo_suffix(f.yahoo_symbol) == market
        ]
    return hits[0] if len(hits) == 1 else None


def _lot_ids(lots: Iterable[Lot]) -> dict[str, set[str]]:
    ids: dict[str, set[str]] = {}
    for lot in lots:
        ids.setdefault(lot.position_key, set()).add(lot.external_id)
    return ids


class Local:
    """The household's instruments, read once, and which ones the account's lots are in."""

    def __init__(
        self, owned: list[Instrument], imported: dict[str, set[uuid.UUID]] | None = None
    ) -> None:
        self.owned = owned
        # External id -> the instruments whose holding in the account has it.
        self.imported = imported or {}

    @classmethod
    async def load(
        cls,
        session: AsyncSession,
        household_id: uuid.UUID,
        account_id: uuid.UUID | None = None,
    ) -> Local:
        owned = list(
            (
                await session.execute(
                    select(Instrument)
                    .where(Instrument.household_id == household_id, Instrument.kind != "crypto")
                    .order_by(Instrument.created_at, Instrument.id)
                )
            ).scalars()
        )
        imported: dict[str, set[uuid.UUID]] = {}
        if account_id is not None:
            rows = await session.execute(
                select(LedgerEntry.external_id, Holding.instrument_id)
                .join(Holding, Holding.id == LedgerEntry.holding_id)
                .where(Holding.account_id == account_id, LedgerEntry.external_id.is_not(None))
            )
            for external_id, instrument_id in rows.tuples():
                if external_id is not None:
                    imported.setdefault(external_id, set()).add(instrument_id)
        return cls(owned, imported)

    def match(self, position: Position, broker: Broker, lot_ids: set[str]) -> Match | None:
        """The household's own instrument for the line, or None when it has none."""
        by_id = {i.id: i for i in self.owned}
        # A re-import: the line's lots are already in one of the account's holdings.
        found = {i for ext in lot_ids for i in self.imported.get(ext, ())}
        if len(found) == 1 and (only := found.pop()) in by_id:
            return Match((listing_of(by_id[only]),), 0)
        candidates: list[Instrument] = []
        if position.isin:
            candidates = [i for i in self.owned if i.isin == position.isin]
        wanted = yahoo_symbol(position, broker)
        if not candidates and wanted is not None:
            candidates = [i for i in self.owned if (i.yahoo_symbol or "").upper() == wanted]
        if not candidates:
            return None
        listings = tuple(listing_of(i) for i in candidates)
        if len(listings) == 1:
            return Match(listings, 0)
        return Match(listings, _exact(listings, position, broker))


def _queries(position: Position, broker: Broker) -> list[str]:
    """What Yahoo is asked, in order: the ISIN, the ticker on Yahoo's market (or bare), the
    name."""
    out: list[str] = []
    if position.isin:
        out.append(position.isin)
    if position.symbol_hint:
        hint = position.symbol_hint.strip()
        ticker = yahoo_symbol(position, broker) or hint.rpartition(".")[0] or hint
        if ticker:
            out.append(ticker)
    if position.name.strip():
        out.append(position.name.strip())
    return list(dict.fromkeys(out))


def _long_name(listing: Listing) -> str:
    return " ".join(listing.name.split()).casefold()


def _identity(listing: Listing) -> tuple[str, str, str]:
    return (listing.kind, listing.symbol, listing.exchange)


async def _ask(pricing: Pricing, query: str) -> list[Listing]:
    """Yahoo's answer; a source that fails counts as nothing found."""
    try:
        return await pricing.search_listings(query)
    except PriceError:
        return []


async def _by_isin_and_name(
    pricing: Pricing, position: Position, broker: Broker, isin: str, market: str
) -> Match:
    """Ruling 87. Yahoo answers an ISIN with one listing of the fund, often not the broker's
    market (an ISIN traded on Xetra comes back as London's dollar line), so the line's name is
    asked too: the fund's other markets, the broker's among them. One search of each.

    The candidates: the ISIN's first, then the name's, each once; those on the broker's market
    first. Pre-chosen: an ISIN result on the broker's market; else the one listing there whose
    long name is an ISIN result's (the same fund on the broker's market), which takes the
    ISIN. Otherwise none."""
    queries = [isin] + ([position.name.strip()] if position.name.strip() else [])
    by_isin, *rest = await asyncio.gather(*(_ask(pricing, q) for q in queries))
    by_name = rest[0] if rest else []
    seen = {_identity(f) for f in by_isin}
    fund = {_long_name(f) for f in by_isin}
    merged = list(by_isin)
    for found in by_name:
        if _identity(found) in seen:
            continue
        seen.add(_identity(found))
        same_fund = _long_name(found) in fund
        # The same fund on another market: the same ISIN.
        merged.append(replace(found, isin=isin) if same_fund and found.isin is None else found)
    if not merged:
        return NO_MATCH
    on_market = [f for f in merged if _yahoo_suffix(f.yahoo_symbol) == market]
    ordered = on_market + [f for f in merged if f not in on_market]
    wanted = yahoo_symbol(position, broker)
    picks = [f for f in on_market if wanted and (f.yahoo_symbol or "").upper() == wanted]
    if not picks:
        picks = [f for f in on_market if f in by_isin]
    if not picks and fund:
        picks = [f for f in on_market if _long_name(f) in fund]
    selected = ordered.index(picks[0]) if len(picks) == 1 else None
    return Match(tuple(ordered), selected)


async def search(pricing: Pricing, position: Position, broker: Broker) -> Match:
    """Yahoo's listings for the line. With an ISIN and a known market, the ISIN and the name
    (`_by_isin_and_name`); otherwise the first query that finds any."""
    market = suffix(position, broker)
    if position.isin and market is not None:
        return await _by_isin_and_name(pricing, position, broker, position.isin, market)
    for query in _queries(position, broker):
        found = await _ask(pricing, query)
        if found:
            return Match(tuple(found), _exact(found, position, broker))
    return NO_MATCH


async def resolve_all(
    local: Local,
    pricing: Pricing | None,
    positions: Sequence[Position],
    lots: Iterable[Lot],
    broker: Broker,
    *,
    budget_s: float,
) -> list[Match]:
    """Every line's listings, the household's own first. The rest are searched at most
    `CONCURRENCY` at once, all within `budget_s`: a line not resolved by then has none."""
    ids = _lot_ids(lots)
    out: list[Match | None] = [local.match(p, broker, ids.get(p.key, set())) for p in positions]
    missing = [i for i, m in enumerate(out) if m is None]
    if missing and pricing is not None and budget_s > 0:
        gate = asyncio.Semaphore(CONCURRENCY)

        async def one(position: Position) -> Match:
            async with gate:
                return await search(pricing, position, broker)

        tasks = {i: asyncio.create_task(one(positions[i])) for i in missing}
        try:
            await asyncio.wait(tasks.values(), timeout=budget_s)
        finally:
            # Also when the request itself is cancelled: no search outlives the sources.
            late = sum(not task.done() for task in tasks.values())
            for task in tasks.values():
                task.cancel()
            await asyncio.gather(*tasks.values(), return_exceptions=True)
        failed: BaseException | None = None
        for i, task in tasks.items():
            if task.cancelled():
                continue
            if (exc := task.exception()) is not None:
                failed = failed or exc
            else:
                out[i] = task.result()
        if failed is not None:
            # Not a source's failure (`search` takes those): a fault, never hidden.
            raise failed
        if late:
            log.info("import lines not resolved in time", extra={"count": late})
    return [m if m is not None else NO_MATCH for m in out]
