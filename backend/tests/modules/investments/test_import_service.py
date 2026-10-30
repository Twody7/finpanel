"""The import's preview and commit: resolving each line to a listing, then writing its lots,
the gap against the broker's units, and the cash, all in one transaction.

Statements are built here as the parsers would return them (invented instruments and figures);
the parsers themselves are tested in test_import_xtb.py and test_import_degiro.py. Every test
lists `household` before `db` (see test_ledger.py).
"""

from __future__ import annotations

import asyncio
import base64
import uuid
from datetime import date
from decimal import Decimal
from typing import Any

import pytest
from sqlalchemy import delete as sa_delete
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from finpanel.core.audit import AuditLog
from finpanel.core.errors import Conflict, NotFound
from finpanel.modules.banking import service as banking
from finpanel.modules.banking.models import Account
from finpanel.modules.household.models import Household, HouseholdChild
from finpanel.modules.investments import instruments, jobs, ledger, valuation
from finpanel.modules.investments.errors import Unprocessable
from finpanel.modules.investments.importers import resolve
from finpanel.modules.investments.importers import service as imports
from finpanel.modules.investments.importers.statement import Lot, Position, Statement
from finpanel.modules.investments.models import FxRate, Holding, Instrument, LedgerEntry
from finpanel.modules.investments.pricing.provider import Hit, Listing
from finpanel.modules.investments.schemas import (
    BrokerImportCommitIn,
    BrokerImportCommitOut,
    BrokerImportPreviewOut,
)
from finpanel.modules.jobs.models import JobRun
from finpanel.modules.settings.service import DataKeyProvider, SettingsService
from tests.conftest import MASTER_KEY
from tests.modules.investments.conftest import FakePricing
from tests.modules.investments.conftest import listing as make_listing

ACTOR = uuid.uuid4()
TODAY = date(2026, 10, 23)


@pytest.fixture(autouse=True)
def _clock(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(valuation, "today", lambda: TODAY)


@pytest.fixture(autouse=True)
def _pricing(fake_pricing: FakePricing) -> FakePricing:
    """Nothing here reaches a price source."""
    return fake_pricing


@pytest.fixture
def svc(db: AsyncSession) -> SettingsService:
    return SettingsService(db, DataKeyProvider(base64.b64decode(MASTER_KEY)))


@pytest.fixture
async def broker(household: Household, db: AsyncSession) -> Account:
    return await banking.create_manual_account(
        db,
        household_id=household.id,
        actor_id=ACTOR,
        display_name="Test broker",
        manual_kind="broker_cash",
        currency="EUR",
        amount=Decimal("1000.0000"),
    )


# Builders


def position(
    key: str,
    *,
    name: str | None = None,
    symbol: str | None = None,
    isin: str | None = None,
    exchange: str | None = None,
    units: str = "3",
    currency: str | None = None,
    kind: Any = "etf",
) -> Position:
    return Position(
        key=key,
        name=name or f"Example {key}",
        symbol_hint=symbol,
        isin=isin,
        exchange_hint=exchange,
        kind_hint=kind,
        units=Decimal(units),
        currency=currency,
    )


def xtb_position(ticker: str, units: str = "3") -> Position:
    """An XTB line: its ticker is its key and its hint, its market the ticker's suffix."""
    return position(ticker, symbol=ticker, exchange=ticker.rsplit(".", 1)[1], units=units)


def lot(
    key: str,
    external_id: str,
    day: date,
    units: str,
    price: str | None = None,
    *,
    type: Any = "buy",
    fees: str | None = None,
    fees_currency: str | None = None,
) -> Lot:
    return Lot(
        position_key=key,
        external_id=external_id,
        day=day,
        units=Decimal(units),
        price=None if price is None else Decimal(price),
        fees=None if fees is None else Decimal(fees),
        cash_amount=None,
        type=type,
        fees_currency=fees_currency,
    )


def statement(
    positions: list[Position],
    lots: list[Lot],
    *,
    broker: Any = "xtb",
    cash: str | None = None,
    currency: str = "EUR",
    start: date | None = date(2025, 1, 1),
    end: date | None = date(2025, 9, 30),
) -> Statement:
    return Statement(
        broker=broker,
        account_currency=currency,
        positions=tuple(positions),
        lots=tuple(lots),
        cash=None if cash is None else Decimal(cash),
        start_day=start,
        end_day=end,
    )


ALPHA = make_listing(name="Alpha World ETF", symbol="ALPW", yahoo_symbol="ALPW.DE")
ALPHA_AMS = make_listing(
    name="Alpha World ETF", symbol="ALPW", exchange="AMS", yahoo_symbol="ALPW.AS", av_symbol=None
)


async def _local(db: AsyncSession, household: Household, item: Listing = ALPHA) -> Instrument:
    return await instruments.get_or_create_instrument(db, household.id, item)


async def _preview(
    db: AsyncSession,
    svc: SettingsService,
    household: Household,
    st: Statement,
    account: Account | None = None,
) -> BrokerImportPreviewOut:
    return await imports.preview(
        db, svc, household.id, st, account_id=None if account is None else account.id
    )


def body_from(
    preview: BrokerImportPreviewOut,
    *,
    account: Account | None = None,
    new_account: dict[str, str] | None = None,
    cash: bool = True,
    owners: dict[str, uuid.UUID] | None = None,
    listings: dict[str, Listing] | None = None,
    skip: tuple[str, ...] = (),
) -> BrokerImportCommitIn:
    """What the review sends: each line on its selected listing (or the one given), every lot of
    the lines kept, each lot's owner by its key."""
    positions = []
    for p in preview.positions:
        if p.key in skip:
            continue
        if listings and p.key in listings:
            chosen: dict[str, Any] = vars(listings[p.key]).copy()
        else:
            assert p.selected is not None, f"{p.key} has no listing selected"
            chosen = p.candidates[p.selected].model_dump(exclude={"exchange_name"})
        positions.append({"key": p.key, "listing": chosen, "units": str(p.units)})
    lots = [
        {
            "position_key": item.position_key,
            "external_id": item.external_id,
            "day": item.day.isoformat(),
            "type": item.type,
            "units": str(item.units),
            "price": None if item.price is None else str(item.price),
            "currency": item.currency,
            "fees": None if item.fees is None else str(item.fees),
            "fees_currency": item.fees_currency,
            "owner_child_id": (owners or {}).get(item.key),
        }
        for item in preview.lots
        if item.position_key not in skip
    ]
    return BrokerImportCommitIn.model_validate(
        {
            "broker": preview.broker,
            "account_id": None if account is None else account.id,
            "new_account": new_account,
            "cash": (
                {"amount": str(preview.cash), "currency": preview.account_currency}
                if cash and preview.cash is not None
                else None
            ),
            "start_day": preview.start_day,
            "end_day": preview.end_day,
            "positions": positions,
            "lots": lots,
        }
    )


async def _commit(
    db: AsyncSession,
    svc: SettingsService,
    household: Household,
    body: BrokerImportCommitIn,
    *,
    children_on: bool = False,
) -> BrokerImportCommitOut:
    return await imports.commit(db, svc, ACTOR, household.id, body, children_on=children_on)


async def _entries(db: AsyncSession, instrument_id: uuid.UUID) -> list[LedgerEntry]:
    return list(
        (
            await db.execute(
                select(LedgerEntry)
                .join(Holding, Holding.id == LedgerEntry.holding_id)
                .where(Holding.instrument_id == instrument_id)
                .order_by(LedgerEntry.day, LedgerEntry.external_id)
            )
        ).scalars()
    )


async def _queued(db: AsyncSession, job_name: str) -> list[dict[str, Any]]:
    rows = await db.execute(
        select(JobRun.payload)
        .where(JobRun.job_name == job_name, JobRun.status == "queued")
        .order_by(JobRun.created_at, JobRun.id)
    )
    return [dict(p) for p in rows.scalars()]


def _searches(fake: FakePricing) -> list[str]:
    return [c for c in fake.yahoo.calls if c == "search"]


class Queries:
    """Yahoo's search, answering by query and recording each one."""

    def __init__(self, answers: dict[str, list[Listing]] | None = None) -> None:
        self.answers = answers or {}
        self.asked: list[str] = []

    async def __call__(self, query: str) -> list[Listing]:
        self.asked.append(query)
        return list(self.answers.get(query, []))


# Resolving lines to listings


async def test_preview_preselects_only_an_exact_listing(
    household: Household, db: AsyncSession, svc: SettingsService, fake_pricing: FakePricing
) -> None:
    """Yahoo's answers are offered; only the broker's own symbol on the broker's own market is
    pre-chosen. CoinGecko is never asked (Ruling 70)."""
    fake_pricing.yahoo.results = [ALPHA_AMS, ALPHA]
    st = statement([xtb_position("ALPW.DE"), xtb_position("ALPW.PL")], [])
    out = await _preview(db, svc, household, st)
    exact, elsewhere = out.positions
    # The broker's market first, whatever Yahoo's order.
    assert [c.yahoo_symbol for c in exact.candidates] == ["ALPW.DE", "ALPW.AS"]
    assert (exact.selected, exact.certain) == (0, True)
    # Warsaw (.PL is .WA) isn't among them: both offered, neither chosen.
    assert len(elsewhere.candidates) == 2
    assert (elsewhere.selected, elsewhere.certain) == (None, False)
    assert fake_pricing.coingecko.calls == []


# Ruling 87: Yahoo answers an ISIN with one listing of the fund, often not the broker's market
# (invented fund; the shape is Yahoo's for a real one traded on Xetra).
FUND_ISIN = "IE00AAAA0042"
FUND = "Example Core World UCITS ETF USD (Acc)"
FUND_LINE = "EXAMPLE CORE WORLD UCITS ETF"


def _fund(symbol: str, exchange: str, yahoo: str, currency: str, **kw: Any) -> Listing:
    return make_listing(
        name=kw.pop("name", FUND), symbol=symbol, exchange=exchange, yahoo_symbol=yahoo,
        currency=currency, av_symbol=None, **kw,
    )  # fmt: skip


LONDON_USD = _fund("EXWD", "LSE", "EXWD.L", "USD", isin=FUND_ISIN)
BY_NAME = [
    _fund("EXWD", "AMS", "EXWD.AS", "EUR"),
    _fund("EXWE", "GER", "EXWE.DE", "EUR"),
    _fund("EXWD", "LSE", "EXWD.L", "USD"),
    _fund("EXWS", "MIL", "EXWS.MI", "EUR"),
    _fund("EXWS", "LSE", "EXWS.L", "GBP"),
]


def _fund_line(exchange: str = "XET") -> Position:
    return position(FUND_ISIN, name=FUND_LINE, isin=FUND_ISIN, exchange=exchange, currency="EUR")


async def _resolve(
    db: AsyncSession, svc: SettingsService, household: Household, queries: Queries
) -> Any:
    st = statement([_fund_line()], [], broker="degiro")
    (line,) = (await _preview(db, svc, household, st)).positions
    assert queries.asked == [FUND_ISIN, FUND_LINE]
    return line


async def test_an_isin_finds_the_same_fund_on_the_brokers_market_by_its_name(
    household: Household, db: AsyncSession, svc: SettingsService, fake_pricing: FakePricing
) -> None:
    """The ISIN gives London's dollar line only; the name gives Xetra's, with the same long
    name: that one is pre-chosen, listed first, and keeps the ISIN."""
    queries = Queries({FUND_ISIN: [LONDON_USD], FUND_LINE: BY_NAME})
    fake_pricing.yahoo.search = queries  # type: ignore[method-assign]
    line = await _resolve(db, svc, household, queries)
    symbols = [c.yahoo_symbol for c in line.candidates]
    # Xetra first; then the ISIN's own; then the name's others, each once.
    assert symbols == ["EXWE.DE", "EXWD.L", "EXWD.AS", "EXWS.MI", "EXWS.L"]
    assert (line.selected, line.certain) == (0, True)
    assert line.candidates[0].isin == FUND_ISIN and line.candidates[0].currency == "EUR"
    assert fake_pricing.coingecko.calls == []


async def test_another_fund_on_the_brokers_market_is_listed_first_but_not_chosen(
    household: Household, db: AsyncSession, svc: SettingsService, fake_pricing: FakePricing
) -> None:
    other = _fund("OTHW", "GER", "OTHW.DE", "EUR", name="Other World ETF")
    queries = Queries({FUND_ISIN: [LONDON_USD], FUND_LINE: [other, *BY_NAME[2:]]})
    fake_pricing.yahoo.search = queries  # type: ignore[method-assign]
    line = await _resolve(db, svc, household, queries)
    assert line.candidates[0].yahoo_symbol == "OTHW.DE"
    assert line.candidates[0].isin is None
    assert (line.selected, line.certain) == (None, False)


async def test_an_isin_result_on_the_brokers_market_stays_the_pick(
    household: Household, db: AsyncSession, svc: SettingsService, fake_pricing: FakePricing
) -> None:
    on_xetra = _fund("EXWD", "GER", "EXWD.DE", "EUR", isin=FUND_ISIN)
    queries = Queries({FUND_ISIN: [LONDON_USD, on_xetra], FUND_LINE: BY_NAME})
    fake_pricing.yahoo.search = queries  # type: ignore[method-assign]
    line = await _resolve(db, svc, household, queries)
    assert [c.yahoo_symbol for c in line.candidates][:2] == ["EXWD.DE", "EXWE.DE"]
    assert (line.selected, line.certain) == (0, True)


async def test_a_line_costs_two_searches_and_at_most_five_currency_reads(
    household: Household, db: AsyncSession, svc: SettingsService, fake_pricing: FakePricing
) -> None:
    """Yahoo's search gives no currency: each result read costs a chart request. Only those
    that can matter are read: the ISIN's, then the name's on the broker's market, then others
    while five last; the rest are left out."""
    elsewhere = [
        _fund(f"EX{i}", "PAR", f"EX{i}.PA", "EUR", name=f"Example fund {i}") for i in range(10)
    ]
    on_xetra = _fund("EXWE", "GER", "EXWE.DE", "EUR")
    queries = Queries({FUND_ISIN: [LONDON_USD], FUND_LINE: [*elsewhere, on_xetra]})
    fake_pricing.yahoo.search = queries  # type: ignore[method-assign]
    line = await _resolve(db, svc, household, queries)
    assert len(queries.asked) == 2
    read = fake_pricing.yahoo.completed
    assert len(read) == 5
    # The ISIN's and the broker's market's first, whatever Yahoo's order.
    assert read[:2] == ["EXWD.L", "EXWE.DE"]
    assert [c.yahoo_symbol for c in line.candidates] == ["EXWE.DE", "EXWD.L", *read[2:]]
    assert (line.selected, line.certain) == (0, True)


async def test_a_listing_seen_on_several_lines_is_read_once(
    household: Household, db: AsyncSession, svc: SettingsService, fake_pricing: FakePricing
) -> None:
    other_isin = "IE00AAAA0043"
    queries = Queries({FUND_ISIN: [LONDON_USD], other_isin: [LONDON_USD], FUND_LINE: BY_NAME[:2]})
    fake_pricing.yahoo.search = queries  # type: ignore[method-assign]
    lines = [_fund_line(), position(other_isin, name=FUND_LINE, isin=other_isin, exchange="XET")]
    out = await _preview(db, svc, household, statement(lines, [], broker="degiro"))
    read = fake_pricing.yahoo.completed
    assert sorted(read) == ["EXWD.AS", "EXWD.L", "EXWE.DE"]
    assert all(len(p.candidates) == 3 for p in out.positions)
    # Each line's own ISIN on the listing its own search found.
    assert [p.candidates[1].isin for p in out.positions] == [FUND_ISIN, other_isin]


async def test_the_search_goes_symbol_then_name_until_one_answers(
    household: Household, db: AsyncSession, svc: SettingsService, fake_pricing: FakePricing
) -> None:
    """An XTB line (no ISIN): its ticker on Yahoo's market, then its name."""
    queries = Queries({"Example Beta": [make_listing(symbol="BETA", yahoo_symbol="BETA")]})
    fake_pricing.yahoo.search = queries  # type: ignore[method-assign]
    st = statement([position("BETA.US", name="Example Beta", symbol="BETA.US", exchange="US")], [])
    (line,) = (await _preview(db, svc, household, st)).positions
    # .US is Yahoo's bare symbol.
    assert queries.asked == ["BETA", "Example Beta"]
    # Found by name, still on the broker's own symbol: the exact one.
    assert line.selected == 0 and line.certain


async def test_a_ticker_found_only_on_another_market_is_named_too(
    household: Household, db: AsyncSession, svc: SettingsService, fake_pricing: FakePricing
) -> None:
    """A broker's ticker Yahoo writes differently (a share class) finds only a listing on
    another market: the name is asked too, and the broker's market's listings come first.
    None is pre-chosen: the person picks."""
    abroad = make_listing(symbol="EXMCCL", exchange="SGO", yahoo_symbol="EXMCCL.SN")
    us = [
        make_listing(symbol="EXMC", exchange="NMS", yahoo_symbol="EXMC"),
        make_listing(symbol="EXMCL", exchange="NMS", yahoo_symbol="EXMCL"),
    ]
    queries = Queries({"EXMCC": [abroad], "Example Media Class C": [abroad, *us]})
    fake_pricing.yahoo.search = queries  # type: ignore[method-assign]
    line = position("EXMCC.US", name="Example Media Class C", symbol="EXMCC.US", exchange="US")
    (out,) = (await _preview(db, svc, household, statement([line], []))).positions
    assert queries.asked == ["EXMCC", "Example Media Class C"]
    assert [c.yahoo_symbol for c in out.candidates] == ["EXMC", "EXMCL", "EXMCCL.SN"]
    assert (out.selected, out.certain) == (None, False)


async def test_a_ticker_whose_listing_cant_be_read_is_named_too(
    household: Household, db: AsyncSession, svc: SettingsService, fake_pricing: FakePricing
) -> None:
    """The ticker finds a listing on the broker's market that Yahoo can't read (delisted):
    the name is asked too, and finds the live one."""
    dead = make_listing(symbol="EXOLD", exchange="NMS", yahoo_symbol="EXOLD")
    live = make_listing(symbol="EXNEW", exchange="NMS", yahoo_symbol="EXNEW")
    queries = Queries({"EXOLD": [dead], "Example Renamed": [live]})
    fake_pricing.yahoo.search = queries  # type: ignore[method-assign]
    complete = fake_pricing.yahoo.complete

    async def unreadable(hit: Hit) -> Listing | None:
        return None if hit.yahoo_symbol == "EXOLD" else await complete(hit)

    fake_pricing.yahoo.complete = unreadable  # type: ignore[method-assign]
    line = position("EXOLD.US", name="Example Renamed", symbol="EXOLD.US", exchange="US")
    (out,) = (await _preview(db, svc, household, statement([line], []))).positions
    assert queries.asked == ["EXOLD", "Example Renamed"]
    assert [c.yahoo_symbol for c in out.candidates] == ["EXNEW"]


async def test_an_isin_on_an_unknown_market_is_searched_then_named(
    household: Household, db: AsyncSession, svc: SettingsService, fake_pricing: FakePricing
) -> None:
    queries = Queries({FUND_LINE: BY_NAME})
    fake_pricing.yahoo.search = queries  # type: ignore[method-assign]
    st = statement([_fund_line(exchange="ZZZ")], [], broker="degiro")
    (line,) = (await _preview(db, svc, household, st)).positions
    assert queries.asked == [FUND_ISIN, FUND_LINE]
    assert len(line.candidates) == 5 and line.selected is None


async def test_a_household_instrument_is_matched_with_no_source_asked(
    household: Household, db: AsyncSession, svc: SettingsService, fake_pricing: FakePricing
) -> None:
    """The household's own instrument, by ISIN or by Yahoo symbol, is the match: nothing about
    the line leaves finpanel (Ruling 70)."""
    await _local(db, household)
    isin = "IE00AAAA0002"
    await _local(db, household, make_listing(symbol="GAMA", yahoo_symbol="GAMA.AS", isin=isin))
    st = statement(
        [xtb_position("ALPW.DE"), position(isin, isin=isin, exchange="EAM", currency="EUR")],
        [],
    )
    out = await _preview(db, svc, household, st)
    assert [(p.candidates[0].yahoo_symbol, p.selected, p.certain) for p in out.positions] == [
        ("ALPW.DE", 0, True),
        ("GAMA.AS", 0, True),
    ]
    assert fake_pricing.yahoo.calls == [] and fake_pricing.coingecko.calls == []


async def test_a_line_not_resolved_in_time_comes_back_with_no_candidates(
    household: Household,
    db: AsyncSession,
    svc: SettingsService,
    fake_pricing: FakePricing,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """At most four lines are searched at once, within the preview's budget."""
    monkeypatch.setattr(imports, "PREVIEW_BUDGET_S", 0.3)
    in_flight, most = 0, 0

    async def slow(query: str) -> list[Listing]:
        nonlocal in_flight, most
        in_flight += 1
        most = max(most, in_flight)
        try:
            await asyncio.sleep(0.1 if query.startswith("FAST") else 5)
            return [make_listing(symbol=query.split(".")[0], yahoo_symbol=query)]
        finally:
            in_flight -= 1

    fake_pricing.yahoo.search = slow  # type: ignore[method-assign]
    tickers = ["FAST1.DE", "SLOW1.DE", "SLOW2.DE", "SLOW3.DE", "SLOW4.DE", "SLOW5.DE"]
    out = await _preview(db, svc, household, statement([xtb_position(t) for t in tickers], []))
    by_key = {p.key: p for p in out.positions}
    assert by_key["FAST1.DE"].selected == 0
    assert all(by_key[t].candidates == [] and by_key[t].selected is None for t in tickers[1:])
    assert most <= 4


async def test_a_source_that_fails_leaves_the_line_to_choose(
    household: Household, db: AsyncSession, svc: SettingsService, fake_pricing: FakePricing
) -> None:
    from finpanel.modules.investments.pricing.provider import PriceUnavailable

    fake_pricing.yahoo.raise_on["search"] = [PriceUnavailable("down")] * 3
    (line,) = (
        await _preview(db, svc, household, statement([xtb_position("ALPW.DE")], []))
    ).positions
    assert line.candidates == [] and line.selected is None


def test_market_suffixes_map_to_yahoos() -> None:
    assert resolve.yahoo_symbol(xtb_position("ABC.US"), "xtb") == "ABC"
    assert resolve.yahoo_symbol(xtb_position("ABC.UK"), "xtb") == "ABC.L"
    assert resolve.yahoo_symbol(xtb_position("ABC.NL"), "xtb") == "ABC.AS"
    assert resolve.yahoo_symbol(xtb_position("ABC.XX"), "xtb") is None
    assert resolve.suffix(position("IE00AAAA0001", exchange="TDG"), "degiro") == ".DE"
    assert resolve.suffix(position("IE00AAAA0001", exchange="NDQ"), "degiro") == ""
    assert resolve.suffix(position("IE00AAAA0001", exchange="ZZZ"), "degiro") is None


async def test_preview_refuses_more_lines_than_one_import_takes(
    household: Household, db: AsyncSession, svc: SettingsService, fake_pricing: FakePricing
) -> None:
    many = [xtb_position(f"T{i}.DE") for i in range(201)]
    with pytest.raises(Unprocessable, match="200"):
        await _preview(db, svc, household, statement(many, []))
    lots = [lot("ALPW.DE", str(i), date(2025, 1, 2), "1") for i in range(2001)]
    with pytest.raises(Unprocessable, match="2,000"):
        await _preview(db, svc, household, statement([xtb_position("ALPW.DE")], lots))


# Pence and currencies


@pytest.mark.parametrize(
    ("currency", "stored"),
    [
        # Quoted in pounds on Yahoo (pence there, stored as GBP): XTB's 1234 is pence.
        ("GBP", Decimal("12.34")),
        # A London ETF quoted in dollars: XTB's price is dollars, as on any other market.
        ("USD", Decimal("1234")),
    ],
)
async def test_a_london_lines_price_is_read_by_the_chosen_listing(
    household: Household,
    db: AsyncSession,
    svc: SettingsService,
    broker: Account,
    currency: str,
    stored: Decimal,
) -> None:
    """Ruling 86 (to verify against a real XTB report): decided at commit, where the listing
    is known. The preview shows the price as XTB wrote it, in the listing's own currency."""
    london = make_listing(
        kind="stock", symbol="LDN", exchange="LSE", currency=currency, yahoo_symbol="LDN.L"
    )
    instrument = await _local(db, household, london)
    st = statement(
        [xtb_position("LDN.UK", units="10")], [lot("LDN.UK", "1", date(2025, 2, 3), "10", "1234")]
    )
    out = await _preview(db, svc, household, st, broker)
    (item,) = out.lots
    assert (item.price, item.currency) == (Decimal("1234"), None)
    await _commit(db, svc, household, body_from(out, account=broker, cash=False))
    (entry,) = await _entries(db, instrument.id)
    assert entry.price == stored


async def test_a_converted_price_too_large_to_store_is_left_out(
    household: Household, db: AsyncSession, svc: SettingsService, broker: Account
) -> None:
    """Never a 500: a price the column can't hold once converted is kept as none."""
    isin = "JP0000000001"
    instrument = await _local(
        db, household, make_listing(kind="stock", symbol="BIG", currency="JPY", isin=isin)
    )
    db.add(FxRate(day=date(2025, 2, 3), currency="JPY", per_eur=Decimal("160")))
    db.add(FxRate(day=date(2025, 2, 3), currency="USD", per_eur=Decimal("1")))
    await db.flush()
    st = statement(
        [position(isin, isin=isin, exchange="XET", currency="USD", units="1")],
        [lot(isin, "a:1", date(2025, 2, 3), "1", "900000000000000000.5", fees="1")],
        broker="degiro",
    )
    out = await _preview(db, svc, household, st, broker)
    await _commit(db, svc, household, body_from(out, account=broker, cash=False))
    (entry,) = await _entries(db, instrument.id)
    assert (entry.units, entry.price, entry.fees) == (Decimal("1"), None, None)


async def test_a_lot_in_another_currency_is_converted_at_its_days_rate_or_left_out(
    household: Household, db: AsyncSession, svc: SettingsService, broker: Account
) -> None:
    """A DEGIRO line in dollars on a euro listing: each lot's price and fees at its day's rate;
    a day with no rate keeps the units and loses the price, never the import."""
    isin = "US0000000003"
    instrument = await _local(db, household, make_listing(symbol="DLR", isin=isin))
    db.add(FxRate(day=date(2025, 2, 3), currency="USD", per_eur=Decimal("1.25")))
    await db.flush()
    st = statement(
        [position(isin, isin=isin, exchange="XET", currency="USD", units="3")],
        [
            lot(isin, "a:1", date(2025, 2, 3), "1", "10", fees="2.5", fees_currency="USD"),
            lot(isin, "b:1", date(2024, 1, 2), "2", "10", fees="1", fees_currency="EUR"),
        ],
        broker="degiro",
    )
    out = await _preview(db, svc, household, st, broker)
    await _commit(db, svc, household, body_from(out, account=broker, cash=False))
    early, late = await _entries(db, instrument.id)
    assert (late.price, late.fees) == (Decimal("8"), Decimal("2"))
    assert (early.units, early.price, early.fees) == (Decimal("2"), None, None)


# Committing


async def test_commit_creates_lots_with_owners_and_sets_cash(
    household: Household, db: AsyncSession, svc: SettingsService, broker: Account
) -> None:
    child = HouseholdChild(household_id=household.id, name="Kiddo")
    db.add(child)
    await db.flush()
    instrument = await _local(db, household)
    st = statement(
        [xtb_position("ALPW.DE")],
        [
            lot("ALPW.DE", "9001", date(2025, 2, 3), "1", "10"),
            lot("ALPW.DE", "9002", date(2025, 3, 4), "2", "12.25"),
        ],
        cash="845.10",
    )
    out = await _preview(db, svc, household, st, broker)
    first = next(item.key for item in out.lots if item.external_id == "9001")
    result = await _commit(
        db, svc, household, body_from(out, account=broker, owners={first: child.id}),
        children_on=True,
    )  # fmt: skip
    assert (result.account_id, result.holdings, result.entries, result.already) == (
        broker.id,
        1,
        2,
        0,
    )
    assert result.cash is not None and result.cash.amount == Decimal("845.1000")
    entries = await _entries(db, instrument.id)
    assert [(e.external_id, e.owner_child_id, e.units, e.price, e.source) for e in entries] == [
        ("9001", child.id, Decimal("1"), Decimal("10"), "import_xtb"),
        ("9002", None, Decimal("2"), Decimal("12.25"), "import_xtb"),
    ]
    # The cash is set once from the statement: no entry moves any.
    assert all(e.cash_amount is None for e in entries)
    assert await banking.manual_balance(db, broker.id) == Decimal("845.1000")
    actions = (
        await db.execute(select(AuditLog.action, AuditLog.metadata_).order_by(AuditLog.created_at))
    ).all()
    assert [a for a, _ in actions].count("investments.import_committed") == 1
    assert {"reason": "investments.import"} in [m for a, m in actions if a == "account.balance_set"]
    assert not any(a == "investments.entry_recorded" for a, _ in actions)


async def test_a_gap_against_the_brokers_units_becomes_an_opening_entry(
    household: Household, db: AsyncSession, svc: SettingsService, broker: Account
) -> None:
    """The broker shows 10 and the lots add up to 3: 7 starting units, the household's, on the
    line's earliest lot day (Ruling 72)."""
    instrument = await _local(db, household)
    st = statement(
        [xtb_position("ALPW.DE", units="10")],
        [
            lot("ALPW.DE", "9002", date(2025, 3, 4), "2", "12"),
            lot("ALPW.DE", "9001", date(2025, 2, 3), "1", "10"),
        ],
    )
    out = await _preview(db, svc, household, st, broker)
    (rec,) = out.reconciliation
    assert (rec.lots_units, rec.held_units, rec.statement_units, rec.gap) == (
        Decimal("3"), Decimal("0"), Decimal("10"), Decimal("7"),
    )  # fmt: skip
    result = await _commit(db, svc, household, body_from(out, account=broker))
    assert (result.entries, result.starting, result.edited) == (2, 1, 0)
    opening = next(e for e in await _entries(db, instrument.id) if e.type == "opening")
    assert (opening.day, opening.units, opening.price, opening.owner_child_id) == (
        date(2025, 2, 3), Decimal("7"), None, None,
    )  # fmt: skip
    assert opening.source == "import_xtb" and opening.external_id is None


async def test_the_gap_counts_what_the_account_already_holds(
    household: Household, db: AsyncSession, svc: SettingsService, broker: Account
) -> None:
    """A buy recorded by hand already holds 4 of the broker's 10: the opening is 3."""
    instrument = await _local(db, household)
    from finpanel.modules.investments.schemas import EntryIn

    await ledger.record(
        db,
        ACTOR,
        household.id,
        EntryIn(
            type="buy", instrument_id=instrument.id, account_id=broker.id,
            day=date(2025, 1, 2), units=Decimal("4"),
        ),
    )  # fmt: skip
    st = statement(
        [xtb_position("ALPW.DE", units="10")],
        [lot("ALPW.DE", "9001", date(2025, 2, 3), "3", "10")],
    )
    out = await _preview(db, svc, household, st, broker)
    assert out.positions[0].already_units == Decimal("4")
    assert out.reconciliation[0].gap == Decimal("3")
    await _commit(db, svc, household, body_from(out, account=broker))
    opening = next(e for e in await _entries(db, instrument.id) if e.type == "opening")
    assert opening.units == Decimal("3")


async def test_more_units_in_the_lots_than_the_broker_shows_is_a_unit_edit(
    household: Household, db: AsyncSession, svc: SettingsService, broker: Account
) -> None:
    instrument = await _local(db, household)
    st = statement(
        [xtb_position("ALPW.DE", units="1")],
        [lot("ALPW.DE", "9001", date(2025, 2, 3), "3", "10")],
    )
    out = await _preview(db, svc, household, st, broker)
    result = await _commit(db, svc, household, body_from(out, account=broker))
    assert (result.starting, result.edited) == (0, 1)
    edit = next(e for e in await _entries(db, instrument.id) if e.type == "adjust")
    assert (edit.day, edit.units, edit.price, edit.fees) == (
        date(2025, 9, 30), Decimal("-2"), None, None,
    )  # fmt: skip


async def test_committing_twice_adds_nothing(
    household: Household, db: AsyncSession, svc: SettingsService, broker: Account
) -> None:
    instrument = await _local(db, household)
    st = statement(
        [xtb_position("ALPW.DE", units="10")],
        [
            lot("ALPW.DE", "9001", date(2025, 2, 3), "1", "10"),
            lot("ALPW.DE", "9002", date(2025, 3, 4), "2", "12"),
        ],
        cash="500",
    )
    first = await _preview(db, svc, household, st, broker)
    await _commit(db, svc, household, body_from(first, account=broker))
    again = await _preview(db, svc, household, st, broker)
    assert [item.already for item in again.lots] == [True, True]
    assert again.reconciliation[0].gap == 0 and again.cash_before == Decimal("500.0000")
    result = await _commit(db, svc, household, body_from(again, account=broker))
    assert (result.entries, result.already, result.starting, result.edited) == (0, 2, 0, 0)
    assert len(await _entries(db, instrument.id)) == 3


async def test_record_import_skips_an_already_imported_external_id_and_counts_it(
    household: Household, db: AsyncSession, broker: Account
) -> None:
    instrument = await _local(db, household)

    def holding(*ids: str) -> ledger.ImportHolding:
        rows = tuple(
            ledger.ImportRow(i, date(2025, 2, 3), "buy", Decimal("1"), Decimal("10"), None, None)
            for i in ids
        )
        return ledger.ImportHolding(
            instrument.id, "ALPW", Decimal(len(ids)), rows, date(2025, 2, 3), date(2025, 9, 30)
        )

    one = await ledger.record_import(
        db, ACTOR, household.id, broker.id, [holding("a")], source="import_xtb"
    )
    two = await ledger.record_import(
        db, ACTOR, household.id, broker.id, [holding("a", "b")], source="import_xtb"
    )
    assert (one.entries, one.already) == (1, 0)
    assert (two.entries, two.already, two.openings, two.edits) == (1, 1, 0, 0)


async def test_two_fills_of_one_order_both_land(
    household: Household, db: AsyncSession, svc: SettingsService, broker: Account
) -> None:
    isin = "IE00AAAA0001"
    instrument = await _local(db, household, make_listing(symbol="ALPW", isin=isin))
    st = statement(
        [position(isin, isin=isin, exchange="XET", currency="EUR", units="3")],
        [
            lot(isin, "ord-1:aaaaaaaa", date(2025, 2, 3), "1", "10"),
            lot(isin, "ord-1:bbbbbbbb", date(2025, 2, 3), "2", "10.1"),
        ],
        broker="degiro",
    )
    out = await _preview(db, svc, household, st, broker)
    result = await _commit(db, svc, household, body_from(out, account=broker))
    assert result.entries == 2
    assert [e.source for e in await _entries(db, instrument.id)] == ["import_degiro"] * 2


async def test_a_lot_taking_units_below_zero_refuses_the_whole_import_naming_the_symbol(
    household: Household, db: AsyncSession, svc: SettingsService, broker: Account
) -> None:
    """A sale before anything was held, on any line, and nothing at all is written."""
    other = await _local(
        db, household, make_listing(symbol="OTHR", yahoo_symbol="OTHR.DE", isin="IE00AAAA0009")
    )
    isin = "IE00AAAA0001"
    await _local(db, household, make_listing(symbol="SELL", isin=isin, yahoo_symbol="SELL.DE"))
    st = statement(
        [
            position("IE00AAAA0009", isin="IE00AAAA0009", exchange="XET", units="1"),
            position(isin, isin=isin, exchange="XET", currency="EUR", units="1"),
        ],
        [
            lot("IE00AAAA0009", "o:1", date(2025, 2, 1), "1", "5"),
            lot(isin, "s:1", date(2025, 2, 3), "-2", "10", type="sell"),
            lot(isin, "b:1", date(2025, 2, 5), "3", "10"),
        ],
        broker="degiro",
    )
    out = await _preview(db, svc, household, st, broker)
    with pytest.raises(Conflict) as refused:
        await _commit(db, svc, household, body_from(out, account=broker))
    assert refused.value.detail == "SELL would go below zero units on 3 Feb 2025: check its lots"
    # Refused after the inserts: the caller rolls the whole transaction back, the other
    # line's lot with it.
    del other


async def test_cash_is_left_alone_without_cash_and_set_only_in_broker_cash(
    household: Household, db: AsyncSession, svc: SettingsService, broker: Account
) -> None:
    await _local(db, household)
    st = statement(
        [xtb_position("ALPW.DE", units="1")],
        [lot("ALPW.DE", "9001", date(2025, 2, 3), "1", "10")],
        cash="10",
    )
    out = await _preview(db, svc, household, st, broker)
    result = await _commit(db, svc, household, body_from(out, account=broker, cash=False))
    assert result.cash is None
    assert await banking.manual_balance(db, broker.id) == Decimal("1000.0000")
    wallet = await banking.create_manual_account(
        db,
        household_id=household.id,
        actor_id=ACTOR,
        display_name="Wallet",
        manual_kind="other",
        currency="EUR",
        amount=Decimal(0),
    )
    with pytest.raises(Conflict, match="broker"):
        await _preview(db, svc, household, st, wallet)
    with pytest.raises(Conflict, match="broker"):
        await _commit(db, svc, household, body_from(out, account=wallet))


async def test_cash_in_another_currency_than_the_accounts_is_refused(
    household: Household, db: AsyncSession, svc: SettingsService, broker: Account
) -> None:
    await _local(db, household)
    st = statement(
        [xtb_position("ALPW.DE", units="1")],
        [lot("ALPW.DE", "9001", date(2025, 2, 3), "1", "10")],
        cash="10",
        currency="USD",
    )
    out = await _preview(db, svc, household, st, broker)
    with pytest.raises(Conflict) as refused:
        await _commit(db, svc, household, body_from(out, account=broker))
    assert refused.value.detail == (
        "XTB's report is in USD and Test broker in EUR: pick a USD account"
    )
    # Without the cash, the lots still import.
    result = await _commit(db, svc, household, body_from(out, account=broker, cash=False))
    assert result.entries == 1


async def test_a_new_account_is_created_by_the_commit(
    household: Household, db: AsyncSession, svc: SettingsService
) -> None:
    instrument = await _local(db, household)
    st = statement(
        [xtb_position("ALPW.DE", units="1")],
        [lot("ALPW.DE", "9001", date(2025, 2, 3), "1", "10")],
        cash="12.5",
    )
    out = await _preview(db, svc, household, st)
    assert out.cash_before is None
    result = await _commit(
        db, svc, household, body_from(out, new_account={"display_name": " XTB ", "currency": "EUR"})
    )
    account = await banking.get_account(db, result.account_id, household.id)
    assert (account.kind, account.manual_kind, account.display_name, account.currency) == (
        "manual", "broker_cash", "XTB", "EUR",
    )  # fmt: skip
    assert account.owner_child_id is None
    assert await banking.manual_balance(db, account.id) == Decimal("12.5000")
    (entry,) = await _entries(db, instrument.id)
    holding = await db.get(Holding, entry.holding_id)
    assert holding is not None and holding.account_id == account.id


async def test_two_lines_on_one_listing_are_refused(
    household: Household, db: AsyncSession, svc: SettingsService, broker: Account
) -> None:
    """Ruling 79: merging two lines' units under one reconciliation would hide a mistake."""
    await _local(db, household)
    st = statement([xtb_position("ALPW.DE"), xtb_position("ALPW.US")], [])
    out = await _preview(db, svc, household, st, broker)
    body = body_from(out, account=broker, listings={"ALPW.US": ALPHA, "ALPW.DE": ALPHA})
    with pytest.raises(Conflict) as refused:
        await _commit(db, svc, household, body)
    assert refused.value.detail == "Two lines point at ALPW: choose another for one"


async def test_a_skipped_line_leaves_no_holding(
    household: Household, db: AsyncSession, svc: SettingsService, broker: Account
) -> None:
    await _local(db, household)
    other = await _local(db, household, make_listing(symbol="BETA", yahoo_symbol="BETA.DE"))
    st = statement(
        [xtb_position("ALPW.DE", units="1"), xtb_position("BETA.DE", units="2")],
        [lot("BETA.DE", "1", date(2025, 2, 3), "2", "4")],
    )
    out = await _preview(db, svc, household, st, broker)
    result = await _commit(db, svc, household, body_from(out, account=broker, skip=("BETA.DE",)))
    assert (result.holdings, result.entries) == (1, 0)
    held = await db.execute(select(func.count()).where(Holding.instrument_id == other.id))
    assert held.scalar_one() == 0


async def test_a_childs_lot_needs_children_on_and_never_lands_in_another_childs_account(
    household: Household, db: AsyncSession, svc: SettingsService, broker: Account
) -> None:
    await _local(db, household)
    leo = HouseholdChild(household_id=household.id, name="Leo")
    max = HouseholdChild(household_id=household.id, name="Max")
    db.add_all([leo, max])
    await db.flush()
    st = statement(
        [xtb_position("ALPW.DE", units="1")],
        [lot("ALPW.DE", "9001", date(2025, 2, 3), "1", "10")],
    )
    out = await _preview(db, svc, household, st, broker)
    key = out.lots[0].key
    with pytest.raises(Conflict, match="Turn children's savings on"):
        await _commit(db, svc, household, body_from(out, account=broker, owners={key: leo.id}))
    leos = await banking.create_manual_account(
        db,
        household_id=household.id,
        actor_id=ACTOR,
        display_name="Leo's broker",
        manual_kind="broker_cash",
        currency="EUR",
        amount=Decimal(0),
    )
    leos.owner_child_id = leo.id
    await db.flush()
    with pytest.raises(Conflict, match="Leo's name"):
        await _commit(
            db, svc, household, body_from(out, account=leos, owners={key: max.id}),
            children_on=True,
        )  # fmt: skip
    stranger = uuid.uuid4()
    with pytest.raises(NotFound):
        await _commit(
            db, svc, household, body_from(out, account=broker, owners={key: stranger}),
            children_on=True,
        )  # fmt: skip


async def test_the_commit_queues_the_backfill_and_a_recompute_from_its_first_day(
    household: Household, db: AsyncSession, svc: SettingsService, broker: Account
) -> None:
    """Ruling 76: the backfill only for the household's first entries ever; the recompute from
    the import's earliest day every time."""
    await _local(db, household)
    st = statement(
        [xtb_position("ALPW.DE", units="10")],
        [lot("ALPW.DE", "9001", date(2025, 2, 3), "1", "10")],
    )
    out = await _preview(db, svc, household, st, broker)
    await _commit(db, svc, household, body_from(out, account=broker))
    assert await _queued(db, valuation.JOB_NAME) == [{"from": "2025-02-03"}, {"backfill": True}]
    other = await _local(db, household, make_listing(symbol="BETA", yahoo_symbol="BETA.DE"))
    del other
    later = statement(
        [xtb_position("BETA.DE", units="1")],
        [lot("BETA.DE", "9100", date(2024, 6, 3), "1", "4")],
    )
    out = await _preview(db, svc, household, later, broker)
    await _commit(db, svc, household, body_from(out, account=broker))
    assert await _queued(db, valuation.JOB_NAME) == [
        {"from": "2025-02-03"},
        {"backfill": True},
        {"from": "2024-06-03"},
    ]


async def test_the_commit_queues_one_price_refresh_and_answers_with_it(
    household: Household, db: AsyncSession, svc: SettingsService, broker: Account
) -> None:
    """Ruling 75: never priced inside the request; a run already waiting is followed instead
    of a second one, and the Refresh button's cooldown doesn't hold it back."""
    await _local(db, household)
    st = statement(
        [xtb_position("ALPW.DE", units="1")],
        [lot("ALPW.DE", "9001", date(2025, 2, 3), "1", "10")],
    )
    newer = statement(
        [xtb_position("ALPW.DE", units="2")],
        [*st.lots, lot("ALPW.DE", "9002", date(2025, 3, 4), "1", "11")],
    )
    first = await _commit(
        db,
        svc,
        household,
        body_from(await _preview(db, svc, household, st, broker), account=broker),
    )
    again = await _commit(
        db,
        svc,
        household,
        body_from(await _preview(db, svc, household, newer, broker), account=broker),
    )
    assert first.prices_run is not None and again.prices_run is not None
    assert first.prices_run.id == again.prices_run.id
    assert await _queued(db, jobs.JOB_NAME) == [{"household_id": str(household.id), "force": True}]


async def test_a_commit_that_writes_nothing_queues_no_refresh(
    household: Household, db: AsyncSession, svc: SettingsService, broker: Account
) -> None:
    """Every lot already in: no prices to get, and Refresh prices' cooldown isn't started."""
    await _local(db, household)
    st = statement(
        [xtb_position("ALPW.DE", units="1")],
        [lot("ALPW.DE", "9001", date(2025, 2, 3), "1", "10")],
    )
    out = await _preview(db, svc, household, st, broker)
    await _commit(db, svc, household, body_from(out, account=broker))
    await db.execute(sa_delete(JobRun))
    again = await _commit(db, svc, household, body_from(out, account=broker))
    assert (again.entries, again.already, again.prices_run) == (0, 1, None)
    assert await _queued(db, jobs.JOB_NAME) == []


async def test_an_import_of_nothing_queues_no_refresh(
    household: Household, db: AsyncSession, svc: SettingsService, broker: Account
) -> None:
    st = statement([xtb_position("ALPW.DE")], [], cash="5")
    out = await _preview(db, svc, household, st, broker)
    result = await _commit(db, svc, household, body_from(out, account=broker, skip=("ALPW.DE",)))
    assert (result.holdings, result.prices_run) == (0, None)
    assert result.cash is not None and result.cash.amount == Decimal("5.0000")


async def test_the_commit_queues_the_logos_of_its_listings(
    household: Household, db: AsyncSession, svc: SettingsService, broker: Account
) -> None:
    from finpanel.modules.investments.logos import service as logos

    st = statement(
        [xtb_position("ALPW.DE", units="1")],
        [lot("ALPW.DE", "9001", date(2025, 2, 3), "1", "10")],
    )
    out = await _preview(db, svc, household, st, broker)
    await _commit(db, svc, household, body_from(out, account=broker, listings={"ALPW.DE": ALPHA}))
    instrument = (
        await db.execute(select(Instrument).where(Instrument.symbol == "ALPW"))
    ).scalar_one()
    assert await _queued(db, logos.JOB_NAME) == [{"instrument_id": str(instrument.id)}]


# Re-importing (Rulings 90 and 91)

OCT = date(2025, 10, 31)
NOV = date(2025, 11, 30)


def _oct_and_nov() -> tuple[Statement, Statement]:
    """October's report (10 units: 3 in its lots, 7 held from before) and November's, which
    has the same lots and one more buy of 2 units."""
    lots = [
        lot("ALPW.DE", "9001", date(2025, 2, 3), "1", "10"),
        lot("ALPW.DE", "9002", date(2025, 3, 4), "2", "12"),
    ]
    october = statement([xtb_position("ALPW.DE", units="10")], lots, cash="500", end=OCT)
    november = statement(
        [xtb_position("ALPW.DE", units="12")],
        [*lots, lot("ALPW.DE", "9003", date(2025, 11, 10), "2", "14")],
        cash="472",
        end=NOV,
    )
    return october, november


async def _record_by_hand(
    db: AsyncSession,
    household: Household,
    account: Account,
    instrument: Instrument,
    day: date,
    units: str,
    *,
    owner: uuid.UUID | None = None,
) -> None:
    from finpanel.modules.investments.schemas import EntryIn

    await ledger.record(
        db,
        ACTOR,
        household.id,
        EntryIn(
            type="buy", instrument_id=instrument.id, account_id=account.id, day=day,
            units=Decimal(units), owner_child_id=owner,
        ),
        children_on=owner is not None,
    )  # fmt: skip


async def test_a_newer_statement_adds_only_its_new_lot(
    household: Household, db: AsyncSession, svc: SettingsService, broker: Account
) -> None:
    instrument = await _local(db, household)
    october, november = _oct_and_nov()
    await _commit(
        db,
        svc,
        household,
        body_from(await _preview(db, svc, household, october, broker), account=broker),
    )
    out = await _preview(db, svc, household, november, broker)
    assert [item.already for item in out.lots] == [True, True, False]
    (rec,) = out.reconciliation
    assert (rec.lots_units, rec.held_units, rec.gap) == (Decimal("2"), Decimal("10"), 0)
    result = await _commit(db, svc, household, body_from(out, account=broker))
    assert (result.entries, result.already, result.starting, result.edited) == (1, 2, 0, 0)
    assert await ledger.units_held(
        db, (await _entries(db, instrument.id))[0].holding_id, None
    ) == Decimal("12")


async def test_a_newer_statement_showing_more_units_adds_the_right_gap(
    household: Household, db: AsyncSession, svc: SettingsService, broker: Account
) -> None:
    """November shows 15: 10 from October, 2 in its new lot, and 3 more brought in."""
    instrument = await _local(db, household)
    october, november = _oct_and_nov()
    await _commit(
        db,
        svc,
        household,
        body_from(await _preview(db, svc, household, october, broker), account=broker),
    )
    more = statement(
        [xtb_position("ALPW.DE", units="15")], list(november.lots), cash="472", end=NOV
    )
    out = await _preview(db, svc, household, more, broker)
    assert out.reconciliation[0].gap == Decimal("3")
    result = await _commit(db, svc, household, body_from(out, account=broker))
    assert (result.entries, result.starting, result.edited) == (1, 1, 0)
    openings = [e.units for e in await _entries(db, instrument.id) if e.type == "opening"]
    assert sorted(openings) == [Decimal("3"), Decimal("7")]


async def test_reimporting_an_older_statement_takes_nothing_away(
    household: Household, db: AsyncSession, svc: SettingsService, broker: Account
) -> None:
    """Ruling 90: October's report again after November's is reconciled as of 31 October,
    when the account held its 10 units: nothing is written, no unit edit."""
    instrument = await _local(db, household)
    october, november = _oct_and_nov()
    for st in (october, november):
        out = await _preview(db, svc, household, st, broker)
        await _commit(db, svc, household, body_from(out, account=broker))
    before = len(await _entries(db, instrument.id))
    again = await _preview(db, svc, household, october, broker)
    assert [item.already for item in again.lots] == [True, True]
    (rec,) = again.reconciliation
    assert (rec.held_units, rec.gap) == (Decimal("10"), 0)
    assert again.positions[0].already_units == Decimal("10")
    result = await _commit(db, svc, household, body_from(again, account=broker, cash=False))
    assert (result.entries, result.already, result.starting, result.edited) == (0, 2, 0, 0)
    assert len(await _entries(db, instrument.id)) == before


async def test_a_trade_recorded_by_hand_is_adopted_by_its_imported_lot(
    household: Household, db: AsyncSession, svc: SettingsService, broker: Account
) -> None:
    """Ruling 91: November's buy was recorded with Trade; the import stamps that entry with
    the broker's id instead of bringing the buy in twice, and the next import skips it."""
    instrument = await _local(db, household)
    october, november = _oct_and_nov()
    await _commit(
        db,
        svc,
        household,
        body_from(await _preview(db, svc, household, october, broker), account=broker),
    )
    await _record_by_hand(db, household, broker, instrument, date(2025, 11, 10), "2")
    out = await _preview(db, svc, household, november, broker)
    assert [item.already for item in out.lots] == [True, True, True]
    assert out.reconciliation[0].gap == 0
    result = await _commit(db, svc, household, body_from(out, account=broker))
    assert (result.entries, result.already, result.starting, result.edited) == (0, 3, 0, 0)
    entries = await _entries(db, instrument.id)
    by_hand = next(e for e in entries if e.day == date(2025, 11, 10))
    assert (by_hand.external_id, by_hand.source, by_hand.units) == ("9003", "manual", Decimal("2"))
    assert len(entries) == 4  # two lots, October's starting units, the buy by hand
    again = await _commit(db, svc, household, body_from(out, account=broker))
    assert (again.entries, again.already) == (0, 3)


async def test_each_trade_by_hand_is_adopted_by_one_lot_only(
    household: Household, db: AsyncSession, svc: SettingsService, broker: Account
) -> None:
    """Two identical buys by hand and three identical lots: two are adopted, one is new."""
    instrument = await _local(db, household)
    day = date(2025, 11, 10)
    for _ in range(2):
        await _record_by_hand(db, household, broker, instrument, day, "1")
    st = statement(
        [xtb_position("ALPW.DE", units="3")],
        [lot("ALPW.DE", i, day, "1", "14") for i in ("9101", "9102", "9103")],
        end=NOV,
    )
    out = await _preview(db, svc, household, st, broker)
    assert sorted(item.already for item in out.lots) == [False, True, True]
    assert out.reconciliation[0].gap == 0
    result = await _commit(db, svc, household, body_from(out, account=broker))
    assert (result.entries, result.already, result.starting, result.edited) == (1, 2, 0, 0)
    entries = await _entries(db, instrument.id)
    assert sorted(e.external_id or "" for e in entries) == ["9101", "9102", "9103"]
    assert sorted(e.source for e in entries) == ["import_xtb", "manual", "manual"]


async def test_a_childs_trade_by_hand_is_adopted_only_by_a_lot_for_that_child(
    household: Household, db: AsyncSession, svc: SettingsService, broker: Account
) -> None:
    """The preview reads each new lot as the household's, so a child's buy by hand isn't
    claimed there; marked For that child, the lot adopts it on save."""
    instrument = await _local(db, household)
    child = HouseholdChild(household_id=household.id, name="Kiddo")
    db.add(child)
    await db.flush()
    day = date(2025, 11, 10)
    await _record_by_hand(db, household, broker, instrument, day, "2", owner=child.id)
    st = statement(
        [xtb_position("ALPW.DE", units="2")], [lot("ALPW.DE", "9003", day, "2", "14")], end=NOV
    )
    out = await _preview(db, svc, household, st, broker)
    assert [item.already for item in out.lots] == [False]
    result = await _commit(
        db, svc, household, body_from(out, account=broker, owners={out.lots[0].key: child.id}),
        children_on=True,
    )  # fmt: skip
    assert (result.entries, result.already, result.edited) == (0, 1, 0)
    (entry,) = await _entries(db, instrument.id)
    assert (entry.external_id, entry.owner_child_id) == ("9003", child.id)


async def test_a_household_lot_never_adopts_a_childs_trade(
    household: Household, db: AsyncSession, broker: Account
) -> None:
    instrument = await _local(db, household)
    child = HouseholdChild(household_id=household.id, name="Kiddo")
    db.add(child)
    await db.flush()
    day = date(2025, 11, 10)
    await _record_by_hand(db, household, broker, instrument, day, "2", owner=child.id)
    row = ledger.ImportRow("9003", day, "buy", Decimal("2"), Decimal("14"), None, None)
    held = ledger.ImportHolding(instrument.id, "ALPW", Decimal("4"), (row,), day, NOV)
    out = await ledger.record_import(
        db, ACTOR, household.id, broker.id, [held], source="import_xtb", children_on=True
    )
    assert (out.entries, out.already, out.openings, out.edits) == (1, 0, 0, 0)


async def test_fewer_units_than_a_childs_lots_is_taken_from_that_child(
    household: Household, db: AsyncSession, svc: SettingsService, broker: Account
) -> None:
    """Every lot is a child's and the broker shows fewer units: the unit edit is that child's,
    not the household's (which holds none), so the import goes through."""
    instrument = await _local(db, household)
    child = HouseholdChild(household_id=household.id, name="Kiddo")
    db.add(child)
    await db.flush()
    st = statement(
        [xtb_position("ALPW.DE", units="2")],
        [
            lot("ALPW.DE", "9001", date(2025, 2, 3), "1", "10"),
            lot("ALPW.DE", "9002", date(2025, 3, 4), "2", "12"),
        ],
    )
    out = await _preview(db, svc, household, st, broker)
    owners = {item.key: child.id for item in out.lots}
    result = await _commit(
        db, svc, household, body_from(out, account=broker, owners=owners), children_on=True
    )
    assert (result.entries, result.edited) == (2, 1)
    edit = next(e for e in await _entries(db, instrument.id) if e.type == "adjust")
    assert (edit.units, edit.owner_child_id) == (Decimal("-1"), child.id)


async def test_fewer_units_than_lots_no_one_owner_can_give_up_is_refused_saying_so(
    household: Household, db: AsyncSession, svc: SettingsService, broker: Account
) -> None:
    await _local(db, household)
    leo = HouseholdChild(household_id=household.id, name="Leo")
    max = HouseholdChild(household_id=household.id, name="Max")
    db.add_all([leo, max])
    await db.flush()
    st = statement(
        [xtb_position("ALPW.DE", units="1")],
        [
            lot("ALPW.DE", "9001", date(2025, 2, 3), "1", "10"),
            lot("ALPW.DE", "9002", date(2025, 3, 4), "1", "12"),
        ],
    )
    out = await _preview(db, svc, household, st, broker)
    first, second = (item.key for item in out.lots)
    body = body_from(out, account=broker, owners={first: leo.id, second: max.id})
    with pytest.raises(Conflict) as refused:
        await _commit(db, svc, household, body, children_on=True)
    assert refused.value.detail == (
        "ALPW: the broker shows fewer units than the account holds, and finpanel can't tell whose "
        "to take: check who its lots are for"
    )
