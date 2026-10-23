"""FX from the European Central Bank's reference rates, for any base currency.

The ECB publishes one figure per currency per working day: how many units of it one euro buys
(`per_eur`). finpanel keeps those in `fx_rate` and derives every pair through EUR, so a household
can use any currency the ECB quotes as its base. This file is the only one that knows the ECB's
URLs and file layouts. Rates are exact Decimals, never floats.
"""

from __future__ import annotations

import csv
import io
import zipfile
from collections.abc import Callable
from datetime import date, timedelta
from decimal import Decimal

import httpx
from defusedxml import DefusedXmlException, ElementTree
from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from finpanel.modules.investments.models import FxRate
from finpanel.modules.investments.pricing._common import TIMEOUT_S, decimal

DAILY_URL = "https://www.ecb.europa.eu/stats/eurofxref/eurofxref-daily.xml"
HISTORY_URL = "https://www.ecb.europa.eu/stats/eurofxref/eurofxref-hist.zip"
# Weekends and holidays have no fixing: a day's rate is the newest one up to this far back.
LOOKBACK_DAYS = 7
MONEY = Decimal("0.0001")
# Rows per INSERT, to stay under the driver's parameter limit on the full history.
BATCH = 2000
MAX_HISTORY_BYTES = 50_000_000


class FxUnavailable(Exception):  # noqa: N818
    """The ECB did not answer, or sent something finpanel can't read. Carries no body."""


class EcbSource:
    def __init__(self, *, client: httpx.AsyncClient | None = None) -> None:
        self._owns_client = client is None
        self._client = client or httpx.AsyncClient(timeout=TIMEOUT_S)

    async def aclose(self) -> None:
        if self._owns_client:
            await self._client.aclose()

    async def _get(self, url: str) -> bytes:
        try:
            response = await self._client.get(url, timeout=TIMEOUT_S)
        except httpx.HTTPError:
            raise FxUnavailable("The ECB did not answer") from None
        if response.status_code != 200:
            raise FxUnavailable(f"The ECB answered {response.status_code}")
        return response.content

    async def daily(self) -> tuple[date, dict[str, Decimal]]:
        """The latest fixing: the day the file says it is for, and `{"USD": 1.1023, ...}`."""
        content = await self._get(DAILY_URL)
        try:
            root = ElementTree.fromstring(content)
        except (ElementTree.ParseError, DefusedXmlException):
            raise FxUnavailable("The ECB sent a file finpanel can't read") from None
        rates: dict[str, Decimal] = {}
        day: date | None = None
        for node in root.iter():
            if node.get("time"):
                try:
                    day = date.fromisoformat(node.get("time", ""))
                except ValueError:
                    raise FxUnavailable("The ECB sent a file finpanel can't read") from None
            code, value = node.get("currency"), decimal(node.get("rate"))
            if code and len(code) == 3 and value is not None and value > 0:
                rates[code.upper()] = value
        if day is None:
            raise FxUnavailable("The ECB sent a file finpanel can't read")
        return day, rates

    async def history(self) -> dict[date, dict[str, Decimal]]:
        """Every day since 1999: the zip holds one CSV, `Date,USD,JPY,...`; a currency not
        quoted that day is an empty cell or `N/A`."""
        content = await self._get(HISTORY_URL)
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
            constraint="fx_rate_day_currency_uq", set_={"per_eur": stmt.excluded.per_eur}
        )
        await session.execute(stmt)
    return len(rows)


async def refresh_rates(session: AsyncSession, *, full: bool, today: date | None = None) -> int:
    """Store the ECB's rates: all of history when `full`, else today's. Returns rows written.
    The daily file is stored under the day the run happens (its own date can lag a holiday)."""
    source = FACTORY()
    try:
        if full:
            history = await source.history()
            rows = [(d, c, v) for d, rates in history.items() for c, v in rates.items()]
        else:
            day, today_rates = await source.daily()
            rows = [(day, c, v) for c, v in today_rates.items()]
    finally:
        aclose = getattr(source, "aclose", None)
        if aclose is not None:
            await aclose()
    return await _upsert(session, rows) if rows else 0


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


async def convert(
    session: AsyncSession, day: date, amount: Decimal, from_ccy: str, to_ccy: str
) -> Decimal | None:
    """`amount` in `to_ccy`, rounded to 4 places; None without a rate."""
    factor = await rate(session, day, from_ccy, to_ccy)
    return None if factor is None else (amount * factor).quantize(MONEY)
