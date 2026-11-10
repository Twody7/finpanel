"""A crypto wallet in the ledger: it holds coins only, and a priced buy or sale in it moves no
cash (it has none). Its coins count in Investments and net worth's investments, never in any
cash figure. Every name and figure is invented.

Every test lists `household` before `db`: the household fixture's TRUNCATE waits on the db
fixture's open transaction, so the other order deadlocks the teardown.
"""

from __future__ import annotations

import uuid
from datetime import date
from decimal import Decimal
from typing import Any

import pytest
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from finpanel.core.errors import Conflict
from finpanel.modules.banking import service as banking
from finpanel.modules.banking.models import Account, AccountBalance
from finpanel.modules.household.models import Household
from finpanel.modules.investments import instruments, ledger, valuation
from finpanel.modules.investments import service as investments
from finpanel.modules.investments.models import Holding, Instrument, LedgerEntry, Price
from finpanel.modules.investments.schemas import EntryIn
from finpanel.modules.networth import figures
from tests.modules.investments.conftest import listing as make_listing
from tests.modules.networth import test_figures as nw

ACTOR = uuid.uuid4()
DAY = date(2026, 10, 21)
COINS_ONLY = "A crypto wallet holds coins only: record shares and funds in cash at a broker"


@pytest.fixture
async def wallet(household: Household, db: AsyncSession) -> Account:
    return await banking.create_manual_account(
        db,
        household_id=household.id,
        actor_id=ACTOR,
        display_name="Hardware wallet",
        manual_kind="crypto_wallet",
    )


@pytest.fixture
async def coin(household: Household, db: AsyncSession) -> Instrument:
    return await instruments.get_or_create_instrument(
        db,
        household.id,
        make_listing(
            kind="crypto",
            name="Example Coin",
            symbol="EXC",
            exchange="CRYPTO",
            yahoo_symbol=None,
            av_symbol=None,
            coingecko_id="example-coin",
        ),
    )


@pytest.fixture
async def fund(household: Household, db: AsyncSession) -> Instrument:
    return await instruments.get_or_create_instrument(db, household.id, make_listing())


def _entry(account: Account, instrument: Instrument, **over: Any) -> EntryIn:
    values: dict[str, Any] = {
        "type": "buy",
        "instrument_id": instrument.id,
        "account_id": account.id,
        "day": DAY,
        "units": Decimal("2"),
        "price": Decimal("131.80"),
        "fees": Decimal("1.00"),
    }
    values.update(over)
    return EntryIn(**values)


async def _balances(db: AsyncSession) -> int:
    return int((await db.execute(select(func.count()).select_from(AccountBalance))).scalar_one())


async def test_a_priced_coin_buy_and_sale_in_a_wallet_move_no_cash(
    household: Household, db: AsyncSession, wallet: Account, coin: Instrument
) -> None:
    buy = _entry(wallet, coin)
    preview = await ledger.preview(db, household.id, buy)
    assert preview.cash is None
    bought = await ledger.record(db, ACTOR, household.id, buy)
    assert bought.cash is None
    assert bought.entries[0].cash_amount is None and bought.entries[0].cash_currency is None
    sold = await ledger.record(
        db, ACTOR, household.id, _entry(wallet, coin, type="sell", units=Decimal("0.5"))
    )
    assert sold.cash is None and sold.entries[0].cash_amount is None
    edited = await ledger.record(
        db,
        ACTOR,
        household.id,
        _entry(wallet, coin, type="adjust", units=Decimal("0.25"), price=None, fees=None),
    )
    assert edited.cash is None
    # No balance row was ever written: the wallet stays out of every cash figure.
    assert await _balances(db) == 0
    assert not await investments.carries_broker_cash(db, wallet.id, household.id)


@pytest.mark.parametrize("kind", ["etf", "stock", "fund", "other"])
async def test_anything_but_a_coin_into_a_wallet_is_refused(
    household: Household, db: AsyncSession, wallet: Account, fund: Instrument, kind: str
) -> None:
    fund.kind = kind
    await db.flush()
    for entry in (
        _entry(wallet, fund),
        _entry(wallet, fund, type="adjust", units=Decimal("1"), price=None, fees=None),
    ):
        with pytest.raises(Conflict) as refused:
            await ledger.preview(db, household.id, entry)
        assert refused.value.detail == COINS_ONLY
        with pytest.raises(Conflict) as refused:
            await ledger.record(db, ACTOR, household.id, entry)
        assert refused.value.detail == COINS_ONLY
    holdings = (await db.execute(select(func.count()).select_from(Holding))).scalar_one()
    assert holdings == 0


async def test_a_fund_entry_cannot_be_restored_into_a_wallet(
    household: Household, db: AsyncSession, wallet: Account, coin: Instrument, fund: Instrument
) -> None:
    """An undo payload comes back from the client: one naming a fund in a wallet is refused
    like a new entry would be."""
    recorded = await ledger.record(db, ACTOR, household.id, _entry(wallet, coin))
    (row,) = recorded.entries
    deleted = await ledger.delete_entry(db, ACTOR, household.id, row.id)
    payload = deleted.model_copy(update={"instrument_id": fund.id})
    with pytest.raises(Conflict) as refused:
        await ledger.restore_entry(db, ACTOR, household.id, payload)
    assert refused.value.detail == COINS_ONLY
    assert await db.get(LedgerEntry, row.id) is None


async def test_a_wallets_coin_cannot_be_moved_onto_a_share_or_fund_market(
    household: Household, db: AsyncSession, wallet: Account, coin: Instrument
) -> None:
    """Choose another market moves every hand-kept holding: a wallet's coin onto a share or a
    fund would leave the wallet holding what it can't, so it is refused and nothing moves."""
    await ledger.record(db, ACTOR, household.id, _entry(wallet, coin, price=None, fees=None))
    with pytest.raises(Conflict) as refused:
        await investments.relist(db, ACTOR, household.id, coin.id, make_listing())
    assert refused.value.detail == COINS_ONLY
    held = (await db.execute(select(Holding.instrument_id))).scalars().all()
    assert held == [coin.id]


async def test_a_wallets_coin_can_be_moved_onto_another_coin_listing(
    household: Household, db: AsyncSession, wallet: Account, coin: Instrument
) -> None:
    await ledger.record(db, ACTOR, household.id, _entry(wallet, coin, price=None, fees=None))
    other = make_listing(
        kind="crypto",
        name="Example Coin",
        symbol="EXC",
        exchange="CRYPTO",
        yahoo_symbol=None,
        av_symbol=None,
        coingecko_id="example-coin-2",
    )
    new = await investments.relist(db, ACTOR, household.id, coin.id, other)
    held = (await db.execute(select(Holding.instrument_id))).scalars().all()
    assert new.kind == "crypto" and held == [new.id]


async def test_other_manual_kinds_still_take_any_instrument(
    household: Household, db: AsyncSession, fund: Instrument
) -> None:
    """Existing manual kinds are unchanged: an "other" account still takes a fund."""
    other = await banking.create_manual_account(
        db,
        household_id=household.id,
        actor_id=ACTOR,
        display_name="Something else",
        manual_kind="other",
        currency="EUR",
        amount=Decimal("5"),
    )
    recorded = await ledger.record(db, ACTOR, household.id, _entry(other, fund))
    assert recorded.cash is None


async def test_deleting_a_wallet_previews_its_holdings_and_entries(
    household: Household, db: AsyncSession, wallet: Account, coin: Instrument
) -> None:
    await ledger.record(db, ACTOR, household.id, _entry(wallet, coin))
    found = await banking.account_deletion(db, wallet.id, household.id)
    counts = dict(found.items)
    assert counts["balances"] == 0 and counts["transactions"] == 0
    assert counts["holdings"] == 1 and counts["investment_entries"] == 1


async def test_a_wallets_coins_count_in_investments_never_in_cash(
    household: Household, db: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(valuation, "today", lambda: nw.TODAY)
    await nw.base_data(db, household)  # €2,500 cash, €10,000 of an ETF
    wallet = await banking.create_manual_account(
        db,
        household_id=household.id,
        actor_id=ACTOR,
        display_name="Hardware wallet",
        manual_kind="crypto_wallet",
    )
    coin = Instrument(
        household_id=household.id,
        kind="crypto",
        name="Example Coin",
        symbol="EXC",
        exchange="CRYPTO",
        currency="EUR",
        coingecko_id="example-coin",
    )
    db.add(coin)
    await db.flush()
    db.add(
        Price(
            instrument_id=coin.id,
            as_of=nw.at(date(2026, 8, 1)),
            day=date(2026, 8, 1),
            price=Decimal("300"),
            currency="EUR",
            provider="coingecko",
            is_close=True,
        )
    )
    await db.flush()
    await nw.units(db, wallet, coin, "10")
    f = await figures.today_figures(db, household.id)
    assert f.cash == Decimal("2500")
    assert f.investments == Decimal("13000")
    now = await banking.household_balances_now(db, household.id)
    assert wallet.id not in {b.account_id for b in now}
