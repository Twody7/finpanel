from __future__ import annotations

from pathlib import Path

from alembic import command
from alembic.config import Config
from alembic.script import ScriptDirectory
from sqlalchemy import create_engine, text

ADVISORY_LOCK_ID = 727_001
_BACKEND_ROOT = Path(__file__).resolve().parents[3]


def _sync_url(url: str) -> str:
    return url.replace("postgresql+asyncpg://", "postgresql+psycopg://")


def _config(database_url: str | None = None) -> Config:
    cfg = Config(str(_BACKEND_ROOT / "alembic.ini"))
    cfg.set_main_option("script_location", str(_BACKEND_ROOT / "alembic"))
    if database_url is not None:
        cfg.set_main_option("sqlalchemy.url", database_url)
    return cfg


def known_revisions() -> frozenset[str]:
    """Every revision this release's migrations know: a backup at any other is from a newer
    finpanel."""
    script = ScriptDirectory.from_config(_config())
    return frozenset(rev.revision for rev in script.walk_revisions())


def head_revision() -> str:
    head = ScriptDirectory.from_config(_config()).get_current_head()
    if head is None:
        raise RuntimeError("no migrations found")
    return head


def run_migrations(database_url: str) -> None:
    """Apply `alembic upgrade head`, serialised across processes with a Postgres advisory lock."""
    cfg = _config(database_url)
    lock_engine = create_engine(_sync_url(database_url))
    with lock_engine.connect() as conn:
        conn.execute(text("select pg_advisory_lock(:id)"), {"id": ADVISORY_LOCK_ID})
        try:
            command.upgrade(cfg, "head")
        finally:
            conn.execute(text("select pg_advisory_unlock(:id)"), {"id": ADVISORY_LOCK_ID})
    lock_engine.dispose()
