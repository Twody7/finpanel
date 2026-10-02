from __future__ import annotations

from pathlib import Path

from alembic import command
from alembic.config import Config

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
