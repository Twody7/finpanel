"""The import previews (and the broker import's commit) take a body of several MB. FastAPI
reads and spools it before a route's dependencies run, so the session and CSRF token are
checked from the headers first: a stranger's upload is refused without a byte of it read."""

from __future__ import annotations

import re
from pathlib import Path
from typing import Any

import httpx
import pytest
from fastapi import FastAPI

from finpanel.core.deps import SESSION_COOKIE
from finpanel.main import UPLOAD_PATHS
from finpanel.modules.auth.models import User
from finpanel.modules.backup.restore import RESTORE_PATHS
from tests.conftest import sign_in

PATHS = sorted(UPLOAD_PATHS)
TEMPLATE = Path(__file__).resolve().parents[4] / "deploy/nginx/default.conf.template"


def _large_upload_locations() -> set[str]:
    """Every nginx location that admits a body above the server's 1m: each is an upload a
    stranger could otherwise make the api read before the 401."""
    conf = TEMPLATE.read_text()
    sizes = {"k": 1024, "m": 1024**2, "g": 1024**3}
    found = set()
    for path, number, unit in re.findall(
        r"location = (\S+) \{[^}]*client_max_body_size (\d+)([kmg]);", conf
    ):
        if int(number) * sizes[unit] > 1024**2:
            found.add(path)
    return found


def test_every_large_upload_is_guarded() -> None:
    """The restore routes have their own guard (`backup/guard.py`); every other location
    nginx lets more than 1m through is in UPLOAD_PATHS, and nothing else is."""
    large = _large_upload_locations()
    assert set(RESTORE_PATHS) <= large  # the parse found them: it reads the real limits
    assert large - set(RESTORE_PATHS) == set(UPLOAD_PATHS)


async def _call(app: FastAPI, path: str, headers: dict[str, str]) -> tuple[int, bool]:
    """POSTs straight through ASGI; returns the status and whether the body was read."""
    read = False
    body = (
        b"--x\r\n"
        b'Content-Disposition: form-data; name="file"; filename="a.csv"\r\n\r\n'
        b"a\r\n--x--\r\n"
    )

    async def receive() -> dict[str, Any]:
        nonlocal read
        read = True
        return {"type": "http.request", "body": body, "more_body": False}

    status = 0

    async def send(message: dict[str, Any]) -> None:
        nonlocal status
        if message["type"] == "http.response.start":
            status = message["status"]

    raw = {"host": "localhost", "content-type": "multipart/form-data; boundary=x", **headers}
    scope = {
        "type": "http",
        "asgi": {"version": "3.0"},
        "http_version": "1.1",
        "method": "POST",
        "scheme": "https",
        "path": path,
        "raw_path": path.encode(),
        "query_string": b"",
        "root_path": "",
        "headers": [(k.lower().encode(), v.encode()) for k, v in raw.items()],
        "client": ("127.0.0.1", 1234),
        "server": ("testserver", 443),
        "state": {},
    }
    await app(scope, receive, send)
    return status, read


@pytest.mark.parametrize("path", PATHS)
async def test_no_session_is_refused_before_the_body(app: FastAPI, path: str) -> None:
    assert await _call(app, path, {}) == (401, False)


@pytest.mark.parametrize("path", PATHS)
async def test_a_bad_csrf_token_is_refused_before_the_body(
    app: FastAPI, client: httpx.AsyncClient, user: User, path: str
) -> None:
    await sign_in(app, client, user.id)
    cookie = f"{SESSION_COOKIE}={client.cookies[SESSION_COOKIE]}"
    assert await _call(app, path, {"cookie": cookie}) == (403, False)
    assert await _call(app, path, {"cookie": cookie, "x-csrf-token": "nope"}) == (403, False)


async def test_an_unfinished_sign_in_is_refused_before_the_body(
    app: FastAPI, client: httpx.AsyncClient, user_without_2fa: User
) -> None:
    csrf = await sign_in(app, client, user_without_2fa.id)
    cookie = f"{SESSION_COOKIE}={client.cookies[SESSION_COOKIE]}"
    status, read = await _call(app, PATHS[0], {"cookie": cookie, "x-csrf-token": csrf})
    assert (status, read) == (403, False)


async def test_a_signed_in_upload_reaches_the_route(
    app: FastAPI, client: httpx.AsyncClient, user: User
) -> None:
    csrf = await sign_in(app, client, user.id)
    r = await client.post(
        "/api/v1/expenses/import/preview",
        files={"file": ("a.csv", b"date,amount\n")},
        headers={"X-CSRF-Token": csrf},
    )
    assert r.status_code not in (401, 403), r.text
