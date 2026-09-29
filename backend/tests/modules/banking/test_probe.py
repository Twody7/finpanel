from __future__ import annotations

import httpx
import pytest

from finpanel.modules.banking.provider import ProviderRateLimited
from tests.modules.banking.conftest import FakeBankProvider


async def test_enable_banking_is_listed_as_probeable(
    banking_client: httpx.AsyncClient,
) -> None:
    groups = (await banking_client.get("/api/v1/settings/probes")).json()["groups"]
    assert "enable_banking" in groups


async def test_probing_without_a_configured_application_fails_cleanly(
    banking_client: httpx.AsyncClient, csrf_token: str
) -> None:
    r = await banking_client.post(
        "/api/v1/settings/probe/enable_banking", headers={"X-CSRF-Token": csrf_token}
    )
    assert r.status_code == 200
    body = r.json()
    assert body["status"] == "failed"
    # A setup problem, phrased so the operator knows where to go.
    assert "Integrations" in body["detail"] or "application" in body["detail"].lower()
    # Never a stack trace, a key, or a provider payload.
    assert "BEGIN" not in body["detail"] and "Traceback" not in body["detail"]


async def test_probing_closes_the_provider_on_success(
    banking_client: httpx.AsyncClient,
    csrf_token: str,
    provider: FakeBankProvider,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async def _fake_build_provider(*_args: object, **_kwargs: object) -> FakeBankProvider:
        return provider

    monkeypatch.setattr("finpanel.modules.banking.descriptors.build_provider", _fake_build_provider)
    r = await banking_client.post(
        "/api/v1/settings/probe/enable_banking", headers={"X-CSRF-Token": csrf_token}
    )
    assert r.status_code == 200
    assert r.json()["status"] == "ok"
    assert provider.closed is True


async def test_probing_closes_the_provider_on_a_failed_list_banks(
    banking_client: httpx.AsyncClient,
    csrf_token: str,
    provider: FakeBankProvider,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    provider.raise_on["list_banks"] = ProviderRateLimited(30)

    async def _fake_build_provider(*_args: object, **_kwargs: object) -> FakeBankProvider:
        return provider

    monkeypatch.setattr("finpanel.modules.banking.descriptors.build_provider", _fake_build_provider)
    r = await banking_client.post(
        "/api/v1/settings/probe/enable_banking", headers={"X-CSRF-Token": csrf_token}
    )
    assert r.status_code == 200
    body = r.json()
    assert body["status"] == "failed"
    assert "BEGIN" not in body["detail"] and "Traceback" not in body["detail"]
    assert provider.closed is True
