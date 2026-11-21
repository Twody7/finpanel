from __future__ import annotations

import json
import uuid
from datetime import UTC, date, datetime
from typing import Literal

from fastapi import APIRouter, Body, Depends, File, Form, Path, Query, Response, UploadFile, status
from fastapi.responses import JSONResponse
from sqlalchemy.ext.asyncio import AsyncSession

from finpanel.core.db import get_session
from finpanel.core.deps import current_user, require_csrf
from finpanel.modules.auth.models import User
from finpanel.modules.expenses import importer
from finpanel.modules.expenses.schemas import MONTH_PATTERN
from finpanel.modules.utilities import importing, service
from finpanel.modules.utilities.errors import Unprocessable
from finpanel.modules.utilities.schemas import (
    ReadingIn,
    UtilitiesOut,
    UtilityImportIn,
    UtilityImportOut,
    UtilityImportPreviewOut,
)

router = APIRouter(prefix="/utilities", tags=["utilities"])


def today() -> date:
    """Days are UTC days. Tests patch this."""
    return datetime.now(UTC).date()


@router.get("", response_model=UtilitiesOut)
async def utilities_year(
    year: int | None = Query(default=None, ge=2000),
    user: User = Depends(current_user),
    db: AsyncSession = Depends(get_session),
) -> UtilitiesOut:
    now = today()
    chosen = now.year if year is None else year
    if chosen > now.year:
        raise Unprocessable(f"year must be from 2000 to {now.year}")
    return await service.year(db, user.household_id, chosen, today=now)


@router.put(
    "/{category_id}/months/{month}",
    status_code=status.HTTP_204_NO_CONTENT,
    dependencies=[Depends(require_csrf)],
)
async def set_reading(
    category_id: uuid.UUID,
    month: str = Path(pattern=MONTH_PATTERN),
    body: ReadingIn = Body(),
    user: User = Depends(current_user),
    db: AsyncSession = Depends(get_session),
) -> Response:
    first = date(int(month[:4]), int(month[5:]), 1)
    await service.set_reading(
        db, user.household_id, category_id, first, body.consumption, today=today()
    )
    await db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.post(
    "/import/preview",
    response_model=UtilityImportPreviewOut,
    dependencies=[Depends(require_csrf)],
)
async def import_preview(
    file: UploadFile = File(...),
    decimal_separator: Literal[",", "."] | None = Form(None),
    orientations: str | None = Form(None, max_length=4000),
    user: User = Depends(current_user),
    db: AsyncSession = Depends(get_session),
) -> UtilityImportPreviewOut:
    # nginx takes up to 6m on this route only (deploy/nginx/default.conf.template), a little
    # above MAX_FILE_BYTES, so a file over the limit still gets the parser's message.
    data = await file.read(importer.MAX_FILE_BYTES + 1)
    overrides: dict[str, str] | None = None
    if orientations:
        try:
            raw = json.loads(orientations)
        except json.JSONDecodeError as exc:
            raise Unprocessable("Invalid orientation choices") from exc
        if not isinstance(raw, dict) or not all(
            isinstance(k, str) and v in ("columns", "rows") for k, v in raw.items()
        ):
            raise Unprocessable("Invalid orientation choices")
        overrides = raw
    return await importing.preview(
        db,
        file.filename or "upload",
        data,
        decimal_separator=decimal_separator,
        orientations=overrides,
    )


@router.post(
    "/import/commit",
    response_model=UtilityImportOut,
    status_code=status.HTTP_201_CREATED,
    dependencies=[Depends(require_csrf)],
)
async def import_commit(
    body: UtilityImportIn,
    user: User = Depends(current_user),
    db: AsyncSession = Depends(get_session),
) -> UtilityImportOut | JSONResponse:
    out = await importing.commit(db, user.household_id, user.id, body, today=today())
    if body.dry_run:
        # Nothing was written: answer 200, not 201.
        return JSONResponse(out.model_dump(mode="json"), status_code=status.HTTP_200_OK)
    await db.commit()
    return out
