"""Things the household owns or owes that no account holds, and what each was worth on a day.

The newest value is the item's current one; the earliest day is when it came into the
household. Audit rows carry the kind and the day only: a name or an amount says too much.
"""

from __future__ import annotations

import uuid
from datetime import date
from decimal import Decimal

from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from finpanel.core.audit import record as audit
from finpanel.core.errors import Conflict, NotFound
from finpanel.modules.investments import service as investments
from finpanel.modules.networth.errors import Unprocessable
from finpanel.modules.networth.models import (
    OWED_KINDS,
    OWNED_KINDS,
    NetWorthItem,
    NetWorthValue,
)
from finpanel.modules.networth.schemas import (
    ItemIn,
    ItemOut,
    ItemPatch,
    ValueIn,
    ValueOut,
)

ITEM_NOT_FOUND = "Item not found"
VALUE_NOT_FOUND = "Value not found"
TARGET = "net_worth_item"


def side_of(kind: str) -> str:
    return "owned" if kind in OWNED_KINDS else "owed"


def _not_future(day: date, field: str) -> None:
    if day > investments.today():
        raise Unprocessable(f"{field}: A value can't be dated in the future")


async def _item(
    session: AsyncSession,
    household_id: uuid.UUID,
    item_id: uuid.UUID,
    *,
    for_update: bool = False,
) -> NetWorthItem:
    """The household's item; `for_update` locks its row so value writes on it queue up."""
    query = select(NetWorthItem).where(
        NetWorthItem.id == item_id, NetWorthItem.household_id == household_id
    )
    if for_update:
        query = query.with_for_update()
    item = await session.scalar(query)
    if item is None:
        raise NotFound(ITEM_NOT_FOUND)
    return item


async def _values(session: AsyncSession, item_id: uuid.UUID) -> list[NetWorthValue]:
    return list(
        await session.scalars(
            select(NetWorthValue)
            .where(NetWorthValue.item_id == item_id)
            .order_by(NetWorthValue.day.desc())
        )
    )


def _out(item: NetWorthItem, values: list[NetWorthValue]) -> ItemOut:
    """`values` newest first and never empty: an item keeps at least one."""
    return ItemOut(
        id=item.id,
        name=item.name,
        kind=item.kind,
        side=side_of(item.kind),
        currency=item.currency,
        liquid=item.liquid,
        value=values[0].amount,
        value_day=values[0].day,
        since=values[-1].day,
    )


async def list_items(session: AsyncSession, household_id: uuid.UUID) -> list[ItemOut]:
    items = list(
        await session.scalars(select(NetWorthItem).where(NetWorthItem.household_id == household_id))
    )
    by_item: dict[uuid.UUID, list[NetWorthValue]] = {i.id: [] for i in items}
    if items:
        rows = await session.scalars(
            select(NetWorthValue)
            .where(NetWorthValue.item_id.in_(by_item))
            .order_by(NetWorthValue.day.desc())
        )
        for v in rows:
            by_item[v.item_id].append(v)
    # Owned first, then by name.
    items.sort(key=lambda i: (side_of(i.kind) != "owned", i.name.casefold(), str(i.id)))
    return [_out(i, by_item[i.id]) for i in items if by_item[i.id]]


async def items_with_values(
    session: AsyncSession, household_id: uuid.UUID
) -> list[tuple[NetWorthItem, list[tuple[date, Decimal]]]]:
    """Every item with its values oldest first, for the figures."""
    items = list(
        await session.scalars(
            select(NetWorthItem)
            .where(NetWorthItem.household_id == household_id)
            .order_by(NetWorthItem.name, NetWorthItem.id)
        )
    )
    by_item: dict[uuid.UUID, list[tuple[date, Decimal]]] = {i.id: [] for i in items}
    if items:
        rows = await session.scalars(
            select(NetWorthValue)
            .where(NetWorthValue.item_id.in_(by_item))
            .order_by(NetWorthValue.day)
        )
        for v in rows:
            by_item[v.item_id].append((v.day, v.amount))
    return [(i, by_item[i.id]) for i in items]


async def create_item(
    session: AsyncSession, actor_id: uuid.UUID, household_id: uuid.UUID, data: ItemIn
) -> ItemOut:
    _not_future(data.since, "since")
    item = NetWorthItem(
        household_id=household_id,
        name=data.name,
        kind=data.kind,
        currency=data.currency,
        liquid=data.liquid,
    )
    session.add(item)
    await session.flush()
    value = NetWorthValue(item_id=item.id, day=data.since, amount=data.value)
    session.add(value)
    await session.flush()
    await audit(
        session,
        "networth.item_added",
        actor_user_id=actor_id,
        target_type=TARGET,
        target_id=str(item.id),
        metadata={"kind": item.kind, "day": data.since.isoformat()},
    )
    return _out(item, [value])


async def update_item(
    session: AsyncSession,
    actor_id: uuid.UUID,
    household_id: uuid.UUID,
    item_id: uuid.UUID,
    data: ItemPatch,
) -> ItemOut:
    item = await _item(session, household_id, item_id)
    kind = data.kind if data.kind is not None else item.kind
    if side_of(kind) != side_of(item.kind):
        raise Conflict("An item can't change between owned and owed")
    liquid = data.liquid if data.liquid is not None else item.liquid
    if liquid and kind in OWED_KINDS:
        raise Unprocessable("liquid: A debt can't be marked liquid")
    if data.name is not None:
        item.name = data.name
    item.kind = kind
    item.liquid = liquid
    await session.flush()
    await audit(
        session,
        "networth.item_updated",
        actor_user_id=actor_id,
        target_type=TARGET,
        target_id=str(item.id),
        metadata={"kind": item.kind},
    )
    return _out(item, await _values(session, item.id))


async def delete_item(
    session: AsyncSession, actor_id: uuid.UUID, household_id: uuid.UUID, item_id: uuid.UUID
) -> None:
    item = await _item(session, household_id, item_id)
    kind = item.kind
    await session.delete(item)
    await session.flush()
    await audit(
        session,
        "networth.item_deleted",
        actor_user_id=actor_id,
        target_type=TARGET,
        target_id=str(item_id),
        metadata={"kind": kind},
    )


async def list_values(
    session: AsyncSession, household_id: uuid.UUID, item_id: uuid.UUID
) -> list[ValueOut]:
    await _item(session, household_id, item_id)
    return [ValueOut(id=v.id, day=v.day, amount=v.amount) for v in await _values(session, item_id)]


async def _value(session: AsyncSession, item_id: uuid.UUID, value_id: uuid.UUID) -> NetWorthValue:
    value = await session.scalar(
        select(NetWorthValue).where(NetWorthValue.id == value_id, NetWorthValue.item_id == item_id)
    )
    if value is None:
        raise NotFound(VALUE_NOT_FOUND)
    return value


async def _day_taken(
    session: AsyncSession, item_id: uuid.UUID, day: date, *, but: uuid.UUID | None = None
) -> bool:
    query = select(NetWorthValue.id).where(
        NetWorthValue.item_id == item_id, NetWorthValue.day == day
    )
    if but is not None:
        query = query.where(NetWorthValue.id != but)
    return await session.scalar(query) is not None


DAY_TAKEN = "There's already a value on that day"


async def add_value(
    session: AsyncSession,
    actor_id: uuid.UUID,
    household_id: uuid.UUID,
    item_id: uuid.UUID,
    data: ValueIn,
) -> ValueOut:
    item = await _item(session, household_id, item_id, for_update=True)
    _not_future(data.day, "day")
    if await _day_taken(session, item_id, data.day):
        raise Conflict(DAY_TAKEN)
    value = NetWorthValue(item_id=item_id, day=data.day, amount=data.amount)
    session.add(value)
    await _flush_day(session)
    await audit(
        session,
        "networth.value_added",
        actor_user_id=actor_id,
        target_type=TARGET,
        target_id=str(item_id),
        metadata={"kind": item.kind, "day": data.day.isoformat()},
    )
    return ValueOut(id=value.id, day=value.day, amount=value.amount)


async def _flush_day(session: AsyncSession) -> None:
    """A concurrent write to the same day loses on the unique index: say so as a conflict."""
    try:
        async with session.begin_nested():
            await session.flush()
    except IntegrityError as exc:
        raise Conflict(DAY_TAKEN) from exc


async def update_value(
    session: AsyncSession,
    actor_id: uuid.UUID,
    household_id: uuid.UUID,
    item_id: uuid.UUID,
    value_id: uuid.UUID,
    data: ValueIn,
) -> ValueOut:
    item = await _item(session, household_id, item_id, for_update=True)
    value = await _value(session, item_id, value_id)
    _not_future(data.day, "day")
    if await _day_taken(session, item_id, data.day, but=value_id):
        raise Conflict(DAY_TAKEN)
    value.day = data.day
    value.amount = data.amount
    await _flush_day(session)
    await audit(
        session,
        "networth.value_updated",
        actor_user_id=actor_id,
        target_type=TARGET,
        target_id=str(item_id),
        metadata={"kind": item.kind, "day": data.day.isoformat()},
    )
    return ValueOut(id=value.id, day=value.day, amount=value.amount)


async def delete_value(
    session: AsyncSession,
    actor_id: uuid.UUID,
    household_id: uuid.UUID,
    item_id: uuid.UUID,
    value_id: uuid.UUID,
) -> None:
    item = await _item(session, household_id, item_id, for_update=True)
    value = await _value(session, item_id, value_id)
    if len(await _values(session, item_id)) <= 1:
        raise Conflict("An item keeps at least one value")
    day = value.day
    await session.delete(value)
    await session.flush()
    await audit(
        session,
        "networth.value_deleted",
        actor_user_id=actor_id,
        target_type=TARGET,
        target_id=str(item_id),
        metadata={"kind": item.kind, "day": day.isoformat()},
    )
