from __future__ import annotations

import uuid
from dataclasses import dataclass
from datetime import date
from typing import Any

from fastapi import FastAPI

from finpanel.modules.banking.models import Account
from finpanel.modules.categories.models import Category
from finpanel.modules.household.models import Household
from finpanel.modules.trackers.models import Tracker
from tests.modules.expenses.conftest import add_tx, bank_account, committed


@dataclass
class Page:
    tracker: uuid.UUID
    own: uuid.UUID
    everyday: uuid.UUID
    sales: uuid.UUID
    supplies: uuid.UUID


async def make_page(app: FastAPI, household: Household, kind: str = "both") -> Page:
    """A tracker "Pottery stall" with an income and an expense category and its own account
    "Pottery account", hidden from Expenses, beside an everyday account."""
    async with committed(app) as s:
        everyday = await bank_account(household, s, name="Everyday", uid="u-everyday")
        own: Account = await bank_account(household, s, name="Pottery account", uid="u-pottery")
        t = Tracker(household_id=household.id, name="Pottery stall", kind=kind)
        s.add(t)
        await s.flush()
        own.tracker_id = t.id
        own.in_expenses = False
        cats = {}
        for name, ckind in (("Sales", "income"), ("Supplies", "expense")):
            if (kind, ckind) in (("in", "expense"), ("out", "income")):
                continue
            c = Category(
                household_id=household.id, name=name, emoji="x", kind=ckind, tracker_id=t.id
            )
            s.add(c)
            await s.flush()
            cats[name] = c.id
        return Page(
            t.id,
            own.id,
            everyday.id,
            cats.get("Sales", uuid.uuid4()),
            cats.get("Supplies", uuid.uuid4()),
        )


def cat(c: uuid.UUID) -> dict[str, Any]:
    return dict(classification="categorised", category_id=c, triage_source="manual")


__all__ = ["Page", "add_tx", "cat", "committed", "date", "make_page"]
