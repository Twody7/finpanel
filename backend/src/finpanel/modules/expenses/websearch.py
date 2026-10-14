"""In-app web results for one entry, from the Brave Search API with the household's own key.

Only the entry's cleaned-up merchant text (normalise.search_text) leaves finpanel, and only
when a key is set. The text is never logged: not here, and not in httpx's own request line,
which a filter drops for this host.
"""

from __future__ import annotations

import asyncio
import html
import json
import logging
import re
import uuid
from collections.abc import AsyncIterator
from typing import Any

import httpx
from sqlalchemy.ext.asyncio import AsyncSession

from finpanel.core.errors import BadGateway, Conflict, NotFound
from finpanel.modules.banking import transaction_service as tx
from finpanel.modules.expenses.errors import SearchKeyRefused, Unprocessable
from finpanel.modules.expenses.normalise import search_text
from finpanel.modules.expenses.schemas import WebResultOut, WebSearchOut

BRAVE_HOST = "api.search.brave.com"
BRAVE_URL = f"https://{BRAVE_HOST}/res/v1/web/search"
RESULTS = 5
# For the whole call, the answer's body included: httpx's own timeout is per read.
TIMEOUT_SECONDS = 8.0
# Five results are a few kilobytes; a larger answer is not read.
MAX_BODY_BYTES = 1_000_000
TITLE_CHARS = 200
SNIPPET_CHARS = 500
URL_CHARS = 2048
# Brave answers a bad X-Subscription-Token with 422 as well as 401 and 403.
KEY_REFUSED = (401, 403, 422)
UNREADABLE = "Brave Search sent an answer finpanel can't read"
# Per client address and minute: each call may count against the household's paid quota.
RATE_PER_MINUTE = 20
_TAGS = re.compile(r"<[^>]+>")

log = logging.getLogger("finpanel.expenses")


class _QuietSearchRequests(logging.Filter):
    """httpx logs every request line at INFO, query string included: never for this host."""

    def filter(self, record: logging.LogRecord) -> bool:
        return BRAVE_HOST not in record.getMessage()


# addFilter ignores a filter it already holds, so re-importing this module adds nothing.
_QUIET = _QuietSearchRequests()
logging.getLogger("httpx").addFilter(_QUIET)


async def get_search_client() -> AsyncIterator[httpx.AsyncClient]:
    """The HTTP client for the search API. Tests override this with a MockTransport client."""
    async with httpx.AsyncClient(timeout=TIMEOUT_SECONDS) as client:
        yield client


def _text(value: Any) -> str:
    """Brave marks matches with <strong> and escapes entities; the page shows plain text."""
    return html.unescape(_TAGS.sub("", value)).strip() if isinstance(value, str) else ""


def _results(payload: Any) -> list[WebResultOut]:
    web = payload.get("web") if isinstance(payload, dict) else None
    items = web.get("results") if isinstance(web, dict) else None
    out: list[WebResultOut] = []
    for item in items if isinstance(items, list) else []:
        if not isinstance(item, dict):
            continue
        url = item.get("url")
        # Web links only: a javascript: or data: URL would run in finpanel's page when clicked.
        if not isinstance(url, str) or not url.lower().startswith(("https://", "http://")):
            continue
        if len(url) > URL_CHARS:
            continue
        out.append(
            WebResultOut(
                title=(_text(item.get("title")) or url)[:TITLE_CHARS],
                url=url,
                snippet=_text(item.get("description"))[:SNIPPET_CHARS],
            )
        )
        if len(out) == RESULTS:
            break
    return out


async def _body(response: httpx.Response) -> bytes | None:
    """The answer's bytes, or None once it grows past MAX_BODY_BYTES."""
    chunks: list[bytes] = []
    size = 0
    async for chunk in response.aiter_bytes():
        size += len(chunk)
        if size > MAX_BODY_BYTES:
            return None
        chunks.append(chunk)
    return b"".join(chunks)


async def web_search(
    session: AsyncSession,
    household_id: uuid.UUID,
    transaction_id: uuid.UUID,
    *,
    api_key: str | None,
    client: httpx.AsyncClient,
) -> WebSearchOut:
    rows = await tx.rows_by_ids(session, household_id, [transaction_id])
    if not rows:
        raise NotFound("Transaction not found")
    if not api_key:
        raise Conflict(
            "No Brave Search API key is set: add one in Admin → Integrations, "
            "or open the search in a new tab"
        )
    query = search_text(rows[0].counterparty_name, rows[0].remittance_information)
    if not query:
        raise Unprocessable("This entry's description has nothing to search for")
    body: bytes | None = None
    try:
        async with asyncio.timeout(TIMEOUT_SECONDS):
            async with client.stream(
                "GET",
                BRAVE_URL,
                params={"q": query, "count": RESULTS},
                headers={"Accept": "application/json", "X-Subscription-Token": api_key},
            ) as response:
                status = response.status_code
                if status == 200:
                    body = await _body(response)
    except (httpx.HTTPError, TimeoutError) as exc:
        # The type only: an httpx error's text carries the request URL, query and all.
        log.warning("web search failed", extra={"error_type": type(exc).__name__})
        raise BadGateway(
            "Brave Search did not answer: try again, or open the search in a new tab"
        ) from None
    if status in KEY_REFUSED:
        raise SearchKeyRefused("Brave Search refused the API key: check it in Admin → Integrations")
    if status == 429:
        raise BadGateway(
            "The Brave Search plan's limit is reached for now: try again later, "
            "or open the search in a new tab"
        )
    if status != 200:
        log.warning("web search failed", extra={"upstream_status": status})
        raise BadGateway("Brave Search failed: try again, or open the search in a new tab")
    if body is None:
        raise BadGateway(UNREADABLE)
    try:
        payload = json.loads(body)
    except ValueError:
        raise BadGateway(UNREADABLE) from None
    return WebSearchOut(query=query, results=_results(payload))
