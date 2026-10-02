from __future__ import annotations

import json
import uuid
from datetime import date
from typing import Literal

from fastapi import APIRouter, Depends, File, Form, Query, Response, UploadFile, status
from sqlalchemy.ext.asyncio import AsyncSession

from finpanel.core.db import get_session
from finpanel.core.deps import current_user, require_csrf
from finpanel.modules.auth.models import User
from finpanel.modules.expenses import importer, imports, summary
from finpanel.modules.expenses.errors import Unprocessable
from finpanel.modules.expenses.schemas import (
    MONTH_PATTERN,
    ImportIn,
    ImportOut,
    ImportPreviewOut,
    MonthSummaryOut,
    YearOut,
)

router = APIRouter(prefix="/expenses", tags=["expenses"])


@router.get("/summary", response_model=MonthSummaryOut)
async def month_summary(
    month: str = Query(pattern=MONTH_PATTERN),
    user: User = Depends(current_user),
    db: AsyncSession = Depends(get_session),
) -> MonthSummaryOut:
    return await summary.month_summary(db, user.household_id, month)


@router.get("/year", response_model=YearOut)
async def year(
    year: int = Query(ge=2000, le=2100),
    user: User = Depends(current_user),
    db: AsyncSession = Depends(get_session),
) -> YearOut:
    return await summary.year_view(db, user.household_id, year)


@router.post(
    "/import/preview", response_model=ImportPreviewOut, dependencies=[Depends(require_csrf)]
)
async def import_preview(
    file: UploadFile = File(...),
    decimal_separator: Literal[",", "."] | None = Form(None),
    orientations: str | None = Form(None, max_length=4000),
    user: User = Depends(current_user),
    db: AsyncSession = Depends(get_session),
) -> ImportPreviewOut:
    # nginx caps request bodies at 1 MB in production. This only bounds what is handed to the
    # parser: it is a length check after the multipart body has already been read.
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
    return await imports.preview(
        db,
        file.filename or "upload",
        data,
        decimal_separator=decimal_separator,
        orientations=overrides,
    )


@router.post(
    "/import",
    response_model=ImportOut,
    status_code=status.HTTP_201_CREATED,
    dependencies=[Depends(require_csrf)],
)
async def import_commit(
    body: ImportIn, user: User = Depends(current_user), db: AsyncSession = Depends(get_session)
) -> ImportOut:
    out = await imports.commit(db, user.household_id, user.id, body, today=date.today())
    await db.commit()
    return out


@router.get("/imports", response_model=list[ImportOut])
async def import_list(
    user: User = Depends(current_user), db: AsyncSession = Depends(get_session)
) -> list[ImportOut]:
    return await imports.list_imports(db, user.household_id)


@router.delete(
    "/imports/{import_id}",
    status_code=status.HTTP_204_NO_CONTENT,
    dependencies=[Depends(require_csrf)],
)
async def import_undo(
    import_id: uuid.UUID,
    user: User = Depends(current_user),
    db: AsyncSession = Depends(get_session),
) -> Response:
    await imports.undo(db, user.household_id, user.id, import_id)
    await db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)
