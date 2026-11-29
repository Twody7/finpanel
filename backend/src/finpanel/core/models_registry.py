from __future__ import annotations


def import_all_models() -> None:
    """Import every module's model classes so SQLAlchemy can resolve cross-module foreign keys.

    SQLAlchemy resolves a string-based `ForeignKey("household.id")` by looking up "household"
    in `Base.metadata.tables` - a table only appears there once the module that declares it has
    been imported (importing a module is what registers its `Table`/mapped class on `Base`).
    That resolution is lazy and per-process: it is not "given the codebase as a whole", but
    "given whatever this Python process happened to import". A process that queries a mapped
    class reachable via a foreign key to a table it never imported fails at runtime with
    `NoReferencedTableError`, not at import time, so the failure can hide behind whichever
    code paths happen not to touch the missing relationship (see the worker bank-sync bug:
    `Account.household_id` referenced `household.id`, but the worker never imported
    `household.models`, and 114 job runs succeeded before one finally touched a household
    with an account and crashed).

    Every entrypoint that constructs mapped-class queries against `finpanel.core.db.Base` -
    the API, the worker, and Alembic autogenerate - must therefore import every module's
    models before running any query, not just the ones its own code path happens to touch.
    This function is the single place that list lives, so it cannot drift between entrypoints
    the way alembic/env.py's inline import block and the worker's registration once did.
    """
    import finpanel.core.audit  # noqa: F401
    import finpanel.modules.auth.models  # noqa: F401
    import finpanel.modules.banking.models  # noqa: F401
    import finpanel.modules.categories.models  # noqa: F401
    import finpanel.modules.expenses.models  # noqa: F401
    import finpanel.modules.household.models  # noqa: F401
    import finpanel.modules.investments.models  # noqa: F401
    import finpanel.modules.jobs.models  # noqa: F401
    import finpanel.modules.networth.models  # noqa: F401
    import finpanel.modules.plan.models  # noqa: F401
    import finpanel.modules.settings.models  # noqa: F401
    import finpanel.modules.trackers.models  # noqa: F401
    import finpanel.modules.utilities.models  # noqa: F401
