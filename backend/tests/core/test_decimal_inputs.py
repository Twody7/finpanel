"""Every Decimal a request carries is one the database can store (I-5).

pydantic 2.13's `max_digits`/`decimal_places` let an exponent past about -10^8 through
(`1e-99999999`), and a zero keeps whatever exponent it was written with (`0E-99999999`):
asyncpg can't send either, so the request ended in a 500. This walks every route's body and
sends each Decimal field such values."""

from __future__ import annotations

import decimal
import inspect
import typing
from collections.abc import Iterator
from decimal import Decimal
from typing import Any

import pytest
from fastapi import FastAPI
from fastapi.routing import APIRoute
from pydantic import BaseModel, TypeAdapter, ValidationError

from finpanel.core.decimals import exact

BAD = ["1e-99999999", "-1e-99999999", "0E-99999999", "0E+99999999", "NaN", "Infinity"]


def test_exact_keeps_what_fits_and_refuses_the_rest() -> None:
    four = TypeAdapter(typing.Annotated[Decimal, exact(4)])
    assert four.validate_python(Decimal("12.5")) == Decimal("12.5")
    assert four.validate_python(Decimal("1.2300000")) == Decimal("1.23")
    zero = four.validate_python(Decimal("0E-99999999"))
    assert zero == 0 and zero.as_tuple().exponent == 0
    for bad in ["1e-99999999", "0.00001", "NaN", "-Infinity", "1E+99999999"]:
        with pytest.raises(ValidationError):
            four.validate_python(Decimal(bad))


def _routes(routes: list[Any], depth: int = 0) -> Iterator[APIRoute]:
    for route in routes:
        if isinstance(route, APIRoute):
            yield route
        for attr in ("routes", "original_router", "router"):
            inner = getattr(route, attr, None)
            inner = inner if isinstance(inner, list) else getattr(inner, "routes", None)
            if inner and inner is not routes and depth < 6:
                yield from _routes(inner, depth + 1)


def _decimal_fields(app: FastAPI) -> list[tuple[type[BaseModel], str]]:
    seen: set[type[BaseModel]] = set()
    found: set[tuple[type[BaseModel], str]] = set()

    def visit(kind: Any, owner: type[BaseModel] | None = None, name: str = "") -> None:
        if kind is decimal.Decimal and owner is not None:
            found.add((owner, name))
        elif inspect.isclass(kind) and issubclass(kind, BaseModel):
            if kind not in seen:
                seen.add(kind)
                for field, info in kind.model_fields.items():
                    visit(info.annotation, kind, field)
        else:
            for arg in typing.get_args(kind):
                visit(arg, owner, name)

    for route in _routes(app.router.routes):
        for param in route.dependant.body_params:
            visit(param.field_info.annotation)
    return sorted(found, key=lambda f: (f[0].__name__, f[1]))


def _unstorable(value: Any) -> bool:
    if isinstance(value, dict):
        return any(_unstorable(v) for v in value.values())
    if not isinstance(value, Decimal):
        return False
    if not value.is_finite():
        return True
    exponent = int(value.as_tuple().exponent)
    return not -28 <= exponent <= 28


def test_no_request_decimal_takes_a_value_the_database_cannot(app: FastAPI) -> None:
    fields = _decimal_fields(app)
    assert len(fields) > 20, "the walk found too few fields to mean anything"
    leaks: list[str] = []
    for model, name in fields:
        info = model.model_fields[name]
        kind = (
            typing.Annotated[(info.annotation, *info.metadata)]
            if info.metadata
            else info.annotation
        )
        adapter = TypeAdapter(kind)
        for bad in BAD:
            value: Any = Decimal(bad)
            if "dict" in str(info.annotation):
                value = {1: value}
            try:
                out = adapter.validate_python(value)
            except ValidationError:
                continue
            if _unstorable(out):
                leaks.append(f"{model.__name__}.{name} takes {bad}")
    assert leaks == []
