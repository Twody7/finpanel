from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from finpanel.core.audit import AuditLog, record


async def test_record_persists_row(db: AsyncSession) -> None:
    await record(
        db,
        "login.success",
        actor_user_id=None,
        target_type="user",
        target_id="x",
        metadata={"ip": "1.2.3.4"},
        ip="1.2.3.4",
    )
    await db.flush()
    row = (await db.execute(select(AuditLog))).scalars().first()
    assert row is not None and row.action == "login.success" and row.metadata_["ip"] == "1.2.3.4"
