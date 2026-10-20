"""Backups on Google Drive: each new backup sent to the folder finpanel made, the newest
`backup.drive_keep` kept there, and up to three retries after an upload that couldn't reach
Google.

The names are the backup job's own (`writer.AUTOMATIC`, `writer.SIDECAR`): retention in the
Drive folder touches exactly those and nothing else. Nothing on Drive fails a backup run: the
local file is written and pruned first, and a Drive problem is reported in the run's result
(`drive`), which GET /backup/status and the bell read.
"""

from __future__ import annotations

import logging
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import TYPE_CHECKING, Any, Final, Literal, get_args

from sqlalchemy.ext.asyncio import AsyncSession

from finpanel.modules.backup import writer
from finpanel.modules.backup.schemas import BackupDriveOut, DriveProblem
from finpanel.modules.gdrive import errors as gdrive_errors
from finpanel.modules.gdrive import service as gdrive_service
from finpanel.modules.gdrive.provider import DriveError, DriveFile
from finpanel.modules.gdrive.service import DriveSession
from finpanel.modules.jobs import service as jobs_service
from finpanel.modules.settings.service import SettingsService

if TYPE_CHECKING:
    from finpanel.worker.runner import JobContext

log = logging.getLogger("finpanel.backup")

DRIVE_KEEP_KEY: Final = "backup.drive_keep"
DEFAULT_DRIVE_KEEP = 2
PENDING_KEY: Final = "backup.drive_pending"
RETRY_JOB = "backup.drive_retry"
_BACKUP_JOB = "backup.run"
RETRY_AFTER = (timedelta(minutes=10), timedelta(minutes=25), timedelta(minutes=45))
_EARLIEST = datetime.min.replace(tzinfo=UTC)
_PROBLEMS = frozenset(get_args(DriveProblem))

Report = dict[str, Any]


def validate_drive_keep(value: Any) -> None:
    if isinstance(value, bool) or not isinstance(value, int) or not 1 <= value <= 30:
        raise ValueError("must be a whole number between 1 and 30")


async def drive_keep(svc: SettingsService) -> int | None:
    """`backup.drive_keep`, or None while what is stored is out of range: then nothing is
    deleted from Drive."""
    value = await svc.get(DRIVE_KEEP_KEY)
    try:
        validate_drive_keep(value)
    except ValueError:
        return None
    return int(value)


def _base(name: str) -> str | None:
    """The backup a name belongs to: itself for a .sql.enc, the .sql.enc for its .hmac. None for
    a name the backup job never writes."""
    if writer.AUTOMATIC.fullmatch(name):
        return name
    if writer.SIDECAR.fullmatch(name):
        return name.removesuffix(".hmac")
    return None


def complete_backups(files: Sequence[DriveFile]) -> list[str]:
    """The backups present with their .hmac, oldest first."""
    names = {f.name for f in files}
    return sorted(
        (n for n in names if writer.AUTOMATIC.fullmatch(n) and f"{n}.hmac" in names),
        key=writer.age,
    )


def plan_retention(files: Sequence[DriveFile], keep: int) -> list[DriveFile]:
    """What to delete so Drive keeps the newest `keep` complete backups.

    - A name the backup job never writes is never touched.
    - A .hmac whose backup isn't there goes.
    - A backup without its .hmac goes once it is older than every kept one. A newer one stays,
      because its .hmac may be on its way or waiting for a retry.
    - A name present twice keeps its newest copy.

    Call it only after a new backup and its .hmac have both uploaded.
    """
    if keep < 1:
        raise ValueError("keep at least one backup")
    ours = [(f, base) for f in files if (base := _base(f.name)) is not None]
    complete = complete_backups([f for f, _ in ours])
    kept_list = complete[-keep:]
    kept = set(kept_list)
    oldest_kept = writer.age(kept_list[0]) if kept_list else None
    newest: dict[str, DriveFile] = {}
    for f, _ in ours:
        seen = newest.get(f.name)
        if seen is None or (f.created or _EARLIEST) > (seen.created or _EARLIEST):
            newest[f.name] = f
    doomed: list[DriveFile] = []
    for f, base in ours:
        if newest[f.name] is not f:
            doomed.append(f)
        elif base in kept:
            continue
        elif base in complete or f.name != base:
            doomed.append(f)
        elif oldest_kept is not None and writer.age(base) < oldest_kept:
            doomed.append(f)
    return doomed


async def upload_backup(drive: DriveSession, folder: Path, name: str) -> None:
    """Sends the backup, then its .hmac. A file already in the folder under the same name and
    size (an earlier try whose answer was lost) isn't sent again, so a retry sends only what
    is missing."""
    present = {f.name: f for f in await drive.files()}
    for path in (folder / name, folder / f"{name}.hmac"):
        there = present.get(path.name)
        if there is not None and there.size == path.stat().st_size:
            continue
        await drive.upload(path)


async def apply_retention(drive: DriveSession, keep: int) -> tuple[list[str], int]:
    """Deletes what `plan_retention` picks, one by one. It stops at the first error (the
    caller reports it). Returns the names deleted and how many complete backups are left."""
    files = await drive.files()
    doomed = plan_retention(files, keep)
    deleted: list[str] = []
    for f in doomed:
        await drive.delete(f.id)
        deleted.append(f.name)
    gone = {f.id for f in doomed}
    return deleted, len(complete_backups([f for f in files if f.id not in gone]))


async def _send(svc: SettingsService, folder: Path, name: str, keep: int | None) -> Report:
    try:
        async with gdrive_service.open_session(svc) as drive:
            if drive is None:
                return {"status": "skipped"}
            await upload_backup(drive, folder, name)
            report: Report = {
                "status": "uploaded",
                "file": name,
                "count": None,
                "deleted": [],
                "reason": None,
            }
            if keep is None:
                return report
            try:
                report["deleted"], report["count"] = await apply_retention(drive, keep)
            except DriveError as exc:
                report["reason"] = gdrive_errors.reason_of(exc)
                log.warning(
                    "old backups on Google Drive were not removed",
                    extra={"reason": report["reason"]},
                )
            return report
    except DriveError as exc:
        reason = gdrive_errors.reason_of(exc)
        # The adapter's messages hold a status and Google's reason codes, never a body.
        log.warning(
            "backup upload to Google Drive failed", extra={"reason": reason, "detail": str(exc)}
        )
        return {"status": "failed", "file": name, "reason": reason}
    except Exception:  # noqa: BLE001 - the local backup stands whatever happens on Drive
        log.exception("backup upload to Google Drive failed unexpectedly")
        return {"status": "failed", "file": name, "reason": "error"}


@dataclass(frozen=True)
class Pending:
    """A backup whose upload couldn't reach Google, and how many retries have run."""

    file: str
    failed_at: datetime
    attempts: int

    @property
    def next_at(self) -> datetime:
        return self.failed_at + RETRY_AFTER[self.attempts]


async def pending(svc: SettingsService) -> Pending | None:
    raw = await svc.get(PENDING_KEY)
    try:
        p = Pending(
            str(raw["file"]), datetime.fromisoformat(str(raw["failed_at"])), int(raw["attempts"])
        )
    except (TypeError, KeyError, ValueError):
        return None
    if (
        not writer.AUTOMATIC.fullmatch(p.file)
        or p.failed_at.tzinfo is None
        or not 0 <= p.attempts < len(RETRY_AFTER)
    ):
        return None
    return p


async def _store(svc: SettingsService, p: Pending) -> None:
    await svc.set(
        PENDING_KEY,
        {"file": p.file, "failed_at": p.failed_at.isoformat(), "attempts": p.attempts},
        None,
    )


async def send(ctx: JobContext, folder: Path, name: str, now: datetime) -> Report:
    """After `backup.run` wrote `name`: upload it, then apply retention. An upload that
    couldn't reach Google is tried again at +10, +25 and +45 minutes (`backup.drive_retry`)."""
    async with ctx.session_factory() as s:
        svc = SettingsService(s, ctx.data_keys)
        report = await _send(svc, folder, name, await drive_keep(svc))
        if report["status"] == "failed" and report["reason"] == "unreachable":
            retry = Pending(name, now, 0)
            await _store(svc, retry)
            report["retry_at"] = retry.next_at.isoformat()
        elif report["status"] == "uploaded":
            # This backup is newer than any whose upload failed: nothing older to retry.
            await svc.unset(PENDING_KEY, None)
        await s.commit()
    return report


async def retry_trigger(svc: SettingsService) -> dict[str, Any] | None:
    """`backup.drive_retry`'s schedule: the next try's date while an upload waits, else off."""
    p = await pending(svc)
    return None if p is None else {"trigger": "date", "run_date": p.next_at.isoformat()}


async def run_drive_retry(ctx: JobContext, _payload: dict[str, Any]) -> dict[str, Any]:
    async with ctx.session_factory() as s:
        svc = SettingsService(s, ctx.data_keys)
        p = await pending(svc)
        if p is None:
            return {"drive": {"status": "skipped"}}
        folder = ctx.settings.backups_path
        if not (folder / p.file).is_file() or not (folder / f"{p.file}.hmac").is_file():
            # Pruned locally since: there is nothing left to send, and the upload never will
            # reach Drive. Saying so replaces the earlier "unreachable" in the status.
            await svc.unset(PENDING_KEY, None)
            await s.commit()
            return {"drive": {"status": "failed", "file": p.file, "reason": "gave_up"}}
        report = await _send(svc, folder, p.file, await drive_keep(svc))
        attempts = p.attempts + 1
        unreachable = report["status"] == "failed" and report["reason"] == "unreachable"
        if unreachable and attempts < len(RETRY_AFTER):
            following = Pending(p.file, p.failed_at, attempts)
            await _store(svc, following)
            report["retry_at"] = following.next_at.isoformat()
        else:
            await svc.unset(PENDING_KEY, None)
            if unreachable:
                report["reason"] = "gave_up"
        await s.commit()
    return {"drive": report}


async def drive_status(session: AsyncSession, svc: SettingsService) -> BackupDriveOut:
    """The Backups tab's Google Drive line, derived from the connection and the runs' results
    (the api never sees the backups folder, nor asks Google on a status read)."""
    g = await gdrive_service.status(svc)
    keep = await drive_keep(svc)
    if not g.connected:
        return BackupDriveOut(
            connected=False,
            folder_name=None,
            folder_url=None,
            keep=keep,
            last_file=None,
            last_uploaded_at=None,
            count=None,
            error=None,
            error_at=None,
            error_during=None,
            retry_at=None,
        )
    # A run that finished before the current connection describes a grant or folder that has
    # since been replaced (a Reconnect): its error is fixed and its figures are another folder's.
    since = await gdrive_service.connected_at(svc)
    reports: list[tuple[datetime | None, dict[str, Any]]] = []
    for run in await jobs_service.finished_runs(session, (_BACKUP_JOB, RETRY_JOB)):
        if since is not None and (run.finished_at is None or run.finished_at < since):
            continue
        d = run.metadata_.get("drive")
        if isinstance(d, dict) and d.get("status") in ("uploaded", "failed"):
            reports.append((run.finished_at, d))
    latest = reports[0][1] if reports else None
    uploaded = next(((at, d) for at, d in reports if d.get("status") == "uploaded"), None)
    count = uploaded[1].get("count") if uploaded else None
    reason = latest.get("reason") if latest else None
    error: DriveProblem | None = reason if reason in _PROBLEMS else None
    error_at: datetime | None = None
    error_during: Literal["upload", "cleanup"] | None = None
    if error is not None and reports:
        error_at = reports[0][0]
        # An uploaded report with a reason: the backup arrived, deleting old ones failed.
        error_during = "cleanup" if reports[0][1].get("status") == "uploaded" else "upload"
    p = await pending(svc)
    return BackupDriveOut(
        connected=True,
        folder_name=g.folder_name,
        folder_url=g.folder_url,
        keep=keep,
        last_file=str(uploaded[1].get("file")) if uploaded else None,
        last_uploaded_at=uploaded[0] if uploaded else None,
        count=count if isinstance(count, int) and not isinstance(count, bool) else None,
        error=error,
        error_at=error_at,
        error_during=error_during,
        retry_at=p.next_at if p else None,
    )
