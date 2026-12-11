from __future__ import annotations

import asyncio
from pathlib import Path
from typing import Any

import pytest
from alembic import command
from alembic.autogenerate import compare_metadata
from alembic.config import Config
from alembic.migration import MigrationContext
from sqlalchemy import Connection
from sqlalchemy import exc as sa_exc
from sqlalchemy import text as sa_text
from sqlalchemy.ext.asyncio import create_async_engine

from finpanel.core.db import Base
from finpanel.core.models_registry import import_all_models

BACKEND_DIR = Path(__file__).resolve().parents[1]


def _config(url: str) -> Config:
    cfg = Config(str(BACKEND_DIR / "alembic.ini"))
    cfg.set_main_option("script_location", str(BACKEND_DIR / "alembic"))
    cfg.set_main_option("sqlalchemy.url", url)
    return cfg


def test_the_expenses_migration_downgrades_and_upgrades_cleanly(pg_url: str) -> None:
    """Round-trips 0003 on the session database and leaves it at head for later tests."""
    cfg = _config(pg_url)
    command.downgrade(cfg, "0002")
    command.upgrade(cfg, "head")


def _app_table(obj: Any, name: str | None, type_: str, reflected: bool, _: Any) -> bool:
    """Only the application's own tables: test modules map throwaway tables onto `Base` too."""
    if type_ != "table":
        return True
    return reflected or any(
        m.local_table is obj and m.class_.__module__.startswith("finpanel.")
        for m in Base.registry.mappers
    )


def _drift(connection: Connection) -> list[Any]:
    ctx = MigrationContext.configure(connection, opts={"include_object": _app_table})
    return list(compare_metadata(ctx, Base.metadata))


def test_the_schema_at_head_matches_the_models(pg_url: str) -> None:
    """A model change without its migration (or the reverse) shows up here, not in production."""
    command.upgrade(_config(pg_url), "head")
    import_all_models()

    async def diff() -> list[Any]:
        engine = create_async_engine(pg_url)
        try:
            async with engine.connect() as conn:
                return await conn.run_sync(_drift)
        finally:
            await engine.dispose()

    assert asyncio.run(diff()) == []


def _sql(url: str, statement: str) -> list[Any]:
    async def run() -> list[Any]:
        engine = create_async_engine(url)
        try:
            async with engine.begin() as conn:
                result = await conn.execute(sa_text(statement))
                return list(result.all()) if result.returns_rows else []
        finally:
            await engine.dispose()

    return asyncio.run(run())


def test_the_monthly_plan_migration_round_trips_and_renames_the_page(pg_url: str) -> None:
    cfg = _config(pg_url)
    command.downgrade(cfg, "0004")
    _sql(
        pg_url,
        "INSERT INTO setting (key, value_plain, is_secret) "
        'VALUES (\'navigation.enabled_pages\', \'["home", "transfers", "expenses"]\', false) '
        "ON CONFLICT (key) DO UPDATE SET value_plain = excluded.value_plain",
    )
    try:
        command.upgrade(cfg, "head")
        assert _sql(
            pg_url, "SELECT value_plain FROM setting WHERE key = 'navigation.enabled_pages'"
        ) == [(["home", "plan", "expenses", "networth", "utilities", "trackers"],)]
        command.downgrade(cfg, "0004")
        assert _sql(
            pg_url, "SELECT value_plain FROM setting WHERE key = 'navigation.enabled_pages'"
        ) == [(["home", "transfers", "expenses"],)]
    finally:
        _sql(pg_url, "DELETE FROM setting WHERE key = 'navigation.enabled_pages'")
        command.upgrade(cfg, "head")


def test_the_everyday_migration_hides_existing_destinations_and_round_trips(pg_url: str) -> None:
    """0006 adds account.in_expenses, false for accounts already in a savings or investing role."""
    cfg = _config(pg_url)
    command.downgrade(cfg, "0005")
    try:
        _sql(
            pg_url,
            "INSERT INTO household (id, name, base_currency, locale, number_format, "
            "setup_completed, singleton) VALUES ('00000000-0000-7000-8000-0000000000e0', "
            "'Migration test', 'EUR', 'en-GB', 'auto', false, true)",
        )
        _sql(
            pg_url,
            "INSERT INTO account (id, household_id, kind, display_name, currency, "
            "include_in_totals, sync_interval_hours, history_days) VALUES "
            "('00000000-0000-7000-8000-0000000000e1', '00000000-0000-7000-8000-0000000000e0', "
            "'manual', 'Mig everyday', 'EUR', true, 6, 90), "
            "('00000000-0000-7000-8000-0000000000e2', '00000000-0000-7000-8000-0000000000e0', "
            "'manual', 'Mig savings', 'EUR', true, 6, 90), "
            "('00000000-0000-7000-8000-0000000000e3', '00000000-0000-7000-8000-0000000000e0', "
            "'manual', 'Mig loose', 'EUR', true, 6, 90)",
        )
        _sql(
            pg_url,
            "INSERT INTO plan_account (id, household_id, account_id, role, buffer, share) VALUES "
            "(gen_random_uuid(), '00000000-0000-7000-8000-0000000000e0', "
            "'00000000-0000-7000-8000-0000000000e1', 'everyday', 0, NULL), "
            "(gen_random_uuid(), '00000000-0000-7000-8000-0000000000e0', "
            "'00000000-0000-7000-8000-0000000000e2', 'savings', NULL, 100)",
        )
        command.upgrade(cfg, "head")
        assert _sql(
            pg_url,
            "SELECT display_name, in_expenses FROM account "
            "WHERE household_id = '00000000-0000-7000-8000-0000000000e0' ORDER BY display_name",
        ) == [("Mig everyday", True), ("Mig loose", True), ("Mig savings", False)]
        command.downgrade(cfg, "0005")
        assert _sql(
            pg_url,
            "SELECT count(*) FROM information_schema.columns "
            "WHERE table_name = 'account' AND column_name = 'in_expenses'",
        ) == [(0,)]
    finally:
        _sql(
            pg_url,
            "DELETE FROM plan_account WHERE household_id = '00000000-0000-7000-8000-0000000000e0'",
        )
        _sql(
            pg_url,
            "DELETE FROM account WHERE household_id = '00000000-0000-7000-8000-0000000000e0'",
        )
        _sql(pg_url, "DELETE FROM household WHERE id = '00000000-0000-7000-8000-0000000000e0'")
        command.upgrade(cfg, "head")


def test_the_expenses_and_rules_migration_round_trips(pg_url: str) -> None:
    """Round-trips 0007 (rule amounts and labels, entry sources) and leaves the database at head."""
    cfg = _config(pg_url)
    source = (
        "SELECT column_default FROM information_schema.columns "
        "WHERE table_name = 'bank_transaction' AND column_name = 'source'"
    )
    command.downgrade(cfg, "0006")
    try:
        assert _sql(pg_url, source) == []
        # Rows a person added by hand before a downgrade, and a bank row whose own id happens
        # to start like a hand-added row's key.
        _sql(
            pg_url,
            "INSERT INTO household (id, name, base_currency, locale, number_format, "
            "setup_completed, singleton) VALUES ('00000000-0000-7000-8000-0000000000f0', "
            "'Migration test', 'EUR', 'en-GB', 'auto', false, true)",
        )
        _sql(
            pg_url,
            "INSERT INTO account (id, household_id, kind, display_name, currency, "
            "include_in_totals, sync_interval_hours, history_days, in_expenses) VALUES "
            "('00000000-0000-7000-8000-0000000000f1', '00000000-0000-7000-8000-0000000000f0', "
            "'manual', 'Mig cash', 'EUR', true, 6, 90, true)",
        )
        _sql(
            pg_url,
            "INSERT INTO bank_transaction (id, household_id, account_id, dedupe_key, "
            "provider_transaction_id, amount, currency, status, effective_date, raw, "
            "last_seen_at) VALUES "
            "('00000000-0000-7000-8000-0000000000f2', '00000000-0000-7000-8000-0000000000f0', "
            "'00000000-0000-7000-8000-0000000000f1', "
            "'manual:0b9f3c1e-0000-4000-8000-000000000001', NULL, -3.5, 'EUR', 'booked', "
            "'2026-09-02', '{}', now()), "
            "('00000000-0000-7000-8000-0000000000f3', '00000000-0000-7000-8000-0000000000f0', "
            "'00000000-0000-7000-8000-0000000000f1', 'manual:odd-bank-id', "
            "'manual:odd-bank-id', -4.5, 'EUR', 'booked', '2026-09-02', '{}', now())",
        )
        command.upgrade(cfg, "head")
        assert _sql(pg_url, source) == [("'bank'::character varying",)]
        assert _sql(
            pg_url,
            "SELECT dedupe_key, source FROM bank_transaction "
            "WHERE household_id = '00000000-0000-7000-8000-0000000000f0' ORDER BY amount",
        ) == [
            ("manual:odd-bank-id", "bank"),
            ("manual:0b9f3c1e-0000-4000-8000-000000000001", "manual"),
        ]
    finally:
        command.upgrade(cfg, "head")
        _sql(
            pg_url,
            "DELETE FROM bank_transaction "
            "WHERE household_id = '00000000-0000-7000-8000-0000000000f0'",
        )
        _sql(
            pg_url,
            "DELETE FROM account WHERE household_id = '00000000-0000-7000-8000-0000000000f0'",
        )
        _sql(pg_url, "DELETE FROM household WHERE id = '00000000-0000-7000-8000-0000000000f0'")


def test_the_in_totals_migration_counts_every_account_and_round_trips(pg_url: str) -> None:
    """0008 drops account.include_in_totals: every account counts. The downgrade brings the
    column back, true for every row."""
    cfg = _config(pg_url)
    column = (
        "SELECT count(*) FROM information_schema.columns "
        "WHERE table_name = 'account' AND column_name = 'include_in_totals'"
    )
    command.downgrade(cfg, "0007")
    try:
        _sql(
            pg_url,
            "INSERT INTO household (id, name, base_currency, locale, number_format, "
            "setup_completed, singleton) VALUES ('00000000-0000-7000-8000-0000000000d0', "
            "'Migration test', 'EUR', 'en-GB', 'auto', false, true)",
        )
        _sql(
            pg_url,
            "INSERT INTO account (id, household_id, kind, display_name, currency, "
            "include_in_totals, sync_interval_hours, history_days, in_expenses) VALUES "
            "('00000000-0000-7000-8000-0000000000d1', '00000000-0000-7000-8000-0000000000d0', "
            "'manual', 'Mig left out', 'EUR', false, 6, 90, true)",
        )
        command.upgrade(cfg, "head")
        assert _sql(pg_url, column) == [(0,)]
        command.downgrade(cfg, "0007")
        assert _sql(pg_url, column) == [(1,)]
        assert _sql(
            pg_url,
            "SELECT include_in_totals FROM account "
            "WHERE id = '00000000-0000-7000-8000-0000000000d1'",
        ) == [(True,)]
    finally:
        command.upgrade(cfg, "head")
        _sql(
            pg_url,
            "DELETE FROM account WHERE household_id = '00000000-0000-7000-8000-0000000000d0'",
        )
        _sql(pg_url, "DELETE FROM household WHERE id = '00000000-0000-7000-8000-0000000000d0'")


def test_known_revisions_and_head_match_the_migrations_folder(pg_url: str) -> None:
    from finpanel.core import migrations

    known = migrations.known_revisions()
    assert {"0001", "0008"} <= known and "9999" not in known
    assert migrations.head_revision() in known

    async def _current() -> str:
        engine = create_async_engine(pg_url)
        async with engine.connect() as conn:
            rev = (
                await conn.execute(sa_text("select version_num from alembic_version"))
            ).scalar_one()
        await engine.dispose()
        return str(rev)

    assert asyncio.run(_current()) == migrations.head_revision()


def test_the_schedules_migration_keeps_rules_monthly_and_round_trips(pg_url: str) -> None:
    """0011 gives every existing rule the monthly schedule and no planned amount."""
    cfg = _config(pg_url)
    command.downgrade(cfg, "0010")
    try:
        _sql(
            pg_url,
            "INSERT INTO household (id, name, base_currency, locale, number_format, "
            "setup_completed, singleton) VALUES ('00000000-0000-7000-8000-0000000000d0', "
            "'Migration test', 'EUR', 'en-GB', 'auto', false, true)",
        )
        _sql(
            pg_url,
            "INSERT INTO categorisation_rule (id, household_id, pattern, action, is_recurring, "
            "enabled, months_earlier) VALUES ('00000000-0000-7000-8000-0000000000d1', "
            "'00000000-0000-7000-8000-0000000000d0', 'insurer example', 'categorise', "
            "true, true, 0)",
        )
        command.upgrade(cfg, "0011")
        assert _sql(
            pg_url,
            "SELECT frequency, due_month IS NULL, planned_amount IS NULL, planned_currency IS NULL "
            "FROM categorisation_rule WHERE household_id = '00000000-0000-7000-8000-0000000000d0'",
        ) == [("monthly", True, True, True)]
        # A bill added by hand has no pattern; a downgrade drops it.
        _sql(
            pg_url,
            "INSERT INTO categorisation_rule (id, household_id, pattern, action, is_recurring, "
            "enabled, months_earlier, label, planned_amount, planned_currency) VALUES "
            "('00000000-0000-7000-8000-0000000000d2', '00000000-0000-7000-8000-0000000000d0', "
            "NULL, 'categorise', true, true, 0, 'Quarterly tax', 100, 'EUR')",
        )
        command.downgrade(cfg, "0010")
        assert _sql(
            pg_url,
            "SELECT pattern FROM categorisation_rule "
            "WHERE household_id = '00000000-0000-7000-8000-0000000000d0'",
        ) == [("insurer example",)]
        command.upgrade(cfg, "0011")
    finally:
        _sql(
            pg_url,
            "DELETE FROM categorisation_rule "
            "WHERE household_id = '00000000-0000-7000-8000-0000000000d0'",
        )
        _sql(pg_url, "DELETE FROM household WHERE id = '00000000-0000-7000-8000-0000000000d0'")
        command.upgrade(cfg, "head")


def test_the_custom_months_migration_round_trips(pg_url: str) -> None:
    """0012 lets a bill name its months; a downgrade makes a custom one monthly again."""
    cfg = _config(pg_url)
    try:
        _sql(
            pg_url,
            "INSERT INTO household (id, name, base_currency, locale, number_format, "
            "setup_completed, singleton) VALUES ('00000000-0000-7000-8000-0000000000d0', "
            "'Migration test', 'EUR', 'en-GB', 'auto', false, true)",
        )
        _sql(
            pg_url,
            "INSERT INTO categorisation_rule (id, household_id, pattern, action, is_recurring, "
            "enabled, months_earlier, frequency, months) VALUES "
            "('00000000-0000-7000-8000-0000000000d1', '00000000-0000-7000-8000-0000000000d0', "
            "'water example', 'categorise', true, true, 0, 'custom', '{1,4,9}')",
        )
        for bad in ("'{}'", "'{13}'", "NULL"):
            with pytest.raises(sa_exc.IntegrityError):
                _sql(
                    pg_url,
                    "INSERT INTO categorisation_rule (id, household_id, pattern, action, "  # noqa: S608 - bad is one of the literals above
                    "is_recurring, enabled, months_earlier, frequency, months) VALUES "
                    "('00000000-0000-7000-8000-0000000000d2', "
                    "'00000000-0000-7000-8000-0000000000d0', 'other', 'categorise', true, "
                    f"true, 0, 'custom', {bad})",
                )
        command.downgrade(cfg, "0011")
        assert _sql(
            pg_url,
            "SELECT frequency, due_month FROM categorisation_rule "
            "WHERE household_id = '00000000-0000-7000-8000-0000000000d0'",
        ) == [("monthly", None)]
        command.upgrade(cfg, "head")
    finally:
        _sql(
            pg_url,
            "DELETE FROM categorisation_rule "
            "WHERE household_id = '00000000-0000-7000-8000-0000000000d0'",
        )
        _sql(pg_url, "DELETE FROM household WHERE id = '00000000-0000-7000-8000-0000000000d0'")
        command.upgrade(cfg, "head")


def test_the_people_migration_round_trips(pg_url: str) -> None:
    """0013 adds the unfinished sign-in columns; a person already there has nothing to finish."""
    cfg = _config(pg_url)
    columns = (
        "SELECT column_name FROM information_schema.columns WHERE table_name = 'user' "
        "AND column_name IN ('must_change_password', 'sign_in_deadline', "
        "'totp_pending_secret_encrypted') ORDER BY column_name"
    )
    command.downgrade(cfg, "0012")
    try:
        _sql(
            pg_url,
            "INSERT INTO household (id, name, base_currency, locale, number_format, "
            "setup_completed, singleton) VALUES ('00000000-0000-7000-8000-0000000000c0', "
            "'Migration test', 'EUR', 'en-GB', 'auto', false, true)",
        )
        _sql(
            pg_url,
            'INSERT INTO "user" (id, household_id, username, password_hash, totp_enabled, '
            "recovery_codes_hash, failed_login_count) VALUES "
            "('00000000-0000-7000-8000-0000000000c1', '00000000-0000-7000-8000-0000000000c0', "
            "'sam', 'not-a-hash', true, '{}', 0)",
        )
        command.upgrade(cfg, "0013")
        assert _sql(pg_url, columns) == [
            ("must_change_password",),
            ("sign_in_deadline",),
            ("totp_pending_secret_encrypted",),
        ]
        assert _sql(
            pg_url,
            "SELECT must_change_password, sign_in_deadline, totp_pending_secret_encrypted "
            'FROM "user" '
            "WHERE id = '00000000-0000-7000-8000-0000000000c1'",
        ) == [(False, None, None)]
        command.downgrade(cfg, "0012")
        assert _sql(pg_url, columns) == []
        command.upgrade(cfg, "head")
    finally:
        _sql(pg_url, "DELETE FROM \"user\" WHERE id = '00000000-0000-7000-8000-0000000000c1'")
        _sql(pg_url, "DELETE FROM household WHERE id = '00000000-0000-7000-8000-0000000000c0'")
        command.upgrade(cfg, "head")


def test_0014_turns_networth_page_on(pg_url: str) -> None:
    """0014 adds the Net worth page to a stored page list, once, and leaves no row alone."""
    cfg = _config(pg_url)

    def _store(value: str | None) -> None:
        _sql(pg_url, "DELETE FROM setting WHERE key = 'navigation.enabled_pages'")
        if value is not None:
            _sql(
                pg_url,
                "INSERT INTO setting (key, value_plain, is_secret) "  # noqa: S608
                f"VALUES ('navigation.enabled_pages', '{value}'::jsonb, false)",
            )

    def _read() -> list[Any]:
        return _sql(
            pg_url, "SELECT value_plain FROM setting WHERE key = 'navigation.enabled_pages'"
        )

    command.downgrade(cfg, "0013")
    try:
        _store('["home","plan"]')
        command.upgrade(cfg, "0014")
        assert _read() == [(["home", "plan", "networth"],)]
        command.downgrade(cfg, "0013")
        assert _read() == [(["home", "plan"],)]

        _store('["home","networth"]')
        command.upgrade(cfg, "0014")
        assert _read() == [(["home", "networth"],)]
        command.downgrade(cfg, "0013")

        _store(None)
        command.upgrade(cfg, "0014")
        assert _read() == []
        assert _sql(
            pg_url,
            "SELECT to_regclass('net_worth_item') IS NOT NULL, "
            "to_regclass('net_worth_value') IS NOT NULL",
        ) == [(True, True)]
        command.downgrade(cfg, "0013")
        assert _sql(pg_url, "SELECT to_regclass('net_worth_item') IS NULL") == [(True,)]
    finally:
        _sql(pg_url, "DELETE FROM setting WHERE key = 'navigation.enabled_pages'")
        command.upgrade(cfg, "head")


def test_0016_turns_utilities_page_on(pg_url: str) -> None:
    """0016 adds the Utilities page to a stored page list, once, and creates its table."""
    cfg = _config(pg_url)

    def _store(value: str | None) -> None:
        _sql(pg_url, "DELETE FROM setting WHERE key = 'navigation.enabled_pages'")
        if value is not None:
            _sql(
                pg_url,
                "INSERT INTO setting (key, value_plain, is_secret) "  # noqa: S608
                f"VALUES ('navigation.enabled_pages', '{value}'::jsonb, false)",
            )

    def _read() -> list[Any]:
        return _sql(
            pg_url, "SELECT value_plain FROM setting WHERE key = 'navigation.enabled_pages'"
        )

    command.downgrade(cfg, "0015")
    try:
        _store('["home","plan","networth"]')
        command.upgrade(cfg, "0016")
        assert _read() == [(["home", "plan", "networth", "utilities"],)]
        command.downgrade(cfg, "0015")
        assert _read() == [(["home", "plan", "networth"],)]

        _store('["home","utilities"]')
        command.upgrade(cfg, "0016")
        assert _read() == [(["home", "utilities"],)]
        command.downgrade(cfg, "0015")

        _store(None)
        command.upgrade(cfg, "0016")
        assert _read() == []
        assert _sql(
            pg_url,
            "SELECT to_regclass('utility_month') IS NOT NULL, "
            "EXISTS (SELECT 1 FROM information_schema.columns "
            "WHERE table_name = 'category' AND column_name = 'unit')",
        ) == [(True, True)]
        command.downgrade(cfg, "0015")
        assert _sql(
            pg_url,
            "SELECT to_regclass('utility_month') IS NULL, "
            "NOT EXISTS (SELECT 1 FROM information_schema.columns "
            "WHERE table_name = 'category' AND column_name = 'unit')",
        ) == [(True, True)]
    finally:
        _sql(pg_url, "DELETE FROM setting WHERE key = 'navigation.enabled_pages'")
        command.upgrade(cfg, "head")


def test_0016_switches_utility_off_on_income_categories(pg_url: str) -> None:
    """A utility flag on an income category cannot mean anything: 0016 clears it."""
    cfg = _config(pg_url)
    hid = "00000000-0000-7000-8000-0000000000d0"
    command.downgrade(cfg, "0015")
    try:
        _sql(
            pg_url,
            "INSERT INTO household (id, name, base_currency, locale, number_format, "  # noqa: S608
            f"setup_completed, singleton) VALUES ('{hid}', "
            "'Migration test', 'EUR', 'en-GB', 'auto', false, true)",
        )
        for n, kind in (("1", "income"), ("2", "expense")):
            _sql(
                pg_url,
                "INSERT INTO category (id, household_id, name, emoji, kind, is_utility, "  # noqa: S608
                f"sort_order) VALUES ('00000000-0000-7000-8000-0000000000d{n}', '{hid}', "
                f"'Cat {n}', 'x', '{kind}', true, 0)",
            )
        command.upgrade(cfg, "0016")
        assert _sql(
            pg_url,
            f"SELECT kind, is_utility FROM category WHERE household_id = '{hid}' ORDER BY kind",  # noqa: S608
        ) == [
            ("expense", True),
            ("income", False),
        ]
    finally:
        _sql(pg_url, f"DELETE FROM category WHERE household_id = '{hid}'")  # noqa: S608
        _sql(pg_url, f"DELETE FROM household WHERE id = '{hid}'")  # noqa: S608
        command.upgrade(cfg, "head")


def test_0019_turns_tours_off_for_people_already_there(pg_url: str) -> None:
    """A person present before 0019 starts with tours off; one added after has none stored."""
    cfg = _config(pg_url)
    command.downgrade(cfg, "0018")
    try:
        _sql(
            pg_url,
            "INSERT INTO household (id, name, base_currency, locale, number_format, "
            "setup_completed, singleton) VALUES ('00000000-0000-7000-8000-0000000000d0', "
            "'Migration test', 'EUR', 'en-GB', 'auto', false, true)",
        )
        _sql(
            pg_url,
            'INSERT INTO "user" (id, household_id, username, password_hash, totp_enabled, '
            "recovery_codes_hash, failed_login_count) VALUES "
            "('00000000-0000-7000-8000-0000000000d1', '00000000-0000-7000-8000-0000000000d0', "
            "'sam', 'not-a-hash', true, '{}', 0)",
        )
        command.upgrade(cfg, "0019")
        _sql(
            pg_url,
            'INSERT INTO "user" (id, household_id, username, password_hash, totp_enabled, '
            "recovery_codes_hash, failed_login_count) VALUES "
            "('00000000-0000-7000-8000-0000000000d2', '00000000-0000-7000-8000-0000000000d0', "
            "'kim', 'not-a-hash', true, '{}', 0)",
        )
        assert _sql(pg_url, 'SELECT username, tours FROM "user" ORDER BY username') == [
            ("kim", {}),
            ("sam", {"seen": [], "off": True}),
        ]
        command.downgrade(cfg, "0018")
        assert (
            _sql(
                pg_url,
                "SELECT column_name FROM information_schema.columns "
                "WHERE table_name = 'user' AND column_name = 'tours'",
            )
            == []
        )
    finally:
        _sql(
            pg_url,
            "DELETE FROM \"user\" WHERE household_id = '00000000-0000-7000-8000-0000000000d0'",
        )
        _sql(pg_url, "DELETE FROM household WHERE id = '00000000-0000-7000-8000-0000000000d0'")
        command.upgrade(cfg, "head")


def test_the_kraken_retries_migration_round_trips(pg_url: str) -> None:
    """0020 gives each Kraken key's row its retry series: none to begin with."""
    cfg = _config(pg_url)
    columns = (
        "SELECT column_name, data_type, is_nullable, column_default "
        "FROM information_schema.columns WHERE table_name = 'exchange_connection' "
        "AND column_name IN ('retry_attempts', 'retry_at') ORDER BY column_name"
    )
    command.downgrade(cfg, "0019")
    try:
        assert _sql(pg_url, columns) == []
        command.upgrade(cfg, "0020")
        assert _sql(pg_url, columns) == [
            ("retry_at", "timestamp with time zone", "YES", None),
            ("retry_attempts", "smallint", "NO", "'0'::smallint"),
        ]
        command.downgrade(cfg, "0019")
        assert _sql(pg_url, columns) == []
    finally:
        command.upgrade(cfg, "head")
