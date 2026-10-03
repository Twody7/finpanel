"""Internal transfers: the same money leaving one household account and arriving in another.

Without pairing, a €500 move from the current account to savings reads as €500 spent.
Pairing is automatic only when it is unambiguous from both sides; anything else stays in the
queue with the closest candidate offered as a suggestion.
"""

from __future__ import annotations

import uuid
from collections.abc import Sequence

from sqlalchemy.ext.asyncio import AsyncSession

from finpanel.core.errors import Conflict, NotFound
from finpanel.modules.banking import transaction_service as tx

WINDOW_DAYS = 3


async def pair_transfers(
    session: AsyncSession, household_id: uuid.UUID, ids: Sequence[uuid.UUID]
) -> int:
    paired = 0
    done: set[uuid.UUID] = set()
    for row in await tx.rule_candidates(session, household_id, ids=ids):
        if row.id in done:
            continue
        mine = await tx.transfer_candidates(session, household_id, row, days=WINDOW_DAYS)
        if len(mine) != 1:
            continue
        other = mine[0]
        back = await tx.transfer_candidates(session, household_id, other, days=WINDOW_DAYS)
        if [r.id for r in back] != [row.id]:
            continue
        # Empty when either side was sorted after the candidates were read: nothing paired.
        if await tx.pair_transfer(session, household_id, row.id, other.id, source="transfer_match"):
            done |= {row.id, other.id}
            paired += 1
    return paired


async def possible_transfers(
    session: AsyncSession, household_id: uuid.UUID, rows: Sequence[tx.TxRow]
) -> dict[uuid.UUID, tx.TxRow]:
    out: dict[uuid.UUID, tx.TxRow] = {}
    for row in rows:
        if row.classification is not None or row.status != "booked":
            continue
        found = await tx.transfer_candidates(session, household_id, row, days=WINDOW_DAYS)
        if found:
            out[row.id] = found[0]
    return out


async def check_pair(
    session: AsyncSession, household_id: uuid.UUID, row_id: uuid.UUID, peer_id: uuid.UUID
) -> None:
    rows = await tx.rows_by_ids(session, household_id, [row_id])
    if not rows:
        raise NotFound("Transaction not found")
    if rows[0].status != "booked":
        raise tx.PendingTransaction()
    found = await tx.transfer_candidates(session, household_id, rows[0], days=WINDOW_DAYS)
    if peer_id not in {r.id for r in found}:
        raise Conflict("These two entries are not a transfer between your accounts")
