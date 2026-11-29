import httpx
import pytest
from fastapi import FastAPI
from sqlalchemy import select

from finpanel.core.registry import SettingDescriptor, settings_registry
from finpanel.modules.settings.models import Setting


async def _h(c: httpx.AsyncClient) -> dict[str, str]:
    return {"X-CSRF-Token": (await c.get("/api/v1/auth/session")).json()["csrf_token"]}


async def test_schema_lists_registered_keys_with_defaults(logged_in: httpx.AsyncClient) -> None:
    items = {i["key"]: i for i in (await logged_in.get("/api/v1/settings/schema")).json()}
    assert items["security.session_idle_minutes"]["value"] == 30
    assert items["enable_banking.private_key"]["is_secret"] is True
    assert items["enable_banking.private_key"]["is_set"] is False


async def test_net_worth_page_is_on_by_default(logged_in: httpx.AsyncClient) -> None:
    items = {i["key"]: i for i in (await logged_in.get("/api/v1/settings/schema")).json()}
    assert items["navigation.enabled_pages"]["value"] == [
        "home",
        "expenses",
        "plan",
        "investments",
        "networth",
        "utilities",
        "trackers",
    ]
    # And it can be switched off and on again like any page.
    h = await _h(logged_in)
    path = "/api/v1/settings/navigation.enabled_pages"
    r = await logged_in.put(path, json={"value": ["home", "networth"]}, headers=h)
    assert r.status_code == 200, r.text
    r = await logged_in.put(path, json={"value": ["home", "net-worth"]}, headers=h)
    assert r.status_code == 400


def _rsa_pem(bits: int = 2048) -> str:
    from cryptography.hazmat.primitives import serialization
    from cryptography.hazmat.primitives.asymmetric import rsa

    key = rsa.generate_private_key(public_exponent=65537, key_size=bits)
    return (
        key.private_bytes(
            serialization.Encoding.PEM,
            serialization.PrivateFormat.PKCS8,
            serialization.NoEncryption(),
        )
        .decode()
        .strip()
    )


async def test_set_secret_never_returned(logged_in: httpx.AsyncClient) -> None:
    h = await _h(logged_in)
    r = await logged_in.put(
        "/api/v1/settings/enable_banking.private_key", json={"value": _rsa_pem()}, headers=h
    )
    assert r.status_code == 200
    body = r.json()
    assert body["is_set"] is True and body["value"] is None and body["hint"] == "----"
    assert "BEGIN" not in r.text
    r = await logged_in.put(
        "/api/v1/settings/enable_banking.private_key", json={"value": "not pem"}, headers=h
    )
    assert r.status_code == 400


async def test_private_key_is_validated_at_write_time(logged_in: httpx.AsyncClient) -> None:
    """A PEM-looking string used to be accepted as long as it contained -----BEGIN; the
    certificate endpoint then blew up with a 500 on the unusable key."""
    h = await _h(logged_in)
    truncated = (
        "-----BEGIN PRIVATE KEY-----\n"
        "MIIBVwIBADANBgkqhkiG9w0BAQEFAASCAUEwggE9AgEAAkEA\n"
        "-----END PRIVATE KEY-----"
    )
    r = await logged_in.put(
        "/api/v1/settings/enable_banking.private_key", json={"value": truncated}, headers=h
    )
    assert r.status_code == 400 and "valid private key" in r.json()["detail"]
    small = await logged_in.put(
        "/api/v1/settings/enable_banking.private_key", json={"value": _rsa_pem(1024)}, headers=h
    )
    assert small.status_code == 400 and "2048" in small.json()["detail"]
    # Nothing was stored by the rejected writes.
    assert (await logged_in.get("/api/v1/settings/enable-banking/certificate")).status_code == 404


async def test_validator_and_unknown_key(logged_in: httpx.AsyncClient) -> None:
    h = await _h(logged_in)
    assert (
        await logged_in.put(
            "/api/v1/settings/security.session_idle_minutes", json={"value": 2}, headers=h
        )
    ).status_code == 400
    assert (
        await logged_in.put("/api/v1/settings/nope.key", json={"value": 1}, headers=h)
    ).status_code == 404
    assert (
        await logged_in.delete("/api/v1/settings/security.session_idle_minutes", headers=h)
    ).status_code == 204


async def test_probe_groups_lists_every_registered_probe_and_unregistered_probe_404s(
    logged_in: httpx.AsyncClient,
) -> None:
    r = await logged_in.get("/api/v1/settings/probes")
    assert r.status_code == 200 and r.json() == {"groups": ["enable_banking", "gdrive"]}
    assert (
        await logged_in.post("/api/v1/settings/probe/not_a_group", headers=await _h(logged_in))
    ).status_code == 404


async def test_enable_banking_keypair_requires_csrf(logged_in: httpx.AsyncClient) -> None:
    r = await logged_in.post("/api/v1/settings/enable-banking/keypair")
    assert r.status_code == 403


async def test_enable_banking_certificate_404_before_any_key(logged_in: httpx.AsyncClient) -> None:
    r = await logged_in.get("/api/v1/settings/enable-banking/certificate")
    assert r.status_code == 404


async def test_generate_enable_banking_keypair(logged_in: httpx.AsyncClient, app: FastAPI) -> None:
    r = await logged_in.post("/api/v1/settings/enable-banking/keypair", headers=await _h(logged_in))
    assert r.status_code == 200
    body = r.json()
    assert body["certificate_pem"].startswith("-----BEGIN CERTIFICATE-----")
    assert len(body["fingerprint"]) == 47
    assert "PRIVATE KEY" not in r.text

    # the private key is stored only through SettingsService, which envelope-encrypts it
    async with app.state.session_factory() as s:
        row = (
            await s.execute(select(Setting).where(Setting.key == "enable_banking.private_key"))
        ).scalar_one()
        assert row.value_plain is None
        assert row.value_encrypted is not None
        assert b"PRIVATE KEY" not in row.value_encrypted

    get_r = await logged_in.get("/api/v1/settings/enable-banking/certificate")
    assert get_r.status_code == 200
    assert get_r.json() == body


async def test_internal_settings_are_neither_listed_nor_writable(
    logged_in: httpx.AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setitem(
        settings_registry._items,
        "test.internal",
        SettingDescriptor("test.internal", "string", is_secret=True, internal=True),
    )
    keys = {i["key"] for i in (await logged_in.get("/api/v1/settings/schema")).json()}
    assert "test.internal" not in keys
    h = await _h(logged_in)
    put = await logged_in.put("/api/v1/settings/test.internal", json={"value": "x"}, headers=h)
    assert put.status_code == 404
    gone = await logged_in.delete("/api/v1/settings/test.internal", headers=h)
    assert gone.status_code == 404
