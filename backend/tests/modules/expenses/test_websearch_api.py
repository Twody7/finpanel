from __future__ import annotations

import logging
import uuid
from collections.abc import Iterator
from datetime import date

import httpx
import pytest
from fastapi import FastAPI

from finpanel.modules.expenses import websearch
from finpanel.modules.expenses.websearch import RATE_PER_MINUTE, get_search_client
from finpanel.modules.household.models import Household
from tests.modules.expenses.conftest import add_tx, bank_account, committed, csrf

KEY = "BSA-invented-test-key-7731"


class FakeBrave:
    """Stands in for api.search.brave.com through httpx's MockTransport: nothing leaves."""

    def __init__(self) -> None:
        self.requests: list[httpx.Request] = []
        self.status = 200
        self.fail: Exception | None = None
        self.payload: object = {
            "web": {
                "results": [
                    {
                        "title": "Corner <strong>Bakery</strong> &amp; Café",
                        "url": "https://bakery.example/",
                        "description": "Fresh <strong>bread</strong> daily",
                    },
                    {"title": "Trick", "url": "javascript:alert(1)", "description": "x"},
                    {"title": "Map", "url": "http://maps.example/bakery"},
                ]
            }
        }

    def handler(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        if self.fail is not None:
            raise self.fail
        return httpx.Response(self.status, json=self.payload)


@pytest.fixture
def brave(app: FastAPI) -> Iterator[FakeBrave]:
    fake = FakeBrave()
    app.dependency_overrides[get_search_client] = lambda: httpx.AsyncClient(
        transport=httpx.MockTransport(fake.handler)
    )
    yield fake
    app.dependency_overrides.pop(get_search_client, None)


async def _entry(app: FastAPI, household: Household, remittance: str) -> uuid.UUID:
    async with committed(app) as s:
        a = await bank_account(household, s)
        row = await add_tx(
            s, a, "-3.50", date(2026, 9, 2), counterparty=None, remittance=remittance
        )
        return row.id


async def _set_key(client: httpx.AsyncClient) -> None:
    h = await csrf(client)
    r = await client.put("/api/v1/settings/search.brave_api_key", headers=h, json={"value": KEY})
    assert r.status_code == 200


def _url(tx_id: uuid.UUID) -> str:
    return f"/api/v1/transactions/{tx_id}/web-search"


def _logged(caplog: pytest.LogCaptureFixture) -> str:
    """Everything finpanel and httpx logged, record attributes included.

    SQLAlchemy's own loggers are left out: at DEBUG they echo statements and result rows,
    which carry the entry's text, and are not what this property is about.
    """
    return "\n".join(
        f"{r.name} {r.getMessage()} {r.__dict__!r}"
        for r in caplog.records
        if not r.name.startswith("sqlalchemy")
    )


async def test_results_come_from_brave_for_the_cleaned_text_only(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient, brave: FakeBrave
) -> None:
    tx_id = await _entry(app, household, "CARD XXXX1234 CORNER BAKERY Ref: 88213")
    await _set_key(logged_in)
    r = await logged_in.get(_url(tx_id))
    assert r.status_code == 200
    assert r.json() == {
        "query": "CARD CORNER BAKERY",
        "results": [
            {
                "title": "Corner Bakery & Café",
                "url": "https://bakery.example/",
                "snippet": "Fresh bread daily",
            },
            {"title": "Map", "url": "http://maps.example/bakery", "snippet": ""},
        ],
    }
    (sent,) = brave.requests
    assert sent.url.host == "api.search.brave.com"
    assert sent.url.params["q"] == "CARD CORNER BAKERY"
    assert sent.headers["X-Subscription-Token"] == KEY
    assert "88213" not in str(sent.url) and "1234" not in str(sent.url)


async def test_at_most_five_results(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient, brave: FakeBrave
) -> None:
    tx_id = await _entry(app, household, "CORNER BAKERY")
    await _set_key(logged_in)
    brave.payload = {
        "web": {
            "results": [
                {"title": f"Page {i}", "url": f"https://bakery.example/{i}"} for i in range(8)
            ]
        }
    }
    r = await logged_in.get(_url(tx_id))
    assert [x["title"] for x in r.json()["results"]] == [f"Page {i}" for i in range(5)]
    assert brave.requests[0].url.params["count"] == "5"


async def test_without_a_key_nothing_is_sent(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient, brave: FakeBrave
) -> None:
    tx_id = await _entry(app, household, "CORNER BAKERY")
    r = await logged_in.get(_url(tx_id))
    assert r.status_code == 409
    assert brave.requests == []


async def test_upstream_failures_say_what_happened(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient, brave: FakeBrave
) -> None:
    tx_id = await _entry(app, household, "CORNER BAKERY")
    await _set_key(logged_in)
    for status, words in ((401, "refused the API key"), (429, "limit"), (500, "failed")):
        brave.status = status
        r = await logged_in.get(_url(tx_id))
        assert (r.status_code, words in r.json()["detail"]) == (502, True), status
    brave.status = 200
    brave.fail = httpx.ConnectTimeout("timed out")
    r = await logged_in.get(_url(tx_id))
    assert r.status_code == 502 and "did not answer" in r.json()["detail"]
    brave.fail = None
    brave.payload = ["not", "the", "shape"]
    r = await logged_in.get(_url(tx_id))
    assert (r.status_code, r.json()["results"]) == (200, [])


async def test_nothing_to_search_or_no_such_entry(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient, brave: FakeBrave
) -> None:
    tx_id = await _entry(app, household, "2026-09-02 #4471")
    await _set_key(logged_in)
    assert (await logged_in.get(_url(tx_id))).status_code == 422
    assert (await logged_in.get(_url(uuid.uuid4()))).status_code == 404
    assert brave.requests == []


async def test_the_query_and_the_key_never_reach_the_logs(
    app: FastAPI,
    household: Household,
    logged_in: httpx.AsyncClient,
    brave: FakeBrave,
    caplog: pytest.LogCaptureFixture,
) -> None:
    tx_id = await _entry(app, household, "CORNER BAKERY")
    await _set_key(logged_in)
    with caplog.at_level(logging.DEBUG):
        brave.fail = httpx.ConnectError("boom")
        await logged_in.get(_url(tx_id))
        brave.fail = None
        await logged_in.get(_url(tx_id))
    assert len(brave.requests) == 2
    logged = _logged(caplog)
    assert "finpanel" in logged  # the capture works: the failed call's warning is in it
    assert "CORNER" not in logged and "BAKERY" not in logged
    assert KEY not in logged


async def test_httpx_logs_the_request_line_here_so_the_filter_is_what_hides_it(
    app: FastAPI,
    household: Household,
    logged_in: httpx.AsyncClient,
    brave: FakeBrave,
    caplog: pytest.LogCaptureFixture,
) -> None:
    """Without the filter, httpx's INFO request line (query included) fires under MockTransport.

    So the log test above would fail if the filter were missing, rather than pass because
    a mocked client logs nothing.
    """
    tx_id = await _entry(app, household, "CORNER BAKERY")
    await _set_key(logged_in)
    httpx_log = logging.getLogger("httpx")
    httpx_log.removeFilter(websearch._QUIET)
    try:
        with caplog.at_level(logging.DEBUG):
            assert (await logged_in.get(_url(tx_id))).status_code == 200
    finally:
        httpx_log.addFilter(websearch._QUIET)
    lines = [r.getMessage() for r in caplog.records if r.name == "httpx"]
    assert any(websearch.BRAVE_HOST in line and "CORNER" in line for line in lines), lines

    caplog.clear()
    with caplog.at_level(logging.DEBUG):
        assert (await logged_in.get(_url(tx_id))).status_code == 200
    # The test client's own request lines (to testserver) still log: only Brave's go.
    lines = [r.getMessage() for r in caplog.records if r.name == "httpx"]
    assert lines and not any(websearch.BRAVE_HOST in line for line in lines), lines


async def test_web_search_is_rate_limited(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient, brave: FakeBrave
) -> None:
    tx_id = await _entry(app, household, "CORNER BAKERY")
    await _set_key(logged_in)
    statuses = [(await logged_in.get(_url(tx_id))).status_code for _ in range(RATE_PER_MINUTE + 3)]
    assert statuses.count(200) == RATE_PER_MINUTE and statuses[-1] == 429
    assert len(brave.requests) == RATE_PER_MINUTE
