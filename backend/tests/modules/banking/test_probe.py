from __future__ import annotations

import httpx
import pytest

from finpanel.core.registry import ProbeResult
from finpanel.modules.banking.descriptors import probe_enable_banking
from finpanel.modules.banking.provider import (
    ProviderAuthError,
    ProviderMisconfigured,
    ProviderRateLimited,
    ProviderUnavailable,
)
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


class _Settings:
    def __init__(self, values: dict[str, str]) -> None:
        self.values = values

    async def get(self, key: str) -> str | None:
        return self.values.get(key)


@pytest.mark.parametrize(
    ("values", "names"),
    [
        ({}, "Application ID and private key"),
        ({"enable_banking.app_id": "app-1"}, "private key"),
        ({"enable_banking.private_key": "pem"}, "Application ID"),
    ],
)
async def test_an_incomplete_setup_names_exactly_what_is_missing(
    values: dict[str, str], names: str
) -> None:
    from finpanel.core.errors import Conflict
    from finpanel.modules.banking.deps import build_provider

    with pytest.raises(Conflict) as caught:
        await build_provider(_Settings(values))  # type: ignore[arg-type]
    detail = str(caught.value.detail)
    assert names in detail
    # Said on the Integrations tab itself, so it never sends the person there.
    assert "Check the Integrations tab" not in detail


async def _probe_with(
    svc: object, provider: FakeBankProvider, monkeypatch: pytest.MonkeyPatch
) -> ProbeResult:
    async def _fake_build_provider(*_args: object, **_kwargs: object) -> FakeBankProvider:
        return provider

    monkeypatch.setattr("finpanel.modules.banking.descriptors.build_provider", _fake_build_provider)
    return await probe_enable_banking(svc)  # type: ignore[arg-type]


@pytest.mark.parametrize(
    ("values", "reason"),
    [
        ({}, "missing_app_id"),
        ({"enable_banking.private_key": "pem"}, "missing_app_id"),
        ({"enable_banking.app_id": "app-1"}, "missing_key"),
    ],
)
async def test_a_missing_credential_has_its_own_reason(values: dict[str, str], reason: str) -> None:
    res = await probe_enable_banking(_Settings(values))  # type: ignore[arg-type]
    assert res.status == "failed"
    assert res.reason == reason


@pytest.mark.parametrize(
    ("error", "reason", "retry_after", "code"),
    [
        (ProviderAuthError("rejected"), "auth_rejected", None, None),
        (ProviderUnavailable("down"), "unreachable", None, None),
        (ProviderRateLimited(42), "rate_limited", 42, None),
        (
            ProviderMisconfigured("WRONG_REQUEST_PARAMETERS"),
            "refused",
            None,
            "WRONG_REQUEST_PARAMETERS",
        ),
    ],
)
async def test_a_provider_failure_maps_to_a_reason(
    error: Exception,
    reason: str,
    retry_after: int | None,
    code: str | None,
    provider: FakeBankProvider,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    provider.raise_on["list_banks"] = error
    svc = _Settings({"enable_banking.app_id": "app-1", "enable_banking.private_key": "pem"})
    res = await _probe_with(svc, provider, monkeypatch)
    assert (res.status, res.reason, res.retry_after, res.code) == (
        "failed",
        reason,
        retry_after,
        code,
    )
    assert provider.closed is True


async def test_a_successful_probe_has_no_reason(
    provider: FakeBankProvider, monkeypatch: pytest.MonkeyPatch
) -> None:
    svc = _Settings({"enable_banking.app_id": "app-1", "enable_banking.private_key": "pem"})
    res = await _probe_with(svc, provider, monkeypatch)
    assert res.status == "ok"
    assert res.reason is None and res.retry_after is None and res.code is None


async def test_probe_out_serialises_the_reason_fields(
    banking_client: httpx.AsyncClient, csrf_token: str
) -> None:
    r = await banking_client.post(
        "/api/v1/settings/probe/enable_banking", headers={"X-CSRF-Token": csrf_token}
    )
    body = r.json()
    assert body["reason"] == "missing_app_id"
    assert body["retry_after"] is None and body["code"] is None
    assert set(body) >= {"status", "detail", "reason", "retry_after", "code"}
    assert "BEGIN" not in r.text
