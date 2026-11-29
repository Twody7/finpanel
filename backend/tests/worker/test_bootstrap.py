from __future__ import annotations

import subprocess
import sys
from pathlib import Path

BACKEND_DIR = Path(__file__).resolve().parents[2]


def test_the_worker_entrypoint_registers_settings_descriptors() -> None:
    """The worker never imports finpanel.main, so it must register descriptors itself.

    Run in a subprocess on purpose: this test process has already imported finpanel.main
    (pytest collection pulls it in via the app fixtures), which populates the registry -
    which is precisely why this bug went unnoticed in-process.
    """
    code = (
        "from finpanel.worker.__main__ import register_registries; "
        "from finpanel.core.registry import settings_registry; "
        "register_registries(); "
        "print(len(settings_registry.all()))"
    )
    # S603: the command is a literal defined just above and this interpreter's own path.
    result = subprocess.run(  # noqa: S603
        [sys.executable, "-c", code],
        capture_output=True,
        text=True,
        check=True,
        cwd=BACKEND_DIR,
    )
    assert int(result.stdout.strip()) > 0


def test_the_worker_entrypoint_registers_the_enable_banking_app_id_setting() -> None:
    """The exact lookup that broke bank sync: `SettingsService.get` calls `registry.get()`.

    Without registration this raised KeyError instead of returning None for an unset key,
    which escaped the job handler and failed every scheduled sync run.
    """
    code = (
        "from finpanel.worker.__main__ import register_registries; "
        "from finpanel.core.registry import settings_registry; "
        "register_registries(); "
        "settings_registry.get('enable_banking.app_id'); "
        "print('ok')"
    )
    # S603: the command is a literal defined just above and this interpreter's own path.
    result = subprocess.run(  # noqa: S603
        [sys.executable, "-c", code],
        capture_output=True,
        text=True,
        check=True,
        cwd=BACKEND_DIR,
    )
    assert result.stdout.strip() == "ok"


def test_the_worker_entrypoint_registers_every_mapped_table() -> None:
    """The worker never imports finpanel.main, so nothing else imports every model module.

    SQLAlchemy only resolves `ForeignKey("household.id")`-style references by table name once
    every model class that could define that table has been imported and mapped. A process
    that imports only some of the modules (e.g. the worker, which historically imported
    settings and jobs models but not household/banking/categories) fails at query time with
    NoReferencedTableError instead of at import time - exactly what broke a real sync against
    a household with bank accounts. Run in a subprocess for the same reason as the tests
    above: this test process already imported finpanel.main via the app fixtures, which
    imports every router and therefore every model, masking the bug in-process.
    """
    code = (
        "from finpanel.worker.__main__ import register_registries; "
        "from finpanel.core.db import Base; "
        "register_registries(); "
        "print(','.join(sorted(Base.metadata.tables)))"
    )
    # S603: the command is a literal defined just above and this interpreter's own path.
    result = subprocess.run(  # noqa: S603
        [sys.executable, "-c", code],
        capture_output=True,
        text=True,
        check=True,
        cwd=BACKEND_DIR,
    )
    tables = set(result.stdout.strip().split(","))
    expected = {
        "household",
        "account",
        "account_balance",
        "bank_connection",
        "bank_authorization",
        "bank_transaction",
        "categorisation_rule",
        "categorisation_rule_option",
        "expense_import",
        "imported_month_total",
    }
    missing = expected - tables
    assert not missing, (
        f"worker process is missing tables: {sorted(missing)} (has: {sorted(tables)})"
    )


def test_the_worker_entrypoint_resolves_every_foreign_key() -> None:
    """Guards the whole bug class, not just today's missing tables.

    Even if every module above is imported, a future model with a typo'd `ForeignKey(...)`
    target, or a new module nobody added to the shared import list, would reproduce this
    exact failure mode for a different table. Assert every FK's referenced table name is
    actually present in the metadata once the worker has registered everything it can.
    """
    code = (
        "from finpanel.worker.__main__ import register_registries; "
        "from finpanel.core.db import Base; "
        "register_registries(); "
        "missing = []\n"
        "for table in Base.metadata.tables.values():\n"
        "    for fk in table.foreign_keys:\n"
        "        target = fk.target_fullname.split('.')[0]\n"
        "        if target not in Base.metadata.tables:\n"
        "            missing.append(f'{table.name}.{fk.parent.name} -> {target}')\n"
        "print(';'.join(missing))"
    )
    # S603: the command is a literal defined just above and this interpreter's own path.
    result = subprocess.run(  # noqa: S603
        [sys.executable, "-c", code],
        capture_output=True,
        text=True,
        check=True,
        cwd=BACKEND_DIR,
    )
    unresolved = result.stdout.strip()
    assert unresolved == "", f"unresolved foreign keys in worker process: {unresolved}"


def test_the_worker_entrypoint_registers_the_expenses_sync_hooks() -> None:
    """Rules and transfer pairing run inside the worker's bank sync, which never imports
    finpanel.main - so the worker must register them itself."""
    code = (
        "from finpanel.worker.__main__ import register_registries; "
        "from finpanel.core.registry import sync_floors, sync_hooks; "
        "register_registries(); "
        "print(','.join(name for name, _ in sync_hooks.all())); "
        "print(','.join(sync_floors.names()))"
    )
    # S603: the command is a literal defined just above and this interpreter's own path.
    result = subprocess.run(  # noqa: S603
        [sys.executable, "-c", code], capture_output=True, text=True, check=True, cwd=BACKEND_DIR
    )
    hooks, floors = result.stdout.strip().splitlines()
    assert hooks == "expenses.transfers,expenses.rules,plan.checklist"
    # Without the floor the worker would fetch months whose totals were imported.
    assert floors == "expenses.imports"


def test_the_worker_entrypoint_registers_the_account_dependents() -> None:
    """Deleting an account counts the plan's rows through `account_dependents`; the worker
    registers the same counters as the API so nothing differs between the two processes."""
    code = (
        "from finpanel.worker.__main__ import register_registries; "
        "from finpanel.core.registry import account_dependents; "
        "register_registries(); "
        "print(','.join(account_dependents.names()))"
    )
    # S603: the command is a literal defined just above and this interpreter's own path.
    result = subprocess.run(  # noqa: S603
        [sys.executable, "-c", code],
        capture_output=True,
        text=True,
        check=True,
        cwd=BACKEND_DIR,
    )
    assert "plan" in result.stdout.strip().split(",")


def test_the_worker_entrypoint_registers_the_child_dependents() -> None:
    """What a child owns is counted through `child_dependents` (and what giving an account to a
    child or removing one does, through `account_owner_changing` and `child_deleting`); the
    worker registers the same as the API."""
    code = (
        "from finpanel.worker.__main__ import register_registries; "
        "from finpanel.core.registry import account_owner_changing, child_deleting, "
        "child_dependents; "
        "register_registries(); "
        "print(','.join(child_dependents.names())); "
        "print(','.join(account_owner_changing.names())); "
        "print(','.join(child_deleting.names()))"
    )
    # S603: the command is a literal defined just above and this interpreter's own path.
    result = subprocess.run(  # noqa: S603
        [sys.executable, "-c", code],
        capture_output=True,
        text=True,
        check=True,
        cwd=BACKEND_DIR,
    )
    assert result.stdout.strip().splitlines() == [
        "banking,investments",
        "investments,trackers",
        "investments",
    ]


def test_the_worker_entrypoint_registers_the_backup_job_and_its_settings() -> None:
    code = (
        "from finpanel.worker.__main__ import register_registries; "
        "from finpanel.core.registry import job_registry, settings_registry; "
        "register_registries(); "
        "d = job_registry.get('backup.run'); "
        "print(d.schedule is not None, settings_registry.get('backup.keep').default)"
    )
    # S603: the command is a literal defined just above and this interpreter's own path.
    result = subprocess.run(  # noqa: S603
        [sys.executable, "-c", code],
        capture_output=True,
        text=True,
        check=True,
        cwd=BACKEND_DIR,
    )
    assert result.stdout.strip() == "True 14"


def test_the_worker_entrypoint_registers_the_search_settings() -> None:
    code = (
        "from finpanel.worker.__main__ import register_registries; "
        "from finpanel.core.registry import settings_registry; "
        "register_registries(); "
        "settings_registry.get('expenses.search_engine'); "
        "settings_registry.get('search.brave_api_key'); "
        "print('ok')"
    )
    # S603: the command is a literal defined just above and this interpreter's own path.
    result = subprocess.run(  # noqa: S603
        [sys.executable, "-c", code],
        capture_output=True,
        text=True,
        check=True,
        cwd=BACKEND_DIR,
    )
    assert result.stdout.strip() == "ok"


def test_the_worker_entrypoint_registers_drive_settings_and_the_retry_job() -> None:
    code = (
        "from finpanel.worker.__main__ import register_registries; "
        "from finpanel.core.registry import settings_registry, job_registry; "
        "register_registries(); "
        "print(settings_registry.has('gdrive.client_id'), "
        "settings_registry.has('backup.drive_keep'), "
        "any(d.name == 'backup.drive_retry' for d in job_registry.all()))"
    )
    result = subprocess.run(  # noqa: S603
        [sys.executable, "-c", code], capture_output=True, text=True, check=True, cwd=BACKEND_DIR
    )
    assert result.stdout.strip() == "True True True"


def test_the_worker_entrypoint_registers_the_alpha_vantage_budget_setting() -> None:
    """The worker's price refreshes count Alpha Vantage requests in this internal setting."""
    code = (
        "from finpanel.worker.__main__ import register_registries; "
        "from finpanel.core.registry import settings_registry; "
        "register_registries(); "
        "d = settings_registry.get('pricing.alpha_vantage.usage'); "
        "print(d.type, d.internal)"
    )
    # S603: the command is a literal defined just above and this interpreter's own path.
    result = subprocess.run(  # noqa: S603
        [sys.executable, "-c", code], capture_output=True, text=True, check=True, cwd=BACKEND_DIR
    )
    assert result.stdout.strip() == "json True"


def test_the_worker_entrypoint_registers_the_investments_jobs() -> None:
    """Prices refresh in the worker, which never imports finpanel.main."""
    code = (
        "from finpanel.worker.__main__ import register_registries; "
        "from finpanel.core.registry import job_registry; "
        "register_registries(); "
        "print(','.join(sorted(d.name for d in job_registry.all())))"
    )
    # S603: the command is a literal defined just above and this interpreter's own path.
    result = subprocess.run(  # noqa: S603
        [sys.executable, "-c", code], capture_output=True, text=True, check=True, cwd=BACKEND_DIR
    )
    names = result.stdout.strip().split(",")
    assert "investments.refresh_prices" in names
    assert "investments.snapshot" in names
    assert "investments.logos" in names
    assert "investments.sectors" in names
    assert "investments.kraken_sync" in names


def test_the_worker_entrypoint_registers_the_kraken_sync_all_targets() -> None:
    """Sync all runs in the api, but the registrations are shared code: the worker's must
    match, so a later job that reads them finds them."""
    code = (
        "from finpanel.worker.__main__ import register_registries; "
        "from finpanel.core.registry import external_sync; "
        "register_registries(); "
        "print(','.join(external_sync.names()))"
    )
    # S603: the command is a literal defined just above and this interpreter's own path.
    result = subprocess.run(  # noqa: S603
        [sys.executable, "-c", code], capture_output=True, text=True, check=True, cwd=BACKEND_DIR
    )
    assert result.stdout.strip() == "investments.kraken"


def test_the_worker_entrypoint_registers_the_tracker_facts_provider() -> None:
    """Every module reads trackers through `tracker_facts`; without the provider the worker's
    sync hooks would see no trackers and treat tracker entries as household ones."""
    code = (
        "from finpanel.worker.__main__ import register_registries; "
        "from finpanel.core.registry import tracker_facts; "
        "register_registries(); "
        "print(tracker_facts.provider_name())"
    )
    # S603: the command is a literal defined just above and this interpreter's own path.
    result = subprocess.run(  # noqa: S603
        [sys.executable, "-c", code], capture_output=True, text=True, check=True, cwd=BACKEND_DIR
    )
    assert result.stdout.strip() == "finpanel.modules.trackers.facts"
