"""Reading a third party's answer within bounds.

httpx's timeouts are per operation (connect, each read), so a server that trickles its answer a
byte at a time never trips them; and it decompresses gzip, deflate and brotli with no limit, so
1 MB on the wire can become 1 GB in memory. `request` gives one call an overall deadline and
counts the decoded bytes against a cap. Both failures are `httpx.HTTPError`s (a
`TimeoutException` and `ResponseTooLarge`), so an adapter's existing "did not answer" handling
covers them. It knows no URL: each adapter still owns its source's.
"""

from __future__ import annotations

import asyncio
from typing import Any

import httpx

# Headers that described the body as sent, not the decoded body handed back.
_WIRE_HEADERS = {b"content-encoding", b"content-length", b"transfer-encoding"}


class ResponseTooLarge(httpx.HTTPError):
    """The answer was larger than the caller accepts. Carries no body or URL."""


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
    try:
        async with asyncio.timeout(deadline):
            async with client.stream(method, url, **kwargs) as response:
                declared = response.headers.get("Content-Length", "")
                if declared.isascii() and declared.isdigit() and int(declared) > max_bytes:
                    raise ResponseTooLarge("The answer is too large")
                chunks: list[bytes] = []
                size = 0
                async for chunk in response.aiter_bytes():
                    size += len(chunk)
                    if size > max_bytes:
                        raise ResponseTooLarge("The answer is too large")
                    chunks.append(chunk)
    except TimeoutError:
        raise httpx.TimeoutException("The answer took too long") from None
    headers = [(k, v) for k, v in response.headers.raw if k.lower() not in _WIRE_HEADERS]
    return httpx.Response(
        response.status_code,
        headers=headers,
        content=b"".join(chunks),
        request=response.request,
    )
