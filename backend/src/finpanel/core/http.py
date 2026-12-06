"""Reading a third party's answer within bounds.

httpx's timeouts are per operation (connect, each read), so a server that trickles its answer a
byte at a time never trips them. And httpx inflates every wire chunk whole, with no output limit,
through as many codings as the answer stacks (`gzip, gzip`): 658 bytes on the wire can become
gigabytes in memory. `request` gives one call an overall deadline, asks for gzip or deflate
only, refuses any other coding (or more than one) before reading a byte, and inflates the raw
bytes itself a bounded step at a time, counting the output against a cap. Its failures are
`httpx.HTTPError`s (a `TimeoutException`, `ResponseTooLarge`), so an adapter's existing "did not
answer" handling covers them. It knows no URL: each adapter still owns its source's.
"""

from __future__ import annotations

import asyncio
import zlib
from typing import Any

import httpx

# Headers that described the body as sent, not the decoded body handed back.
_WIRE_HEADERS = {b"content-encoding", b"content-length", b"transfer-encoding"}
_INFLATED = {"gzip", "x-gzip", "deflate"}
# zlib's window bits for "a gzip or a zlib header, whichever it is" (32 + 15).
_AUTO_HEADER = 47


class ResponseTooLarge(httpx.HTTPError):
    """The answer was larger than the caller accepts, or packed in a way it doesn't read.
    Carries no body or URL."""


def _coding(response: httpx.Response) -> str:
    """The answer's one content coding ("" for none); refused when it is any other or more."""
    coding = response.headers.get("Content-Encoding", "").strip().lower()
    if coding in ("", "identity") or coding in _INFLATED:
        return "" if coding == "identity" else coding
    raise ResponseTooLarge("The answer is packed in a way finpanel doesn't read")


async def _read(response: httpx.Response, max_bytes: int) -> bytes:
    coding = _coding(response)
    if response.is_stream_consumed:
        # Built in memory (a test's `httpx.Response(content=...)`), already read and decoded:
        # nothing is left to inflate, only to measure. An answer off the network is a stream.
        if len(response.content) > max_bytes:
            raise ResponseTooLarge("The answer is too large")
        return response.content
    inflater = zlib.decompressobj(_AUTO_HEADER) if coding else None
    chunks: list[bytes] = []
    size = 0

    def keep(piece: bytes) -> None:
        nonlocal size
        size += len(piece)
        if size > max_bytes:
            raise ResponseTooLarge("The answer is too large")
        chunks.append(piece)

    try:
        async for raw in response.aiter_raw():
            if inflater is None:
                keep(raw)
                continue
            data = raw
            while data:
                # At most what may still be kept, plus one byte to tell "over": never more.
                keep(inflater.decompress(data, max_bytes - size + 1))
                data = inflater.unconsumed_tail
        if inflater is not None:
            keep(inflater.flush())
    except zlib.error:
        raise httpx.DecodingError("The answer couldn't be unpacked") from None
    return b"".join(chunks)


async def request(
    client: httpx.AsyncClient,
    method: str,
    url: str,
    *,
    max_bytes: int,
    deadline: float,
    **kwargs: Any,
) -> httpx.Response:
    """`client.request(method, url, **kwargs)`, finished within `deadline` seconds and with
    at most `max_bytes` of decoded body, else an `httpx.HTTPError`. The response it returns
    is fully read."""
    headers = httpx.Headers(kwargs.pop("headers", None))
    headers["Accept-Encoding"] = "gzip, deflate"
    try:
        async with asyncio.timeout(deadline):
            async with client.stream(method, url, headers=headers, **kwargs) as response:
                declared = response.headers.get("Content-Length", "")
                if declared.isascii() and declared.isdigit() and int(declared) > max_bytes:
                    raise ResponseTooLarge("The answer is too large")
                content = await _read(response, max_bytes)
    except TimeoutError:
        raise httpx.TimeoutException("The answer took too long") from None
    kept = [(k, v) for k, v in response.headers.raw if k.lower() not in _WIRE_HEADERS]
    return httpx.Response(
        response.status_code, headers=kept, content=content, request=response.request
    )
