"""The daily backup holds every feature's data: every table in the database, row for row.

Each table gets invented rows, a real `backup.run` writes them, the dump inside the encrypted
file is read independently, and `restore.restore` puts them back. The tables come from
PostgreSQL's catalog, not from a list kept here, so a feature that adds a table fails this
test until `_seed_everything_else` gives that table a row and the round trip proves it.

What a backup or a restore leaves out on purpose, and nothing else:
- `job_run`'s rows: the job history stays out of every backup (`dump.EXCLUDE_JOB_HISTORY`);
- `session` and `pre_auth`: the restore drops them, they are the old machine's sign-ins;
- `audit_log` gains the restore's own `backup.restored` row.

Rows are compared in PostgreSQL's own text form, so a Numeric keeps its scale and a bytea its
every byte."""

from __future__ import annotations

import base64
import hashlib
import re
from collections.abc import Awaitable, Callable
from datetime import UTC, date, datetime, timedelta
from decimal import Decimal
from pathlib import Path

from sqlalchemy import select, text

from finpanel.core.audit import AuditLog
from finpanel.core.db import make_engine, make_session_factory
from finpanel.core.master_key import MasterKey
from finpanel.modules.auth.models import PreAuth, User
from finpanel.modules.backup import dump, restore
from finpanel.modules.banking.models import (
    Account,
    AccountBalance,
    BankAuthorization,
    BankConnection,
    BankTransaction,
)
from finpanel.modules.categories.models import Category
from finpanel.modules.expenses.models import (
    CategorisationRule,
    CategorisationRuleOption,
    ExpenseImport,
    ImportedMonthTotal,
)
from finpanel.modules.gdrive import service as gdrive
from finpanel.modules.household.models import Household
from finpanel.modules.jobs.models import JobRun
from finpanel.modules.plan.models import (
    MonthClose,
    MonthCloseBalance,
    MonthCloseCategory,
    MonthlyPlan,
    PlanAccount,
    PlanLine,
    PlanTransfer,
)
from finpanel.modules.settings.service import DataKeyProvider, SettingsService
from finpanel.modules.trackers.models import Tracker
from finpanel.modules.utilities.models import UtilityMonth
from tests.conftest import MASTER_KEY
from tests.modules.backup.conftest import (
    PgTools,
    decrypt,
    instant_gate,
    restore_settings,
    seed,
    take_backup,
)
from tests.modules.backup.test_investments_roundtrip import seed_investments

MakeDb = Callable[[], Awaitable[str]]

# Left out of every backup: its rows never reach the dump, its table does.
NOT_BACKED_UP = {"job_run"}
# The old machine's sign-ins: in the backup, dropped by the restore.
DROPPED_BY_RESTORE = {"session", "pre_auth"}
# Bytes covering every value a byte can take, as an encrypted column holds.
EVERY_BYTE = bytes(range(256))
COPY = re.compile(r"^COPY (\S+) \(.*\) FROM stdin;$")


async def _seed_everything_else(url: str) -> None:
    """What the shared seeds don't: two-factor sign-in, a bank connection and its accounts'
    balances and entries, categories, rules, an import, the monthly plan and a closed month,
    a tracker, a utility, Google Drive's connection settings, the audit log and a job run."""
    engine = make_engine(url)
    try:
        async with make_session_factory(engine)() as s:
            hid = (await s.execute(select(Household.id))).scalar_one()
            user = (await s.execute(select(User))).scalar_one()
            user.totp_secret_encrypted = EVERY_BYTE
            user.totp_enabled = True
            user.totp_last_counter = 58_000_001
            user.recovery_codes_hash = ["a" * 64, "b" * 64]
            now = datetime(2026, 10, 20, 12, 0, tzinfo=UTC)
            s.add(PreAuth(user_id=user.id, token_hash="p" * 64, expires_at=now + timedelta(days=1)))

            connection = BankConnection(
                household_id=hid,
                aspsp_name="Invented Bank",
                aspsp_country="PT",
                session_id_encrypted=EVERY_BYTE,
                valid_until=now + timedelta(days=180),
                authorized_at=now,
            )
            s.add(connection)
            await s.flush()
            s.add(
                BankAuthorization(
                    household_id=hid,
                    state_hash="s" * 64,
                    aspsp_name="Invented Bank",
                    aspsp_country="PT",
                    requested_valid_until=now + timedelta(days=180),
                    expires_at=now + timedelta(minutes=15),
                    reconnects_id=connection.id,
                )
            )

            salary = Category(household_id=hid, name="Invented salary", emoji="💼", kind="income")
            groceries = Category(household_id=hid, name="Invented groceries", emoji="🛒")
            water = Category(
                household_id=hid, name="Invented water", emoji="💧", is_utility=True, unit="m³"
            )
            s.add_all([salary, groceries, water])
            await s.flush()
            tracker = Tracker(
                household_id=hid,
                name="Invented side job",
                kind="both",
                income_counted_in=salary.id,
                follow_by="total",
            )
            s.add(tracker)
            await s.flush()
            materials = Category(
                household_id=hid, name="Invented materials", emoji="🧰", tracker_id=tracker.id
            )
            s.add(materials)

            everyday = Account(
                household_id=hid,
                kind="bank",
                connection_id=connection.id,
                provider_uid="invented-uid-1",
                iban="PT50000000000000000000001",
                provider_name="Invented current account",
                display_name="Everyday",
                currency="EUR",
            )
            savings = Account(
                household_id=hid,
                kind="manual",
                display_name="Invented savings",
                currency="EUR",
                in_expenses=False,
            )
            side_job = Account(
                household_id=hid,
                kind="manual",
                display_name="Invented side job account",
                currency="EUR",
                tracker_id=tracker.id,
            )
            s.add_all([everyday, savings, side_job])
            await s.flush()
            s.add_all(
                [
                    AccountBalance(
                        account_id=everyday.id,
                        amount=Decimal("1234.5600"),
                        currency="EUR",
                        balance_type="CLBD",
                        reference_date=now.date(),
                        source="provider",
                        captured_at=now,
                    ),
                    AccountBalance(
                        account_id=savings.id,
                        amount=Decimal("5000.0000"),
                        currency="EUR",
                        balance_type="manual",
                        source="manual",
                        captured_at=now,
                    ),
                ]
            )

            rule = CategorisationRule(
                household_id=hid,
                pattern="invented grocer",
                action="categorise",
                is_recurring=True,
                label="Groceries",
                frequency="custom",
                months=[1, 4, 7, 10],
            )
            bill = CategorisationRule(
                household_id=hid,
                action="categorise",
                is_recurring=True,
                label="Invented water bill",
                frequency="quarterly",
                due_month=2,
                planned_amount=Decimal("45.5000"),
                planned_currency="EUR",
            )
            s.add_all([rule, bill])
            await s.flush()
            s.add_all(
                [
                    CategorisationRuleOption(rule_id=rule.id, category_id=groceries.id, position=0),
                    CategorisationRuleOption(rule_id=bill.id, category_id=water.id, position=0),
                ]
            )
            out = BankTransaction(
                household_id=hid,
                account_id=everyday.id,
                dedupe_key="invented-key-1",
                provider_transaction_id="invented-tx-1",
                amount=Decimal("-42.1700"),
                currency="EUR",
                status="booked",
                booking_date=date(2026, 10, 3),
                effective_date=date(2026, 10, 3),
                remittance_information="INVENTED GROCER LISBOA",
                raw={"note": "invented", "lines": ["one\ttab", "two\nlines"]},
                last_seen_at=now,
                classification="categorised",
                category_id=groceries.id,
                triage_source="rule",
                rule_id=rule.id,
                counts_in_month=date(2026, 9, 1),
                counts_in_source="manual",
            )
            to_savings = BankTransaction(
                household_id=hid,
                account_id=everyday.id,
                dedupe_key="invented-key-2",
                amount=Decimal("-300.0000"),
                currency="EUR",
                status="booked",
                effective_date=date(2026, 10, 5),
                last_seen_at=now,
            )
            by_hand = BankTransaction(
                household_id=hid,
                account_id=side_job.id,
                dedupe_key="manual-invented-3",
                amount=Decimal("150.0000"),
                currency="EUR",
                status="booked",
                effective_date=date(2026, 10, 6),
                last_seen_at=now,
                source="manual",
                date_known=False,
                remittance_information="Invented client",
            )
            s.add_all([out, to_savings, by_hand])

            imported = ExpenseImport(
                household_id=hid, file_name="invented-2025.xlsx", year=2025, created_by=user.id
            )
            s.add(imported)
            await s.flush()
            s.add(
                ImportedMonthTotal(
                    import_id=imported.id,
                    household_id=hid,
                    month=date(2025, 3, 1),
                    category_id=groceries.id,
                    amount=Decimal("-310.2500"),
                    currency="EUR",
                )
            )
            s.add(
                UtilityMonth(
                    household_id=hid,
                    category_id=water.id,
                    month=date(2025, 3, 1),
                    consumption=Decimal("7.2500"),
                    consumption_source="import",
                    sheet_paid=Decimal("21.4000"),
                    sheet_paid_currency="EUR",
                )
            )

            s.add_all(
                [
                    PlanAccount(
                        household_id=hid,
                        account_id=everyday.id,
                        role="everyday",
                        buffer=Decimal("500.0000"),
                    ),
                    PlanAccount(
                        household_id=hid,
                        account_id=savings.id,
                        role="savings",
                        share=Decimal("100"),
                        match_text="INVENTED SAVINGS",
                    ),
                ]
            )
            plan = MonthlyPlan(
                household_id=hid,
                month=date(2026, 10, 1),
                confirmed_at=now,
                available=Decimal("300.0000"),
                everyday_total=Decimal("800.0000"),
                buffers_total=Decimal("500.0000"),
                rounding_step="10",
                currency="EUR",
                frozen={"available": "300.0000", "transfers": [{"share": "100"}]},
            )
            s.add(plan)
            await s.flush()
            s.add_all(
                [
                    PlanLine(plan_id=plan.id, kind="bill", rule_id=bill.id, amount=Decimal("46")),
                    PlanLine(
                        plan_id=plan.id,
                        kind="one_off",
                        label="Invented gift",
                        amount=Decimal("25.0000"),
                        category_id=groceries.id,
                    ),
                    PlanTransfer(
                        plan_id=plan.id,
                        account_id=savings.id,
                        share=Decimal("100"),
                        amount=Decimal("300.0000"),
                        state="matched",
                        transaction_id=to_savings.id,
                        matched_at=now,
                        ignored=["0190a1b2-0000-7000-8000-000000000001"],
                    ),
                ]
            )
            close = MonthClose(
                household_id=hid,
                month=date(2026, 9, 1),
                closed_at=now,
                spent=Decimal("-1520.3300"),
                income=Decimal("2100.0000"),
                net=Decimal("579.6700"),
                currency="EUR",
                plan_id=plan.id,
            )
            s.add(close)
            await s.flush()
            s.add_all(
                [
                    MonthCloseBalance(
                        close_id=close.id,
                        account_id=everyday.id,
                        amount=Decimal("1100.0000"),
                        currency="EUR",
                        as_of=now,
                    ),
                    MonthCloseCategory(
                        close_id=close.id, category_id=groceries.id, amount=Decimal("-310.2500")
                    ),
                ]
            )

            settings = SettingsService(s, DataKeyProvider(base64.b64decode(MASTER_KEY)))
            # Configured but not connected: a restore of a connected one adds a notice setting.
            await settings.set(gdrive.CLIENT_ID, "invented.apps.googleusercontent.com", None)
            await settings.set(gdrive.CLIENT_SECRET, "invented-client-secret", None)
            await settings.set("backup.keep", 21, None)
            s.add(
                AuditLog(
                    actor_user_id=user.id,
                    action="tracker.created",
                    target_type="tracker",
                    target_id=str(tracker.id),
                    metadata_={"name": "Invented side job"},
                    ip="192.0.2.10",
                )
            )
            s.add(JobRun(job_name="investments.snapshot", status="succeeded", payload={}))
            await s.commit()
    finally:
        await engine.dispose()


async def _tables(url: str) -> list[str]:
    """Every table PostgreSQL holds outside its own schemas."""
    engine = make_engine(url)
    try:
        async with engine.connect() as c:
            schemas = (
                await c.execute(
                    text(
                        "select distinct schemaname from pg_tables"
                        " where schemaname not in ('pg_catalog', 'information_schema')"
                    )
                )
            ).scalars()
            # A table in another schema would need its own name below and in the dump's.
            assert list(schemas) == ["public"]
            # Only tables and their indexes: a sequence, a materialized view or a large object
            # would hold data this test doesn't compare yet.
            kinds = (
                await c.execute(
                    text(
                        "select distinct c.relkind::text from pg_class c"
                        " join pg_namespace n on n.oid = c.relnamespace"
                        " where n.nspname = 'public'"
                    )
                )
            ).scalars()
            assert set(kinds) <= {"r", "i"}
            blobs = (await c.execute(text("select count(*) from pg_largeobject_metadata"))).scalar()
            assert blobs == 0
            names = (
                await c.execute(
                    text("select tablename from pg_tables where schemaname = 'public' order by 1")
                )
            ).scalars()
            return list(names)
    finally:
        await engine.dispose()


async def _rows(url: str, tables: list[str]) -> dict[str, list[str]]:
    """Each table's rows in PostgreSQL's text form, sorted."""
    engine = make_engine(url)
    try:
        async with engine.connect() as c:
            rows = {}
            for table in tables:
                # The names come from pg_tables.
                query = f'select t::text from "{table}" t order by 1'  # noqa: S608
                rows[table] = list((await c.execute(text(query))).scalars())
            return rows
    finally:
        await engine.dispose()


def _dumped_rows(sql: str) -> dict[str, int]:
    """How many rows the plain dump's COPY blocks carry, per table. A row is one line: COPY
    writes a newline inside a value as `\\n`."""
    counts: dict[str, int] = {}
    table: str | None = None
    for line in sql.splitlines():
        if table is None:
            if match := COPY.match(line):
                table = match.group(1).removeprefix("public.").strip('"')
                counts[table] = 0
        elif line == "\\.":
            table = None
        else:
            counts[table] += 1
    assert table is None, "the dump ends inside a COPY block"
    return counts


async def _wipe(url: str, tables: list[str]) -> None:
    """What the live data looks like by the time someone restores: none of it."""
    doomed = ", ".join(f'"{t}"' for t in tables if t != "alembic_version")
    engine = make_engine(url)
    try:
        async with engine.begin() as c:
            await c.execute(text(f"truncate {doomed} cascade"))
    finally:
        await engine.dispose()


async def test_every_table_comes_back_whole_from_a_daily_backup(
    restore_db: MakeDb, pg_tools: PgTools, tmp_path: Path
) -> None:
    url = await restore_db()
    await seed(url, MASTER_KEY)
    await seed_investments(url)
    await _seed_everything_else(url)
    tables = await _tables(url)
    before = await _rows(url, tables)
    empty = [t for t, rows in before.items() if not rows]
    # A new feature's table: give it rows in _seed_everything_else.
    assert empty == [], f"no rows seeded in {empty}"

    files = await take_backup(url, tmp_path / "backups", MASTER_KEY, pg_tools.pg_dump)

    # Inside the file, read with a decryption of our own: every table's every row, bar the
    # job history.
    password = hashlib.sha256(MASTER_KEY.encode()).hexdigest().encode()
    sql = decrypt(password, files.backup.read_bytes()).decode()
    assert dump.EXCLUDE_JOB_HISTORY == "--exclude-table-data=public.job_run"
    assert _dumped_rows(sql) == {t: len(before[t]) for t in tables if t not in NOT_BACKED_UP}

    await _wipe(url, tables)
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

    assert await _tables(url) == tables
    after = await _rows(url, tables)
    for table in tables:
        if table in NOT_BACKED_UP | DROPPED_BY_RESTORE:
            assert after[table] == [], table
        elif table == "audit_log":
            added = [row for row in after[table] if row not in before[table]]
            assert len(added) == 1 and "backup.restored" in added[0]
            assert [row for row in after[table] if row in before[table]] == before[table]
        else:
            assert after[table] == before[table], table
