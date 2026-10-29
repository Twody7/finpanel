"""Which listing each line of a broker's statement is.

The household's own instruments come first (Ruling 70): a line whose lots are already in the
chosen account, or whose ISIN or Yahoo symbol (after the market maps below) is an instrument's,
is that instrument, and nothing about it leaves finpanel. Otherwise Yahoo alone is asked, never
CoinGecko. A line with an ISIN on a known market: its ISIN and its name, once each (Ruling 87).
Any other: its ISIN, then its ticker on Yahoo's market, then its name, until one answers on the
broker's market (at most two searches; the answers offered together, that market first).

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
from finpanel.modules.investments.pricing.provider import Hit, Listing, PriceError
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
# New currency reads (one chart request each) per line, beside its one or two searches.
READS_PER_LINE = 5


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
    """The broker's ticker as Yahoo writes it (XTB's "ABCD.DE" stays, "AAPL.US" is "AAPL",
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


def _long_name(hit: Hit) -> str:
    return " ".join(hit.name.split()).casefold()


async def _ask(pricing: Pricing, query: str) -> list[Hit]:
    """Yahoo's results, without their currencies; a source that fails counts as nothing."""
    try:
        return await pricing.find_listings(query)
    except PriceError:
        return []


class Reads:
    """The results' currency reads for one preview (Yahoo's search gives none: each costs a
    chart request). A symbol is read once, whichever line asks, also while another line's read
    of it is in flight. At most `READS_PER_LINE` new reads per line."""

    def __init__(self, pricing: Pricing) -> None:
        self.pricing = pricing
        self._reads: dict[str, asyncio.Task[Listing | None]] = {}

    def free(self, hit: Hit) -> bool:
        """Whether completing the result costs no new request."""
        return hit.currency is not None or hit.yahoo_symbol in self._reads

    async def complete(self, hit: Hit) -> Listing | None:
        if hit.currency is not None:
            return await self.pricing.complete_listing(hit)
        task = self._reads.get(hit.yahoo_symbol)
        if task is None:
            task = asyncio.create_task(self.pricing.complete_listing(hit))
            self._reads[hit.yahoo_symbol] = task
        # Shielded: one line giving up never cancels a read another line waits on.
        listing = await asyncio.shield(task)
        # The same security, whichever query found it first; this one's ISIN wins when given.
        if listing is not None and hit.isin is not None and listing.isin != hit.isin:
            listing = replace(listing, isin=hit.isin)
        return listing

    async def complete_some(
        self, hits: Sequence[Hit], left: int = READS_PER_LINE
    ) -> dict[str, Listing]:
        """The results, most wanted first, read while the line's `left` reads last; a result
        past that is left out unless completing it is free."""
        chosen: list[Hit] = []
        for hit in hits:
            if self.free(hit):
                chosen.append(hit)
            elif left > 0:
                chosen.append(hit)
                left -= 1
        done = await asyncio.gather(*(self.complete(h) for h in chosen))
        return {h.yahoo_symbol: listing for h, listing in zip(chosen, done, strict=True) if listing}

    async def close(self) -> None:
        for task in self._reads.values():
            task.cancel()
        await asyncio.gather(*self._reads.values(), return_exceptions=True)


async def _by_isin_and_name(
    reads: Reads, position: Position, broker: Broker, isin: str, market: str
) -> Match:
    """Ruling 87. Yahoo answers an ISIN with one listing of the fund, often not the broker's
    market (an ISIN traded on Xetra comes back as London's dollar line), so the line's name is
    asked too: the fund's other markets, the broker's among them. One search of each.

    The candidates: the ISIN's first, then the name's, each once; those on the broker's market
    first. Pre-chosen: an ISIN result on the broker's market; else the one listing there whose
    long name is an ISIN result's (the same fund on the broker's market), which takes the
    ISIN. Otherwise none.

    Only the results that can matter have their currency read: the ISIN's, then the name's on
    the broker's market, then the others while the line's reads last (`Reads`)."""
    queries = [isin] + ([position.name.strip()] if position.name.strip() else [])
    by_isin, *rest = await asyncio.gather(*(_ask(reads.pricing, q) for q in queries))
    by_name = rest[0] if rest else []
    fund = {_long_name(h) for h in by_isin}
    merged: dict[str, Hit] = {h.yahoo_symbol: h for h in by_isin}
    for hit in by_name:
        if hit.yahoo_symbol not in merged:
            # The same fund on another market: the same ISIN.
            same_fund = hit.isin is None and _long_name(hit) in fund
            merged[hit.yahoo_symbol] = replace(hit, isin=isin) if same_fund else hit
    hits = list(merged.values())
    on_market = [h for h in hits if _yahoo_suffix(h.yahoo_symbol) == market]
    from_isin = {h.yahoo_symbol for h in by_isin}
    wanted = [
        *(h for h in hits if h.yahoo_symbol in from_isin),
        *(h for h in on_market if h.yahoo_symbol not in from_isin),
        *(h for h in hits if h.yahoo_symbol not in from_isin and h not in on_market),
    ]
    listings = await reads.complete_some(wanted)
    ordered = [
        h for h in on_market + [h for h in hits if h not in on_market] if h.yahoo_symbol in listings
    ]
    if not ordered:
        return NO_MATCH
    shown = [h for h in on_market if h.yahoo_symbol in listings]
    symbol = yahoo_symbol(position, broker)
    picks = [h for h in shown if symbol and h.yahoo_symbol.upper() == symbol]
    if not picks:
        picks = [h for h in shown if h.yahoo_symbol in from_isin]
    if not picks and fund:
        picks = [h for h in shown if _long_name(h) in fund]
    selected = ordered.index(picks[0]) if len(picks) == 1 else None
    return Match(tuple(listings[h.yahoo_symbol] for h in ordered), selected)


def _first_wanted(hits: Sequence[Hit], position: Position, broker: Broker) -> list[Hit]:
    """The broker's own symbol first, then its market's, then the rest."""
    symbol = yahoo_symbol(position, broker)
    market = suffix(position, broker)

    def rank(hit: Hit) -> int:
        if symbol and hit.yahoo_symbol.upper() == symbol:
            return 0
        return 1 if market is not None and _yahoo_suffix(hit.yahoo_symbol) == market else 2

    return sorted(hits, key=rank)


async def search(reads: Reads, position: Position, broker: Broker) -> Match:
    """Yahoo's listings for the line. With an ISIN and a known market, the ISIN and the name
    (`_by_isin_and_name`); otherwise the first query whose listings include one on the
    broker's market, or the first two. Either way, at most `READS_PER_LINE` new currency reads
    for the line."""
    market = suffix(position, broker)
    if position.isin and market is not None:
        return await _by_isin_and_name(reads, position, broker, position.isin, market)
    # A ticker Yahoo writes differently (a share class) may find only another market's
    # listing, or one Yahoo can't read (delisted): then the next query is asked too, and the
    # answers are offered together, the broker's market first. At most two searches, and the
    # line's reads shared between them.
    hits: list[Hit] = []
    found: list[Listing] = []
    left = READS_PER_LINE
    for query in _queries(position, broker)[:2]:
        seen = {h.yahoo_symbol for h in hits}
        hits += [h for h in await _ask(reads.pricing, query) if h.yahoo_symbol not in seen]
        ranked = _first_wanted(hits, position, broker)
        costly = sum(1 for h in ranked if not reads.free(h))
        listings = await reads.complete_some(ranked, left)
        left -= min(costly, left)
        found = [listings[h.yahoo_symbol] for h in ranked if h.yahoo_symbol in listings]
        if found and (
            market is None or any(_yahoo_suffix(f.yahoo_symbol) == market for f in found)
        ):
            break
    return Match(tuple(found), _exact(found, position, broker)) if found else NO_MATCH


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
        reads = Reads(pricing)

        async def one(position: Position) -> Match:
            async with gate:
                return await search(reads, position, broker)

        tasks = {i: asyncio.create_task(one(positions[i])) for i in missing}
        try:
            await asyncio.wait(tasks.values(), timeout=budget_s)
        finally:
            # Also when the request itself is cancelled: no search outlives the sources.
            late = sum(not task.done() for task in tasks.values())
            for task in tasks.values():
                task.cancel()
            await asyncio.gather(*tasks.values(), return_exceptions=True)
            await reads.close()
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
