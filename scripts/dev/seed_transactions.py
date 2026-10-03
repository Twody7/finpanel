"""Dev only: load ~150 realistic, tagged transactions so the Expenses page can be checked by eye.

Run inside the api container (it has finpanel installed and the database settings):
    docker compose exec -T api python - < scripts/dev/seed_transactions.py
    docker compose exec -T api python - --remove < scripts/dev/seed_transactions.py
Every row it writes has a dedupe_key starting "seed:" and the extra account is "Revolut (seed)",
so --remove takes out exactly what it put in. Never run against a production database.
"""

# ruff: noqa: S311  (dev-only fixtures; the seeded RNG is deliberate)
from __future__ import annotations

import asyncio
import random
import sys
from datetime import UTC, date, datetime, timedelta
from decimal import Decimal

from sqlalchemy import delete, select

from finpanel.core.config import get_settings
from finpanel.core.db import make_engine, make_session_factory
from finpanel.core.models_registry import import_all_models

import_all_models()

from finpanel.modules.banking.models import Account, BankTransaction  # noqa: E402
from finpanel.modules.expenses import rules, transfers  # noqa: E402
from finpanel.modules.household.models import Household  # noqa: E402

SEED_ACCOUNT = "Revolut (seed)"
MERCHANTS = [
    ("Corner Grocer", "COMPRA {n} CORNER GROCER BRAGA", (-8, -95)),
    ("Continente", "COMPRA {n} CONTINENTE BOM DIA", (-5, -80)),
    ("Farmácia Silva", "COMPRA {n} FARMACIA SILVA LDA", (-4, -40)),
    ("EDP Comercial", "DD EDP COMERCIAL {n}", (-55, -75)),
    ("Águas do Braga", "DD AGUAS DO BRAGA {n}", (-18, -30)),
    ("Galp", "COMPRA {n} GALP AREOSA", (-30, -70)),
    ("Uber", "UBER *TRIP {n}", (-6, -22)),
    ("Worten", "COMPRA {n} WORTEN NORTESHOPPING", (-15, -300)),
    (None, "LEVANTAMENTO {n} ATM BRAGA", (-20, -100)),
    ("NOS", "DD NOS COMUNICACOES {n}", (-39, -39)),
]


def _amount(lo: int, hi: int) -> Decimal:
    cents = random.randint(min(lo, hi) * 100, max(lo, hi) * 100)
    return Decimal(cents) / 100


async def seed() -> None:
    random.seed(7)
    engine = make_engine(get_settings().database_url.get_secret_value())
    async with make_session_factory(engine)() as s:
        household = (await s.execute(select(Household))).scalar_one()
        main = (
            (
                await s.execute(
                    select(Account)
                    .where(
                        Account.kind == "bank",
                        Account.archived_at.is_(None),
                        Account.display_name != SEED_ACCOUNT,
                    )
                    .order_by(Account.created_at)
                )
            )
            .scalars()
            .first()
        )
        if main is None:
            raise SystemExit("No bank account to seed into; connect the Mock ASPSP bank first.")
        other = Account(
            household_id=household.id, kind="bank", display_name=SEED_ACCOUNT, currency="EUR"
        )
        s.add(other)
        await s.flush()
        today = datetime.now(UTC).date()
        now = datetime.now(UTC)
        ids = []
        n = 0

        def add(
            account: Account,
            amount: Decimal,
            day: date,
            counterparty: str | None,
            remittance: str,
            status: str = "booked",
        ) -> None:
            nonlocal n
            n += 1
            row = BankTransaction(
                household_id=household.id,
                account_id=account.id,
                dedupe_key=f"seed:{n}",
                amount=amount,
                currency="EUR",
                status=status,
                booking_date=day if status == "booked" else None,
                effective_date=day,
                counterparty_name=counterparty,
                remittance_information=remittance.format(n=1000 + n),
                raw={"seed": True},
                last_seen_at=now,
            )
            s.add(row)
            ids.append(row.id)

        for back in range(90, 0, -1):
            day = today - timedelta(days=back)
            for _ in range(random.choice([0, 1, 1, 2, 2, 3])):
                name, text, (lo, hi) = random.choice(MERCHANTS)
                add(main, _amount(lo, hi), day, name, text)
            if day.day == 25:
                add(main, Decimal("2950.00"), day, "Empresa Exemplo SA", "TRF SALARIO {n}")
            if day.day == 1:
                add(main, Decimal("-850.00"), day, "Senhorio", "TRF RENDA {n}")
                add(main, Decimal("-500.00"), day, None, "TRF P/ CONTA POUPANCA {n}")
                add(
                    other,
                    Decimal("500.00"),
                    day + timedelta(days=1),
                    None,
                    "TRF DE CONTA ORDEM {n}",
                )
        for back in range(3):
            name, text, (lo, hi) = random.choice(MERCHANTS)
            add(main, _amount(lo, hi), today - timedelta(days=back), name, text, status="pending")
        await s.flush()
        await transfers.pair_transfers(s, household.id, ids)
        await rules.apply_rules(s, household.id, ids=ids)
        await s.commit()
        print(f"seeded {n} transactions and the account '{SEED_ACCOUNT}'")
    await engine.dispose()


async def remove() -> None:
    engine = make_engine(get_settings().database_url.get_secret_value())
    async with make_session_factory(engine)() as s:
        result = await s.execute(
            delete(BankTransaction).where(BankTransaction.dedupe_key.like("seed:%"))
        )
        await s.execute(delete(Account).where(Account.display_name == SEED_ACCOUNT))
        await s.commit()
        print(f"removed {result.rowcount} seeded transactions")  # type: ignore[attr-defined]
    await engine.dispose()


if __name__ == "__main__":
    asyncio.run(remove() if "--remove" in sys.argv else seed())
