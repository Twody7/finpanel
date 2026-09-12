import uuid

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from finpanel.core.db import Base, TimestampMixin, UUIDPrimaryKeyMixin


class _Widget(UUIDPrimaryKeyMixin, TimestampMixin, Base):
    __tablename__ = "test_widget"


def test_uuid7_ids_are_time_ordered() -> None:
    a, b = _Widget(), _Widget()
    assert isinstance(a.id, uuid.UUID) and a.id.version == 7
    assert a.id < b.id


async def test_migrations_create_core_tables(db: AsyncSession) -> None:
    rows = await db.execute(
        text("select table_name from information_schema.tables where table_schema='public'")
    )
    names = {r[0] for r in rows}
    assert {"alembic_version"} <= names
