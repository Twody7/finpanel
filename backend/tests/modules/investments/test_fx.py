"""FX from the ECB's reference rates: the rows `fx_rate` keeps, and the adapter that reads the
ECB's two files (inline sample bodies over httpx.MockTransport)."""

from __future__ import annotations

import io
import logging
import zipfile
from datetime import date
from decimal import Decimal

import httpx
import pytest
from fastapi import FastAPI
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from finpanel.modules.household.models import Household
from finpanel.modules.investments import fx
from finpanel.modules.investments.models import FxRate

from .conftest import FakeEcb


async def _seed(db: AsyncSession, day: date, **per_eur: str) -> None:
    for currency, value in per_eur.items():
        db.add(FxRate(day=day, currency=currency, per_eur=Decimal(value)))
    await db.flush()


async def test_a_weekend_day_uses_fridays_rate(db: AsyncSession) -> None:
    await _seed(db, date(2026, 10, 23), USD="1.10")  # a Friday
    assert await fx.rate(db, date(2026, 10, 25), "EUR", "USD") == Decimal("1.10")


async def test_a_eur_listing_is_valued_in_a_usd_household(db: AsyncSession) -> None:
    await _seed(db, date(2026, 10, 23), USD="1.10")
    assert await fx.convert(db, date(2026, 10, 23), Decimal("100"), "EUR", "USD") == Decimal(
        "110.0000"
    )
    assert await fx.convert(db, date(2026, 10, 23), Decimal("110"), "USD", "EUR") == Decimal(
        "100.0000"
    )


async def test_cross_rates_go_through_eur(db: AsyncSession) -> None:
    await _seed(db, date(2026, 10, 23), USD="1.10", GBP="0.85")
    got = await fx.rate(db, date(2026, 10, 23), "USD", "GBP")
    assert got is not None
    assert round(got, 10) == round(Decimal("0.85") / Decimal("1.10"), 10)


async def test_same_currency_needs_no_rate(db: AsyncSession) -> None:
    assert await fx.rate(db, date(2026, 10, 23), "CHF", "CHF") == Decimal(1)


async def test_no_rate_within_a_week_is_none_not_zero(db: AsyncSession) -> None:
    await _seed(db, date(2026, 10, 1), USD="1.10")
    assert await fx.rate(db, date(2026, 10, 23), "EUR", "USD") is None
    assert await fx.convert(db, date(2026, 10, 23), Decimal("5"), "EUR", "USD") is None
    assert await fx.rate(db, date(2026, 10, 23), "EUR", "XYZ") is None


async def test_the_history_file_backfills_every_listed_currency(
    db: AsyncSession, fake_ecb: FakeEcb
) -> None:
    fake_ecb.days = {
        date(2026, 10, 22): {"USD": Decimal("1.1023"), "JPY": Decimal("160.5")},
        date(2026, 10, 21): {"USD": Decimal("1.1000")},
    }
    assert await fx.refresh_rates(db, full=True) == 3
    assert fake_ecb.calls == ["history"]
    # Running it again upserts, it does not duplicate.
    fake_ecb.days[date(2026, 10, 22)]["USD"] = Decimal("1.2000")
    assert await fx.refresh_rates(db, full=True) == 3
    rows = (await db.execute(select(FxRate))).scalars().all()
    assert len(rows) == 3
    usd = {r.day: r.per_eur for r in rows if r.currency == "USD"}
    assert usd[date(2026, 10, 22)] == Decimal("1.2")
    assert await fx.rate(db, date(2026, 10, 22), "EUR", "JPY") == Decimal("160.5")


async def test_a_daily_file_is_stored_under_its_own_date(
    db: AsyncSession, fake_ecb: FakeEcb
) -> None:
    # Run on a Saturday, the ECB's file is still Thursday's fixing.
    fake_ecb.today = {"USD": Decimal("1.1")}
    fake_ecb.today_on = date(2026, 10, 22)
    assert await fx.refresh_rates(db, full=False) == 1
    assert fake_ecb.calls == ["daily"]
    days = (await db.execute(select(FxRate.day))).scalars().all()
    assert days == [date(2026, 10, 22)]


DAILY = b"""<?xml version="1.0" encoding="UTF-8"?>
<gesmes:Envelope xmlns:gesmes="http://www.gesmes.org/xml/2002-08-01"
  xmlns="http://www.ecb.int/vocabulary/2002-08-01/eurofxref">
  <Cube><Cube time="2026-10-22">
    <Cube currency="USD" rate="1.1023"/><Cube currency="JPY" rate="160.52"/>
  </Cube></Cube>
</gesmes:Envelope>"""


def _hist_zip(csv: str) -> bytes:
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w") as z:
        z.writestr("eurofxref-hist.csv", csv)
    return buffer.getvalue()


async def test_the_source_reads_the_daily_xml() -> None:
    seen: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(str(request.url))
        return httpx.Response(200, content=DAILY)

    source = fx.EcbSource(client=httpx.AsyncClient(transport=httpx.MockTransport(handler)))
    assert await source.daily() == (
        date(2026, 10, 22),
        {"USD": Decimal("1.1023"), "JPY": Decimal("160.52")},
    )
    assert seen == ["https://www.ecb.europa.eu/stats/eurofxref/eurofxref-daily.xml"]


async def test_the_source_reads_the_history_zip_and_skips_blank_cells() -> None:
    csv = "Date,USD,JPY,BGN,\n2026-10-22,1.1023,160.5,N/A,\n2026-10-21,1.1,,1.95583,\n"

    def handler(request: httpx.Request) -> httpx.Response:
        assert request.url.path.endswith("eurofxref-hist.zip")
        return httpx.Response(200, content=_hist_zip(csv))

    source = fx.EcbSource(client=httpx.AsyncClient(transport=httpx.MockTransport(handler)))
    assert await source.history() == {
        date(2026, 10, 22): {"USD": Decimal("1.1023"), "JPY": Decimal("160.5")},
        date(2026, 10, 21): {"USD": Decimal("1.1"), "BGN": Decimal("1.95583")},
    }


async def test_the_source_reports_a_status_and_nothing_else() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(503, content=b"secret detail")

    source = fx.EcbSource(client=httpx.AsyncClient(transport=httpx.MockTransport(handler)))
    try:
        await source.daily()
    except fx.FxUnavailable as exc:
        assert str(exc) == "The ECB answered 503"
    else:
        raise AssertionError("expected FxUnavailable")


async def test_a_daily_file_with_an_entity_is_refused() -> None:
    bomb = b'<?xml version="1.0"?><!DOCTYPE x [<!ENTITY a "b">]><x>&a;</x>'

    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, content=bomb)

    source = fx.EcbSource(client=httpx.AsyncClient(transport=httpx.MockTransport(handler)))
    with pytest.raises(fx.FxUnavailable):
        await source.daily()


RECENT = b"""<?xml version="1.0" encoding="UTF-8"?>
<gesmes:Envelope xmlns:gesmes="http://www.gesmes.org/xml/2002-08-01"
  xmlns="http://www.ecb.int/vocabulary/2002-08-01/eurofxref">
  <Cube>
    <Cube time="2026-10-22"><Cube currency="USD" rate="1.1023"/></Cube>
    <Cube time="2026-10-21"><Cube currency="USD" rate="1.1"/><Cube currency="JPY" rate="160.5"/>
    </Cube>
  </Cube>
</gesmes:Envelope>"""


async def test_the_source_reads_the_90_day_xml() -> None:
    seen: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(str(request.url))
        return httpx.Response(200, content=RECENT)

    source = fx.EcbSource(client=httpx.AsyncClient(transport=httpx.MockTransport(handler)))
    assert await source.recent() == {
        date(2026, 10, 22): {"USD": Decimal("1.1023")},
        date(2026, 10, 21): {"USD": Decimal("1.1"), "JPY": Decimal("160.5")},
    }
    assert seen == ["https://www.ecb.europa.eu/stats/eurofxref/eurofxref-hist-90d.xml"]


# Catching up after a gap

TODAY = date(2026, 10, 23)


async def test_rates_ten_days_old_are_caught_up_from_the_90_day_file(
    db: AsyncSession, fake_ecb: FakeEcb
) -> None:
    await _seed(db, date(2026, 10, 13), USD="1.10")
    fake_ecb.days = {
        date(2026, 10, 13): {"USD": Decimal("1.10")},
        date(2026, 10, 22): {"USD": Decimal("1.20")},
    }
    assert await fx.rate(db, TODAY, "EUR", "USD") is None
    caught = await fx.catch_up(db, TODAY)
    assert fake_ecb.calls == ["recent"]
    # The gap starts the day after the newest rate finpanel had.
    assert (caught.written, caught.gap_from) == (2, date(2026, 10, 14))
    assert await fx.rate(db, TODAY, "EUR", "USD") == Decimal("1.20")


async def test_rates_older_than_the_90_day_file_are_caught_up_from_the_whole_history(
    db: AsyncSession, fake_ecb: FakeEcb
) -> None:
    await _seed(db, date(2026, 6, 1), USD="1.10")
    fake_ecb.days = {date(2026, 10, 22): {"USD": Decimal("1.20")}}
    caught = await fx.catch_up(db, TODAY)
    assert fake_ecb.calls == ["history"]
    assert caught.gap_from == date(2026, 6, 2)


async def test_rates_three_days_old_need_no_catch_up(db: AsyncSession, fake_ecb: FakeEcb) -> None:
    # Friday's fixing read on a Monday.
    await _seed(db, date(2026, 10, 20), USD="1.10")
    caught = await fx.catch_up(db, TODAY)
    assert (caught.written, caught.gap_from, fake_ecb.calls) == (0, None, [])


async def test_a_catch_up_that_brings_no_newer_day_names_no_gap(
    db: AsyncSession, fake_ecb: FakeEcb
) -> None:
    # A long holiday: the ECB has published nothing since.
    await _seed(db, date(2026, 10, 16), USD="1.10")
    fake_ecb.days = {date(2026, 10, 16): {"USD": Decimal("1.10")}}
    caught = await fx.catch_up(db, TODAY)
    assert fake_ecb.calls == ["recent"]
    assert caught.gap_from is None


async def test_an_empty_table_is_filled_from_the_whole_history_with_no_gap(
    db: AsyncSession, fake_ecb: FakeEcb
) -> None:
    fake_ecb.days = {date(2026, 10, 22): {"USD": Decimal("1.20")}}
    caught = await fx.catch_up(db, TODAY)
    assert fake_ecb.calls == ["history"]
    assert (caught.written, caught.gap_from) == (1, None)


async def test_behind_means_no_rate_on_or_after_the_lookback_of_the_day(db: AsyncSession) -> None:
    assert await fx.behind(db, TODAY) is True  # nothing stored
    await _seed(db, date(2026, 10, 13), USD="1.10")
    assert await fx.behind(db, TODAY) is True
    # A backdated day the stored rates already cover is not behind: a hole there is the ECB's.
    assert await fx.behind(db, date(2026, 1, 12)) is False
    await _seed(db, date(2026, 10, 16), USD="1.10")
    assert await fx.behind(db, TODAY) is False


# The on-demand download


async def test_a_failed_download_logs_its_cause_and_is_retried_after_a_minute(
    app: FastAPI,
    household: Household,
    fake_ecb: FakeEcb,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    async def down() -> dict[date, dict[str, Decimal]]:
        raise fx.FxUnavailable("The ECB answered 503")

    fake_ecb.history = down  # type: ignore[method-assign]
    clock = [1000.0]
    monkeypatch.setattr(fx.time, "monotonic", lambda: clock[0])
    caplog.set_level(logging.WARNING, logger="finpanel.investments")
    factory = app.state.session_factory

    assert await fx.load_on_demand(factory, today=TODAY) is False
    causes = [getattr(r, "cause", None) for r in caplog.records]
    assert "The ECB answered 503" in causes
    clock[0] += 30
    assert await fx.load_on_demand(factory, today=TODAY) is False  # still cooling down
    assert fake_ecb.calls == []  # `down` replaced the recording method
    clock[0] += 31
    calls: list[str] = []

    async def up() -> dict[date, dict[str, Decimal]]:
        calls.append("history")
        return {date(2026, 10, 22): {"USD": Decimal("1.2")}}

    fake_ecb.history = up  # type: ignore[method-assign]
    assert await fx.load_on_demand(factory, today=TODAY) is True
    assert calls == ["history"]
    # After a success, the next five minutes ask nothing and say the rates are loaded.
    clock[0] += 120
    assert await fx.load_on_demand(factory, today=TODAY) is True
    assert calls == ["history"]


async def test_an_answer_too_large_once_decoded_is_unavailable() -> None:
    import gzip

    def bomb(_request: httpx.Request) -> httpx.Response:
        # The daily file is a few KB: a valid one padded past 5 MB is refused.
        padded = DAILY.replace(b"<Cube>", b"<!--" + b"0" * 6_000_000 + b"--><Cube>", 1)
        assert padded != DAILY
        return httpx.Response(
            200, content=gzip.compress(padded), headers={"Content-Encoding": "gzip"}
        )

    source = fx.EcbSource(client=httpx.AsyncClient(transport=httpx.MockTransport(bomb)))
    with pytest.raises(fx.FxUnavailable):
        await source.daily()
