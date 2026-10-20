"""What a Google Drive problem tells the person (the spec's copy: problem, then next step),
and the machine-readable reason the page branches on. No message quotes Google."""

from __future__ import annotations

import logging
from typing import Literal

from finpanel.core.errors import AppError, BadGateway, Conflict
from finpanel.core.registry import ProbeReason
from finpanel.modules.gdrive.provider import (
    DriveApiDisabled,
    DriveAuthRevoked,
    DriveClientRejected,
    DriveError,
    DriveFolderMissing,
    DriveNotConfigured,
    DriveQuotaFull,
    DriveRefused,
)

log = logging.getLogger("finpanel.gdrive")

DriveReason = Literal[
    "not_configured",
    "client_rejected",
    "revoked",
    "folder_missing",
    "quota_full",
    "api_disabled",
    "unreachable",
    "error",
]

NOT_CONFIGURED = "Add the client ID and secret you created in Google Cloud first."
NOT_CONNECTED = "Google Drive isn't connected yet. Choose Connect Google Drive."
CLIENT_REJECTED = (
    "Google didn't accept this client ID and secret. Copy both again from Google Cloud (the "
    "client's type must be TVs and Limited Input devices), then save."
)
REVOKED = "Google Drive stopped accepting finpanel. Reconnect in Admin → Integrations."
FOLDER_MISSING = "The backup folder is gone from your Drive. Choose Reconnect to create a new one."
# Backups may run weekly or in the daytime: no "tonight". finpanel may run on a laptop: no
# "server". Its owner needn't know what an OAuth client is: "client ID and secret" only.
QUOTA_FULL = (
    "Your Google Drive is full. Free some space there; finpanel tries again with the next backup."
)
UNREACHABLE = (
    "finpanel couldn't reach Google. Check that the computer finpanel runs on is online, "
    "then try again."
)
# The likeliest setup slip: the device flow works without the API, then every Drive call fails.
API_DISABLED = (
    "The Google Drive API is off in your Google Cloud project. Turn it on (step 2 of the setup "
    "guide, Turn on the Google Drive API), then try again."
)
REFUSED = (
    "Google Drive refused finpanel's request. Try again; if it keeps failing, the api's log "
    "has Google's reason (docker compose logs api)."
)
EXPIRED = "The code expired before it was approved. Start again."
DENIED = "Google access wasn't granted. Start again and choose Allow."
FOLDER_NAME = "Give the folder a name of up to 100 characters."
CLIENT_ID_SHAPE = (
    "must be the client ID Google Cloud shows for the client you created, ending in "
    ".apps.googleusercontent.com"
)


def reason_of(exc: DriveError) -> DriveReason:
    if isinstance(exc, DriveNotConfigured):
        return "not_configured"
    if isinstance(exc, DriveClientRejected):
        return "client_rejected"
    if isinstance(exc, DriveAuthRevoked):
        return "revoked"
    if isinstance(exc, DriveFolderMissing):
        return "folder_missing"
    if isinstance(exc, DriveQuotaFull):
        return "quota_full"
    if isinstance(exc, DriveApiDisabled):
        return "api_disabled"
    if isinstance(exc, DriveRefused):
        return "error"
    return "unreachable"


MESSAGES: dict[DriveReason, str] = {
    "not_configured": NOT_CONFIGURED,
    "client_rejected": CLIENT_REJECTED,
    "revoked": REVOKED,
    "folder_missing": FOLDER_MISSING,
    "quota_full": QUOTA_FULL,
    "api_disabled": API_DISABLED,
    "unreachable": UNREACHABLE,
    "error": REFUSED,
}


def message(exc: DriveError) -> str:
    return MESSAGES[reason_of(exc)]


_PROBE: dict[DriveReason, ProbeReason] = {
    "not_configured": "not_configured",
    "client_rejected": "auth_rejected",
    "revoked": "revoked",
    "folder_missing": "folder_missing",
    "quota_full": "unreachable",
    "api_disabled": "api_disabled",
    "unreachable": "unreachable",
    "error": "refused",
}


def probe_reason(exc: DriveError) -> ProbeReason:
    return _PROBE[reason_of(exc)]


def log_failure(exc: DriveError) -> DriveReason:
    """Writes Google's answer to the api's log, where REFUSED sends the person, and returns the
    reason. The adapter's messages never quote a response body: a status and Google's reason
    codes, never a token, a secret or an address."""
    reason = reason_of(exc)
    log.warning("Google Drive request failed", extra={"reason": reason, "detail": str(exc)})
    return reason


def http_error(exc: DriveError) -> AppError:
    reason = log_failure(exc)
    cls = BadGateway if reason == "unreachable" else Conflict
    return cls(MESSAGES[reason], extra={"reason": reason})
