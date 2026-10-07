from __future__ import annotations

import httpx
from fastapi import FastAPI

from finpanel.core.errors import Conflict, install_error_handlers


async def test_extension_members_never_override_the_standard_ones() -> None:
    app = FastAPI()
    install_error_handlers(app)

    @app.get("/boom")
    async def boom() -> None:
        raise Conflict(
            "the detail",
            extra={
                "status": 200,
                "type": "https://evil.example",
                "title": "x",
                "detail": "y",
                "instance": "/elsewhere",
                "request_id": "z",
                "callback_url": "https://finpanel.example/api/v1/banking/callback",
            },
        )

    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://t"
    ) as client:
        r = await client.get("/boom")
    body = r.json()
    assert r.status_code == 409
    assert body["status"] == 409 and body["type"].endswith("/conflict")
    assert body["title"] == "Conflict" and body["detail"] == "the detail"
    assert body["instance"] == "/boom" and body["request_id"] != "z"
    assert body["callback_url"] == "https://finpanel.example/api/v1/banking/callback"
