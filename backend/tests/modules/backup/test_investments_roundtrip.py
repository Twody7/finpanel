"""Investments (Kraken's stored key and entries too), children's savings and net worth's things
owned and owed come back whole from a backup: the daily `backup.run`
writes them, `restore.restore` puts them back, row for row (Task 16c).

Every table is compared in PostgreSQL's own text form of the row, so a Numeric keeps its
scale (`0.0012345670` is not `0.001234567`) and a bytea its every byte."""

from __future__ import annotations

import base64
import uuid
from collections.abc import Awaitable, Callable
from datetime import UTC, date, datetime, timedelta
from decimal import Decimal
from pathlib import Path

from sqlalchemy import select, text

from finpanel.core import crypto
from finpanel.core.db import make_engine, make_session_factory
from finpanel.core.master_key import MasterKey
from finpanel.modules.backup import restore
from finpanel.modules.banking.models import Account
from finpanel.modules.household.models import Household, HouseholdChild
from finpanel.modules.investments.exchange.service import aad as kraken_aad
from finpanel.modules.investments.models import (
    ExchangeConnection,
    FxRate,
    Holding,
    Instrument,
    InstrumentLogo,
    InstrumentSector,
    InvestmentMonthClose,
    LedgerEntry,
    Price,
    ValuationSnapshot,
)
from finpanel.modules.networth.models import NetWorthItem, NetWorthValue
from finpanel.modules.settings.service import DataKeyProvider, SettingsService
from tests.conftest import MASTER_KEY
from tests.modules.backup.conftest import (
    PgTools,
    instant_gate,
    restore_settings,
    seed,
    take_backup,
)

MakeDb = Callable[[], Awaitable[str]]

# Everything investments, children's savings and net worth keep, children first so a comparison
# failure names the table the rest hang off.
TABLES = (
    "household_child",
    "account",
    "exchange_connection",
    "instrument",
    "instrument_logo",
    "instrument_sector",
    "holding",
    "ledger_entry",
    "price",
    "fx_rate",
    "valuation_snapshot",
    "investment_month_close",
    "net_worth_item",
    "net_worth_value",
)
# An invented PNG: the signature, then bytes that cover every value a byte can take.
LOGO = b"\x89PNG\r\n\x1a\n" + bytes(range(256)) * 4
AV_KEY = "invented-av-key-5678"
# An invented Kraken key and private key, stored encrypted as the connect stores them.
KRAKEN_KEY = "INVENTEDkrakenKEY0123456789abcdefghijklmnopqrstuvwxyzAB"
KRAKEN_SECRET = base64.b64encode(b"an invented kraken private key").decode()


async def _seed_investments(url: str) -> None:
    """Invented holdings for a household with one child: a broker account of the household's,
    one in the child's name, a DEGIRO import with its starting units, a child's buy, prices,
    rates, both kinds of logo row, snapshots and a closed month. Then a thing owned and a debt,
    the flat with two values."""
    engine = make_engine(url)
    try:
        async with make_session_factory(engine)() as s:
            household = (await s.execute(select(Household))).scalar_one()
            hid = household.id
            child = HouseholdChild(household_id=hid, name="Leo")
            s.add(child)
            await s.flush()
            broker = Account(
                household_id=hid,
                kind="manual",
                manual_kind="broker_cash",
                display_name="Invented Broker",
                currency="EUR",
            )
            childs = Account(
                household_id=hid,
                kind="manual",
                manual_kind="broker_cash",
                display_name="Leo's savings",
                currency="EUR",
                owner_child_id=child.id,
            )
            kraken = Account(
                household_id=hid,
                kind="exchange",
                provider_name="Kraken",
                display_name="Invented Kraken",
                currency="EUR",
            )
            s.add_all([broker, childs, kraken])
            etf = Instrument(
                household_id=hid,
                kind="etf",
                name="Invented World UCITS ETF",
                symbol="IWX",
                exchange="GER",
                currency="EUR",
                isin="IE00INVENT01",
                yahoo_symbol="IWX.DE",
            )
            coin = Instrument(
                household_id=hid,
                kind="crypto",
                name="Invented Coin",
                symbol="IVC",
                exchange="CoinGecko",
                currency="EUR",
                coingecko_id="invented-coin",
            )
            s.add_all([etf, coin])
            await s.flush()
            now = datetime(2026, 10, 20, 12, 0, tzinfo=UTC)
            s.add_all(
                [
                    InstrumentLogo(
                        instrument_id=etf.id,
                        content=LOGO,
                        content_type="image/png",
                        etag="e" * 64,
                        fetched_at=now,
                    ),
                    InstrumentLogo(
                        instrument_id=coin.id, fetched_at=now, retry_after=now + timedelta(days=30)
                    ),
                    InstrumentSector(
                        instrument_id=etf.id,
                        weights={"technology": "0.700000", "bonds_cash": "0.300000"},
                        source="yahoo",
                        fetched_at=now,
                    ),
                ]
            )
            data_key = await DataKeyProvider(base64.b64decode(MASTER_KEY)).get(s)
            s.add(
                ExchangeConnection(
                    account_id=kraken.id,
                    provider="kraken",
                    key_encrypted=crypto.encrypt(
                        data_key, KRAKEN_KEY.encode(), kraken_aad(kraken.id, "key")
                    ),
                    secret_encrypted=crypto.encrypt(
                        data_key, KRAKEN_SECRET.encode(), kraken_aad(kraken.id, "secret")
                    ),
                    status="active",
                )
            )
            at_kraken = Holding(
                account_id=kraken.id, instrument_id=coin.id, source="exchange", exchange_asset="IVC"
            )
            s.add(at_kraken)
            held = Holding(account_id=broker.id, instrument_id=etf.id, source="manual")
            held_coin = Holding(account_id=broker.id, instrument_id=coin.id, source="manual")
            in_name = Holding(account_id=childs.id, instrument_id=etf.id, source="manual")
            s.add_all([held, held_coin, in_name])
            await s.flush()
            s.add_all(
                [
                    LedgerEntry(
                        holding_id=held.id,
                        day=date(2026, 1, 5),
                        type="opening",
                        units=Decimal("3.0000000000"),
                        source="import_degiro",
                    ),
                    LedgerEntry(
                        holding_id=held.id,
                        day=date(2026, 2, 3),
                        type="buy",
                        units=Decimal("1.2500000000"),
                        price=Decimal("98.7654321000"),
                        fees=Decimal("1.0000"),
                        source="import_degiro",
                        external_id="a1b2c3d4-invented:0f1e2d3c",
                    ),
                    LedgerEntry(
                        holding_id=held_coin.id,
                        day=date(2026, 3, 9),
                        type="buy",
                        units=Decimal("0.0012345670"),
                        price=Decimal("51234.5678901234"),
                        fees=Decimal("0.5000"),
                        cash_amount=Decimal("-63.7500"),
                        cash_currency="EUR",
                        source="manual",
                        note="An invented note",
                    ),
                    LedgerEntry(
                        holding_id=held.id,
                        owner_child_id=child.id,
                        day=date(2026, 4, 1),
                        type="buy",
                        units=Decimal("0.5000000000"),
                        price=Decimal("100.1000000000"),
                        source="manual",
                    ),
                    LedgerEntry(
                        holding_id=in_name.id,
                        day=date(2026, 5, 2),
                        type="buy",
                        units=Decimal("2.0000000000"),
                        price=Decimal("99.9000000000"),
                        source="manual",
                    ),
                    LedgerEntry(
                        holding_id=at_kraken.id,
                        day=date(2026, 7, 1),
                        type="opening",
                        units=Decimal("0.4200000000"),
                        source="kraken",
                    ),
                    LedgerEntry(
                        holding_id=held.id,
                        day=date(2026, 6, 30),
                        type="adjust",
                        units=Decimal("-0.2500000000"),
                        source="import_degiro",
                        external_id="noid-2026-06-30-IE00INVENT01-0.25",
                    ),
                    Price(
                        instrument_id=etf.id,
                        as_of=now,
                        day=now.date(),
                        price=Decimal("101.2345678901"),
                        currency="EUR",
                        provider="yahoo",
                        is_close=True,
                    ),
                    Price(
                        instrument_id=coin.id,
                        as_of=now,
                        day=now.date(),
                        price=Decimal("50000.0000000001"),
                        currency="EUR",
                        provider="coingecko",
                        is_close=False,
                    ),
                    FxRate(day=now.date(), currency="USD", per_eur=Decimal("1.0812300000")),
                    FxRate(day=now.date(), currency="GBP", per_eur=Decimal("0.8601234567")),
                    ValuationSnapshot(
                        household_id=hid,
                        day=now.date(),
                        value=Decimal("490.1200"),
                        currency="EUR",
                        added=Decimal("0.0000"),
                        by_kind={"etf": "428.4500", "crypto": "61.6700"},
                        missing=0,
                    ),
                    ValuationSnapshot(
                        household_id=hid,
                        owner_child_id=child.id,
                        day=now.date(),
                        value=Decimal("50.6200"),
                        currency="EUR",
                        added=Decimal("50.0500"),
                        by_kind={"etf": "50.6200"},
                        missing=1,
                    ),
                    InvestmentMonthClose(
                        household_id=hid,
                        month=date(2026, 9, 1),
                        value=Decimal("470.3300"),
                        currency="EUR",
                    ),
                ]
            )
            flat = NetWorthItem(
                household_id=hid, name="Hillside flat", kind="property", currency="EUR"
            )
            loan = NetWorthItem(household_id=hid, name="Bank loan", kind="loan", currency="GBP")
            s.add_all([flat, loan])
            await s.flush()
            s.add_all(
                [
                    NetWorthValue(item_id=flat.id, day=date(2019, 5, 1), amount=Decimal("180000")),
                    NetWorthValue(
                        item_id=flat.id, day=date(2026, 8, 20), amount=Decimal("196500.5000")
                    ),
                    NetWorthValue(item_id=loan.id, day=date(2025, 2, 3), amount=Decimal("25000")),
                ]
            )
            keys = DataKeyProvider(base64.b64decode(MASTER_KEY))
            settings = SettingsService(s, keys)
            await settings.set(
                "navigation.enabled_pages",
                ["home", "expenses", "plan", "investments", "children"],
                None,
            )
            await settings.set("investments.fetch_logos", False, None)
            await settings.set("pricing.alpha_vantage.api_key", AV_KEY, None)
            await s.commit()
    finally:
        await engine.dispose()


async def _rows(url: str) -> dict[str, list[str]]:
    """Each table's rows in PostgreSQL's text form, by id."""
    engine = make_engine(url)
    try:
        async with engine.connect() as c:
            rows = {}
            for table in TABLES:
                query = f"select t::text from {table} t order by id"  # noqa: S608 - TABLES' names
                rows[table] = list((await c.execute(text(query))).scalars())
            return rows
    finally:
        await engine.dispose()


async def _change_everything(url: str) -> None:
    """What the live data looks like by the time someone restores: none of it."""
    engine = make_engine(url)
    try:
        async with engine.begin() as c:
            await c.execute(
                text(
                    "truncate ledger_entry, holding, instrument_logo, instrument_sector, price,"
                    " instrument, fx_rate,"
                    " valuation_snapshot, investment_month_close, exchange_connection,"
                    " net_worth_item, net_worth_value"
                )
            )
            await c.execute(text("update account set owner_child_id = null"))
            await c.execute(text("delete from household_child"))
            await c.execute(
                text(
                    "delete from setting where key in ('navigation.enabled_pages',"
                    " 'investments.fetch_logos', 'pricing.alpha_vantage.api_key')"
                )
            )
    finally:
        await engine.dispose()


async def test_investments_and_children_come_back_whole_from_a_daily_backup(
    restore_db: MakeDb, pg_tools: PgTools, tmp_path: Path
) -> None:
    url = await restore_db()
    await seed(url, MASTER_KEY)
    await _seed_investments(url)
    before = await _rows(url)
    # Each table holds what was seeded, so an empty table can't pass as equal.
    assert {table: len(rows) for table, rows in before.items()} == {
        "household_child": 1,
        "account": 3,
        "exchange_connection": 1,
        "instrument": 2,
        "instrument_logo": 2,
        "instrument_sector": 1,
        "holding": 4,
        "ledger_entry": 7,
        "price": 2,
        "fx_rate": 2,
        "valuation_snapshot": 2,
        "investment_month_close": 1,
        "net_worth_item": 2,
        "net_worth_value": 3,
    }

    files = await take_backup(url, tmp_path / "backups", MASTER_KEY, pg_tools.pg_dump)
    await _change_everything(url)
    assert await _rows(url) != before

    outcome = await restore.restore(
        files,
        MASTER_KEY,
        settings=restore_settings(url, tmp_path / "data", pg_tools.psql),
        current=MasterKey(base64.b64decode(MASTER_KEY), "generated"),
        engine=make_engine(url),
        gate=instant_gate,
        safety=None,
        via="admin",
    )
    assert outcome == restore.Outcome("restarting", "generated")

    after = await _rows(url)
    for table in TABLES:
        assert after[table] == before[table], table

    engine = make_engine(url)
    try:
        async with make_session_factory(engine)() as s:
            logo = (
                await s.execute(
                    select(InstrumentLogo.content).where(InstrumentLogo.content.is_not(None))
                )
            ).scalar_one()
            assert logo == LOGO
            units = sorted((await s.execute(select(LedgerEntry.units))).scalars())
            assert [str(u) for u in units] == [
                "-0.2500000000",
                "0.0012345670",
                "0.4200000000",
                "0.5000000000",
                "1.2500000000",
                "2.0000000000",
                "3.0000000000",
            ]
            in_name = (
                await s.execute(
                    select(Account.owner_child_id).where(Account.owner_child_id.is_not(None))
                )
            ).scalar_one()
            child = (await s.execute(select(HouseholdChild.id, HouseholdChild.name))).one()
            assert (in_name, child.name) == (child.id, "Leo")
            assert isinstance(in_name, uuid.UUID)
            imported = (
                await s.execute(
                    select(LedgerEntry.external_id)
                    .where(LedgerEntry.source == "import_degiro")
                    .order_by(LedgerEntry.day)
                )
            ).scalars()
            assert list(imported) == [
                None,
                "a1b2c3d4-invented:0f1e2d3c",
                "noid-2026-06-30-IE00INVENT01-0.25",
            ]

            keys = DataKeyProvider(base64.b64decode(MASTER_KEY))
            # Kraken's key still opens with the restored data key, and only as Kraken's.
            stored = (await s.execute(select(ExchangeConnection))).scalar_one()
            data_key = await keys.get(s)
            key_aad = kraken_aad(stored.account_id, "key")
            secret_aad = kraken_aad(stored.account_id, "secret")
            assert crypto.decrypt(data_key, stored.key_encrypted, key_aad) == KRAKEN_KEY.encode()
            assert (
                crypto.decrypt(data_key, stored.secret_encrypted, secret_aad)
                == KRAKEN_SECRET.encode()
            )
            kraken_units = (
                await s.execute(select(LedgerEntry.units).where(LedgerEntry.source == "kraken"))
            ).scalar_one()
            assert str(kraken_units) == "0.4200000000"
            settings = SettingsService(s, keys)
            assert "children" in await settings.get("navigation.enabled_pages")
            assert await settings.get("investments.fetch_logos") is False
            assert await settings.get("pricing.alpha_vantage.api_key") == AV_KEY
    finally:
        await engine.dispose()
