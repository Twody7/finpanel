from __future__ import annotations

import httpx

from tests.modules.expenses.conftest import csrf

SETTINGS = "/api/v1/settings"


async def test_the_search_settings_are_registered_and_guarded(
    logged_in: httpx.AsyncClient,
) -> None:
    items = {i["key"]: i for i in (await logged_in.get(f"{SETTINGS}/schema")).json()}
    engine = items["expenses.search_engine"]
    assert (engine["value"], engine["choices"], engine["group"], engine["is_secret"]) == (
        "google",
        ["google", "duckduckgo", "bing"],
        "search",
        False,
    )
    key = items["search.brave_api_key"]
    assert (key["is_secret"], key["is_set"], key["value"], key["group"]) == (
        True,
        False,
        None,
        "search",
    )
    h = await csrf(logged_in)
    bad = await logged_in.put(
        f"{SETTINGS}/expenses.search_engine", headers=h, json={"value": "altavista"}
    )
    assert bad.status_code == 400
    ok = await logged_in.put(
        f"{SETTINGS}/expenses.search_engine", headers=h, json={"value": "duckduckgo"}
    )
    assert ok.json()["value"] == "duckduckgo"
    secret = await logged_in.put(
        f"{SETTINGS}/search.brave_api_key", headers=h, json={"value": "BSA-invented-key-0001"}
    )
    assert (secret.json()["value"], secret.json()["hint"], secret.json()["is_set"]) == (
        None,
        "0001",
        True,
    )
