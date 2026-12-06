"""core.http.request: one call's overall deadline and a cap on its decoded body (O-3)."""

from __future__ import annotations

import asyncio
import gzip
from collections.abc import AsyncIterator

import httpx
import pytest

from finpanel.core.http import ResponseTooLarge, request

BOMB = gzip.compress(b"0" * 6_000_000)  # about 6 KB on the wire


def _client(handler: object) -> httpx.AsyncClient:
    return httpx.AsyncClient(transport=httpx.MockTransport(handler))  # type: ignore[arg-type]


async def test_a_small_answer_comes_back_read_and_decoded() -> None:
    def handler(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            200, content=gzip.compress(b'{"a": 1}'), headers={"Content-Encoding": "gzip"}
        )

    async with _client(handler) as client:
        response = await request(client, "GET", "https://x.example/", max_bytes=100, deadline=5)
    assert response.status_code == 200
    assert response.json() == {"a": 1}


async def test_a_gzip_bomb_is_refused_by_its_decoded_size() -> None:
    assert len(BOMB) < 10_000

    def handler(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, content=BOMB, headers={"Content-Encoding": "gzip"})

    async with _client(handler) as client:
        with pytest.raises(ResponseTooLarge):
            await request(client, "GET", "https://x.example/", max_bytes=1_000_000, deadline=5)
    assert issubclass(ResponseTooLarge, httpx.HTTPError)


async def test_a_declared_length_over_the_cap_is_refused_before_reading() -> None:
    def handler(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, content=b"x" * 2000)

    async with _client(handler) as client:
        with pytest.raises(ResponseTooLarge):
            await request(client, "GET", "https://x.example/", max_bytes=1000, deadline=5)


async def test_a_trickling_answer_stops_at_the_deadline() -> None:
    class Trickle(httpx.AsyncByteStream):
        async def __aiter__(self) -> AsyncIterator[bytes]:
            for _ in range(1000):
                await asyncio.sleep(0.05)
                yield b"x"

    def handler(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, stream=Trickle())

    async with _client(handler) as client:
        with pytest.raises(httpx.TimeoutException):
            await request(client, "GET", "https://x.example/", max_bytes=10_000, deadline=0.3)
