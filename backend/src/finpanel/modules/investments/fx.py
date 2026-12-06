"""FX from the European Central Bank's reference rates, for any base currency.

The ECB publishes one figure per currency per working day: how many units of it one euro buys
(`per_eur`). finpanel keeps those in `fx_rate` and derives every pair through EUR, so a household
can use any currency the ECB quotes as its base. This file is the only one that knows the ECB's
URLs and file layouts. Rates are exact Decimals, never floats.
"""

from __future__ import annotations

import asyncio
import csv
import io
import logging
import time
import zipfile
from collections.abc import Awaitable, Callable, Iterable
from dataclasses import dataclass
from datetime import date, datetime, timedelta
from decimal import Decimal

import httpx
from defusedxml import DefusedXmlException, ElementTree
from sqlalchemy import func, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from finpanel.core.http import request
from finpanel.modules.investments.models import FxRate
from finpanel.modules.investments.pricing._common import DEADLINE_S, TIMEOUT_S, decimal

DAILY_URL = "https://www.ecb.europa.eu/stats/eurofxref/eurofxref-daily.xml"
RECENT_URL = "https://www.ecb.europa.eu/stats/eurofxref/eurofxref-hist-90d.xml"
HISTORY_URL = "https://www.ecb.europa.eu/stats/eurofxref/eurofxref-hist.zip"
# Weekends and holidays have no fixing: a day's rate is the newest one up to this far back.
LOOKBACK_DAYS = 7
# Rates whose newest day is older than this are caught up (`catch_up`): a Friday fixing read
# on a Monday is not.
STALE_AFTER = timedelta(days=3)
# The 90-day file covers a gap up to this long; a longer one takes the whole history.
RECENT_SPAN = timedelta(days=85)
MONEY = Decimal("0.0001")
# Rows per INSERT, to stay under the driver's parameter limit on the full history.
BATCH = 2000
MAX_HISTORY_BYTES = 50_000_000
# What the ECB may send, decoded: its XML files are a few KB to a few hundred, the history zip
# about 1 MB; a little room either way.
MAX_XML_BYTES = 5_000_000
MAX_ZIP_BYTES = 20_000_000
# An on-demand download runs at most this often per process (`load_on_demand`), and again a
# minute after one the ECB didn't answer.
ON_DEMAND_EVERY_S = 300
ON_DEMAND_RETRY_S = 60

log = logging.getLogger("finpanel.investments")


class FxUnavailable(Exception):  # noqa: N818
    """The ECB did not answer, or sent something finpanel can't read. Carries no body."""


class EcbSource:
    def __init__(self, *, client: httpx.AsyncClient | None = None) -> None:
        self._owns_client = client is None
        self._client = client or httpx.AsyncClient(timeout=TIMEOUT_S)

    async def aclose(self) -> None:
        if self._owns_client:
            await self._client.aclose()

    async def _get(self, url: str, max_bytes: int = MAX_XML_BYTES) -> bytes:
        try:
            response = await request(
                self._client,
                "GET",
                url,
                max_bytes=max_bytes,
                deadline=DEADLINE_S,
                timeout=TIMEOUT_S,
            )
        except httpx.HTTPError:
            raise FxUnavailable("The ECB did not answer") from None
        if response.status_code != 200:
            raise FxUnavailable(f"The ECB answered {response.status_code}")
        return response.content

    @staticmethod
    def _days(content: bytes) -> dict[date, dict[str, Decimal]]:
        """The rates of each `<Cube time="...">` in an ECB XML file."""
        try:
            root = ElementTree.fromstring(content)
        except (ElementTree.ParseError, DefusedXmlException):
            raise FxUnavailable("The ECB sent a file finpanel can't read") from None
        days: dict[date, dict[str, Decimal]] = {}
        for node in root.iter():
            if not node.get("time"):
                continue
            try:
                day = date.fromisoformat(node.get("time", ""))
            except ValueError:
                raise FxUnavailable("The ECB sent a file finpanel can't read") from None
            rates = days.setdefault(day, {})
            for cube in node:
                code, value = cube.get("currency"), decimal(cube.get("rate"))
                if code and len(code) == 3 and value is not None and value > 0:
                    rates[code.upper()] = value
        return days

    async def daily(self) -> tuple[date, dict[str, Decimal]]:
        """The latest fixing: the day the file says it is for, and `{"USD": 1.1023, ...}`."""
        days = self._days(await self._get(DAILY_URL))
        if not days:
            raise FxUnavailable("The ECB sent a file finpanel can't read")
        day = max(days)
        return day, days[day]

    async def recent(self) -> dict[date, dict[str, Decimal]]:
        """The last 90 days' fixings, in the daily file's layout: what a gap of a few days or
        weeks needs, without the whole history."""
        days = self._days(await self._get(RECENT_URL))
        if not days:
            raise FxUnavailable("The ECB sent a file finpanel can't read")
        return days

    async def history(self) -> dict[date, dict[str, Decimal]]:
        """Every day since 1999: the zip holds one CSV, `Date,USD,JPY,...`; a currency not
        quoted that day is an empty cell or `N/A`."""
        content = await self._get(HISTORY_URL, MAX_ZIP_BYTES)
        try:
            with zipfile.ZipFile(io.BytesIO(content)) as archive:
                names = [i for i in archive.infolist() if i.filename.lower().endswith(".csv")]
                if not names or names[0].file_size > MAX_HISTORY_BYTES:
                    raise FxUnavailable("The ECB sent a file finpanel can't read")
                text = archive.read(names[0]).decode("utf-8-sig")
            reader = csv.reader(io.StringIO(text))
            header = [h.strip().upper() for h in next(reader)]
            days: dict[date, dict[str, Decimal]] = {}
            for row in reader:
                if not row:
                    continue
                day = date.fromisoformat(row[0].strip())
                rates: dict[str, Decimal] = {}
                for code, cell in zip(header[1:], row[1:], strict=False):
                    value = decimal(cell) if cell.strip().upper() != "N/A" else None
                    if len(code) == 3 and value is not None and value > 0:
                        rates[code] = value
                days[day] = rates
        except (zipfile.BadZipFile, ValueError, StopIteration, UnicodeDecodeError):
            raise FxUnavailable("The ECB sent a file finpanel can't read") from None
        return days


# How every caller builds its source. The test suite swaps in a fake (`fake_ecb`).
FACTORY: Callable[[], EcbSource] = EcbSource


async def _upsert(session: AsyncSession, rows: list[tuple[date, str, Decimal]]) -> int:
    for i in range(0, len(rows), BATCH):
        chunk = rows[i : i + BATCH]
        stmt = insert(FxRate).values([{"day": d, "currency": c, "per_eur": v} for d, c, v in chunk])
        stmt = stmt.on_conflict_do_update(
            constraint="fx_rate_day_currency_uq",
            # A fetch that brings the same day again still says when rates were last fetched.
            set_={"per_eur": stmt.excluded.per_eur, "updated_at": func.now()},
        )
        await session.execute(stmt)
    return len(rows)


async def _store(session: AsyncSession, days: dict[date, dict[str, Decimal]]) -> int:
    rows = [(d, c, v) for d, rates in days.items() for c, v in rates.items()]
    return await _upsert(session, rows) if rows else 0


async def _fetch[T](read: Callable[[EcbSource], Awaitable[T]]) -> T:
    source = FACTORY()
    try:
        return await read(source)
    finally:
        aclose = getattr(source, "aclose", None)
        if aclose is not None:
            await aclose()


async def refresh_rates(session: AsyncSession, *, full: bool) -> int:
    """Store the ECB's rates: all of history when `full`, else today's. Returns rows written.
    The daily file is stored under its own date, which can lag the day the run happens."""
    if full:
        return await _store(session, await _fetch(lambda source: source.history()))
    day, rates = await _fetch(lambda source: source.daily())
    return await _store(session, {day: rates})


async def newest_day(session: AsyncSession) -> date | None:
    """The newest day any rate is stored for; None while `fx_rate` is empty."""
    return (await session.execute(select(func.max(FxRate.day)))).scalar_one()


async def newest_fetch(session: AsyncSession) -> datetime | None:
    """When rates were last stored (each write stamps `updated_at`); None while empty."""
    return (await session.execute(select(func.max(FxRate.updated_at)))).scalar_one()


def is_stale(newest: date | None, today: date) -> bool:
    """Whether rates whose newest day is `newest` need catching up (`catch_up`)."""
    return newest is None or today - newest > STALE_AFTER


async def behind(session: AsyncSession, day: date) -> bool:
    """Whether the stored rates stop before `day`'s lookback: none stored at all, or none in
    the week up to it and none after. A day the rates already run past is not behind: a hole
    there is the ECB's (a currency it stopped quoting), not a fetch that stalled."""
    newest = await newest_day(session)
    return newest is None or newest < day - timedelta(days=LOOKBACK_DAYS)


@dataclass(frozen=True)
class CatchUp:
    written: int
    # The first day the rates were missing for, when the fetch brought newer days than were
    # stored: the snapshots from it on were written without them. None for a first load.
    gap_from: date | None


async def catch_up(session: AsyncSession, today: date) -> CatchUp:
    """Fill the rates up to the ECB's newest when they are stale (`is_stale`): the whole history
    while none is stored or the gap is longer than the 90-day file, else that file. Nothing
    when they are recent. Flushes; the caller commits."""
    newest = await newest_day(session)
    if not is_stale(newest, today):
        return CatchUp(0, None)
    if newest is None or today - newest > RECENT_SPAN:
        days = await _fetch(lambda source: source.history())
    else:
        days = await _fetch(lambda source: source.recent())
    written = await _store(session, days)
    if newest is None or not any(day > newest for day in days):
        return CatchUp(written, None)
    return CatchUp(written, newest + timedelta(days=1))


async def missing_currencies(
    session: AsyncSession, currencies: Iterable[str]
) -> tuple[bool, set[str]]:
    """Whether `fx_rate` is empty, and which of these currencies (EUR aside) have no rate on
    any day. Each fixing stores every currency the ECB quotes, so once rates are loaded a
    currency with none is one the ECB doesn't quote at all."""
    wanted = {c.upper() for c in currencies} - {"EUR"}
    empty = (await session.execute(select(FxRate.id).limit(1))).first() is None
    if empty or not wanted:
        return empty, set(wanted) if empty else set()
    known = set(
        (
            await session.execute(
                select(FxRate.currency).where(FxRate.currency.in_(wanted)).distinct()
            )
        ).scalars()
    )
    return False, wanted - known


_on_demand_lock: asyncio.Lock | None = None
# When the last on-demand download ran, and whether the ECB answered it.
_on_demand_at: float | None = None
_on_demand_ok = True

# What a caught-up gap queues: the snapshots' recompute from its first day (`valuation`'s, which
# imports this module).
OnGap = Callable[[AsyncSession, date], Awaitable[object]]


def reset_on_demand() -> None:
    """Forget the last on-demand download (tests, which run many event loops)."""
    global _on_demand_lock, _on_demand_at, _on_demand_ok
    _on_demand_lock, _on_demand_at, _on_demand_ok = None, None, True


async def load_on_demand(
    factory: async_sessionmaker[AsyncSession], *, today: date, on_gap: OnGap | None = None
) -> bool:
    """Catch the rates up now (`catch_up`), in a session and transaction of its own (never the
    caller's): for a buy recorded before the first scheduled fetch, or after one stalled. At
    most once every `ON_DEMAND_EVERY_S` per process, a minute after a failed try, and one at a
    time: concurrent previews wait for the one in flight rather than start their own. A gap
    it fills is handed to `on_gap` in the same transaction.

    Returns False when the ECB didn't answer (now, or the try this cools down from), so the
    caller can say so; True otherwise, though the rates may still lack what was wanted."""
    global _on_demand_lock, _on_demand_at, _on_demand_ok
    if _on_demand_lock is None:
        _on_demand_lock = asyncio.Lock()
    async with _on_demand_lock:
        now = time.monotonic()
        wait = ON_DEMAND_EVERY_S if _on_demand_ok else ON_DEMAND_RETRY_S
        if _on_demand_at is not None and now - _on_demand_at < wait:
            return _on_demand_ok
        _on_demand_at = now
        async with factory() as own:
            try:
                caught = await catch_up(own, today)
            except FxUnavailable as exc:
                # The message carries a status code at most, never a body (`EcbSource._get`).
                log.warning("ecb rates unavailable", extra={"cause": str(exc)})
                _on_demand_ok = False
                return False
            if caught.gap_from is not None and on_gap is not None:
                await on_gap(own, caught.gap_from)
            await own.commit()
        _on_demand_ok = True
        return True


async def _per_eur(session: AsyncSession, day: date, currency: str) -> Decimal | None:
    if currency == "EUR":
        return Decimal(1)
    return (
        await session.execute(
            select(FxRate.per_eur)
            .where(
                FxRate.currency == currency,
                FxRate.day <= day,
                FxRate.day >= day - timedelta(days=LOOKBACK_DAYS),
            )
            .order_by(FxRate.day.desc())
            .limit(1)
        )
    ).scalar_one_or_none()


async def rate(session: AsyncSession, day: date, from_ccy: str, to_ccy: str) -> Decimal | None:
    """How many `to_ccy` one `from_ccy` buys on `day`, at full precision; None when either side
    has no rate within the last week (never a made-up zero or one)."""
    src, dst = from_ccy.upper(), to_ccy.upper()
    if src == dst:
        return Decimal(1)
    src_per_eur = await _per_eur(session, day, src)
    dst_per_eur = await _per_eur(session, day, dst)
    if src_per_eur is None or dst_per_eur is None:
        return None
    return dst_per_eur / src_per_eur


async def rates_between(
    session: AsyncSession, currencies: Iterable[str], to_ccy: str, start: date, end: date
) -> dict[tuple[date, str], Decimal | None]:
    """`rate(day, currency, to_ccy)` for every currency and every day from `start` to `end`,
    in one query: what a run of days reads, instead of two queries per day and currency."""
    dst = to_ccy.upper()
    wanted = {c.upper() for c in currencies}
    if not wanted or start > end:
        return {}
    quoted = (wanted | {dst}) - {"EUR"}
    rows = (
        await session.execute(
            select(FxRate.currency, FxRate.day, FxRate.per_eur).where(
                FxRate.currency.in_(quoted),
                FxRate.day.between(start - timedelta(days=LOOKBACK_DAYS), end),
            )
        )
    ).tuples()
    by_currency: dict[str, dict[date, Decimal]] = {c: {} for c in quoted}
    for currency, day, per_eur in rows:
        by_currency[currency][day] = per_eur

    def per_eur_on(currency: str, day: date) -> Decimal | None:
        if currency == "EUR":
            return Decimal(1)
        known = by_currency[currency]
        for back in range(LOOKBACK_DAYS + 1):
            found = known.get(day - timedelta(days=back))
            if found is not None:
                return found
        return None

    out: dict[tuple[date, str], Decimal | None] = {}
    day = start
    while day <= end:
        dst_per_eur = per_eur_on(dst, day)
        for src in wanted:
            if src == dst:
                out[(day, src)] = Decimal(1)
                continue
            src_per_eur = per_eur_on(src, day)
            out[(day, src)] = (
                None if src_per_eur is None or dst_per_eur is None else dst_per_eur / src_per_eur
            )
        day += timedelta(days=1)
    return out


async def convert(
    session: AsyncSession, day: date, amount: Decimal, from_ccy: str, to_ccy: str
) -> Decimal | None:
    """`amount` in `to_ccy`, rounded to 4 places; None without a rate."""
    factor = await rate(session, day, from_ccy, to_ccy)
    return None if factor is None else (amount * factor).quantize(MONEY)
