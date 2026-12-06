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


def _zeros_gzipped(megabytes: int) -> bytes:
    """`megabytes` MB of zeros, gzipped a block at a time (never held whole)."""
    import zlib

    packer = zlib.compressobj(9, zlib.DEFLATED, 31)
    block = b"\0" * (1 << 20)
    out = bytearray()
    for _ in range(megabytes):
        out += packer.compress(block)
    out += packer.flush()
    return bytes(out)


def _streamed(body: bytes, encoding: str) -> object:
    async def chunks() -> AsyncIterator[bytes]:
        for i in range(0, len(body), 65536):
            yield body[i : i + 65536]

    def handler(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, headers={"Content-Encoding": encoding}, content=chunks())

    return handler


async def test_a_gzip_bomb_never_inflates_past_the_cap() -> None:
    """httpx inflates each wire chunk whole, with no output limit: 64 KB of gzipped zeros is
    64 MB. The answer is inflated a bounded step at a time instead."""
    import tracemalloc

    bomb = _zeros_gzipped(200)
    tracemalloc.start()
    try:
        async with _client(_streamed(bomb, "gzip")) as client:
            with pytest.raises(ResponseTooLarge):
                await request(client, "GET", "https://x.example/", max_bytes=1_000_000, deadline=5)
        _, peak = tracemalloc.get_traced_memory()
    finally:
        tracemalloc.stop()
    assert peak < 20_000_000, peak


@pytest.mark.parametrize("encoding", ["gzip, gzip", "br", "zstd", "gzip, deflate", "compress"])
async def test_any_coding_but_one_gzip_or_deflate_is_refused_before_reading(
    encoding: str,
) -> None:
    """Stacked codings multiply the inflation (658 bytes became 630 MB): refused unread."""
    seen: list[bytes] = []

    async def chunks() -> AsyncIterator[bytes]:
        seen.append(b"read")
        yield gzip.compress(gzip.compress(b"0" * 1000))

    def handler(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, headers={"Content-Encoding": encoding}, content=chunks())

    async with _client(handler) as client:
        with pytest.raises(ResponseTooLarge):
            await request(client, "GET", "https://x.example/", max_bytes=1_000_000, deadline=5)
    assert seen == []


async def test_it_asks_for_gzip_or_nothing_and_reads_deflate_and_plain() -> None:
    import zlib

    asked: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        asked.append(request.headers["Accept-Encoding"])
        if request.url.path == "/deflate":
            return httpx.Response(
                200, content=zlib.compress(b'{"a": 2}'), headers={"Content-Encoding": "deflate"}
            )
        return httpx.Response(200, content=b'{"a": 3}', headers={"Content-Encoding": "identity"})

    async with _client(handler) as client:
        deflated = await request(
            client, "GET", "https://x.example/deflate", max_bytes=100, deadline=5
        )
        plain = await request(client, "GET", "https://x.example/plain", max_bytes=100, deadline=5)
    assert deflated.json() == {"a": 2} and plain.json() == {"a": 3}
    assert asked == ["gzip, deflate", "gzip, deflate"]
