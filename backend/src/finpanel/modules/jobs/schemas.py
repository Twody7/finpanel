from __future__ import annotations

import uuid
from datetime import datetime
from typing import Any

from pydantic import BaseModel


class JobRunOut(BaseModel):
    id: uuid.UUID
    job_name: str
    status: str
    created_at: datetime
    started_at: datetime | None
    finished_at: datetime | None
    error: str | None
    metadata: dict[str, Any]
    payload: dict[str, Any]


class JobOut(BaseModel):
    name: str
    description: str
    trigger: dict[str, Any]
    last_run: JobRunOut | None
    active_run: JobRunOut | None = None
