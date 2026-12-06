"""The port finpanel fetches listings' logos through, and the one safe way an adapter downloads
an image.

Nothing here knows a source exists: each adapter (`coingecko.py`, `fmp.py`) is the only file
that knows its source's URLs and fields. Tests drive fakes, never the network.

What is kept is an image a browser can show from finpanel's own origin, and nothing else:
- PNG, JPEG or WEBP, told by its first bytes and by the answer's Content-Type alike; never
  SVG (a document that can carry script), never anything the bytes don't prove;
- at most `MAX_BYTES`, counted as they arrive, with no compression to unpack;
- from an https host the adapter names (`hosts`), with no redirect followed, within
  `TIMEOUT_S` a read and `DEADLINE_S` in all (a byte sent each few seconds never trips the
  first).
"""

from __future__ import annotations

import asyncio
from dataclasses import dataclass
from typing import Protocol
from urllib.parse import urlsplit

import httpx

TIMEOUT_S = 10.0
DEADLINE_S = 20.0
MAX_BYTES = 200 * 1024
# What a logo is stored as, by its first bytes.
CONTENT_TYPES = ("image/png", "image/jpeg", "image/webp")
_PNG = b"\x89PNG\r\n\x1a\n"
_JPEG = b"\xff\xd8\xff"


class LogoError(Exception):
    """Base for every failure a source reports. Messages carry status codes only: never a URL
    and never a body."""


class LogoUnavailable(LogoError):  # noqa: N818
    """The source didn't answer, or answered that it can't now (a timeout, a 408, a rate limit,
    a 5xx): asked again on the next run. A source that answered with no usable logo is not an
    error: `None`."""


@dataclass(frozen=True)
class Image:
    content: bytes
    # One of `CONTENT_TYPES`, from the bytes.
    content_type: str


@dataclass(frozen=True)
class LogoTarget:
    """What a source needs to find a listing's logo."""

    kind: str
    symbol: str
    yahoo_symbol: str | None = None
    coingecko_id: str | None = None


class LogoSource(Protocol):
    # In logs.
    name: str

    async def logo(self, target: LogoTarget) -> Image | None:
        """The listing's logo; None when the source has none (or none finpanel keeps). Raises
        `LogoUnavailable` when it should be asked again later."""
        ...

    async def aclose(self) -> None: ...


def image_of(content: bytes) -> Image | None:
    """The image these bytes are, by their first bytes; None for anything else (SVG, HTML, a
    GIF, nothing at all)."""
    if content.startswith(_PNG):
        return Image(content, "image/png")
    if content.startswith(_JPEG):
        return Image(content, "image/jpeg")
    if len(content) >= 12 and content[:4] == b"RIFF" and content[8:12] == b"WEBP":
        return Image(content, "image/webp")
    return None


def _allowed(url: str, hosts: frozenset[str]) -> bool:
    try:
        parts = urlsplit(url)
        port = parts.port
    except ValueError:
        return False
    return (
        parts.scheme == "https"
        and parts.hostname in hosts
        and port in (None, 443)
        and not parts.username
        and not parts.password
    )


def transient(status: int) -> bool:
    """An answer that says "later": asked again on the next run rather than marked none."""
    return status in (408, 425, 429) or status >= 500


async def download(
    client: httpx.AsyncClient, url: str, *, hosts: frozenset[str], source: str
) -> Image | None:
    """The image at `url`, or None when there is none finpanel keeps: a host outside `hosts`,
    a redirect, any other answer than 200, a Content-Type or first bytes that aren't PNG, JPEG
    or WEBP, a compressed body, or more than `MAX_BYTES`. Raises `LogoUnavailable` when the
    source should be asked again later (`transient`, or no answer)."""
    if not _allowed(url, hosts):
        return None
    body = bytearray()
    try:
        async with (
            asyncio.timeout(DEADLINE_S),
            client.stream(
                "GET",
                url,
                headers={"Accept": ", ".join(CONTENT_TYPES), "Accept-Encoding": "identity"},
                timeout=TIMEOUT_S,
                follow_redirects=False,
            ) as response,
        ):
            if transient(response.status_code):
                raise LogoUnavailable(f"{source} answered {response.status_code}")
            if response.status_code != 200:
                return None
            declared = response.headers.get("Content-Length", "").strip()
            if declared.isdigit() and int(declared) > MAX_BYTES:
                return None
            if response.headers.get("Content-Encoding", "identity").lower() != "identity":
                return None
            kind = response.headers.get("Content-Type", "").split(";")[0].strip().lower()
            if kind not in CONTENT_TYPES:
                return None
            # Raw bytes, counted as they come: nothing is unpacked, nothing past the cap kept.
            async for chunk in response.aiter_raw():
                body += chunk
                if len(body) > MAX_BYTES:
                    return None
    except (httpx.HTTPError, TimeoutError):
        raise LogoUnavailable(f"{source} did not answer") from None
    return image_of(bytes(body))
