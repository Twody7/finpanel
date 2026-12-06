"""Guards on docker-compose.yml that the app relies on."""

from __future__ import annotations

import re
from pathlib import Path

import yaml

from finpanel.modules.backup.restore import MAX_BACKUP_BYTES

COMPOSE = Path(__file__).resolve().parents[3] / "docker-compose.yml"
_UNITS = {"k": 1024, "m": 1024**2, "g": 1024**3}


def test_the_apis_temp_space_holds_a_restore_and_no_more() -> None:
    """A restore's upload sits in the api's /tmp (memory) twice for a moment: Starlette's
    spool and finpanel's copy, each up to nginx's 210m. A cap keeps uploads from taking the
    host's memory."""
    api = yaml.safe_load(COMPOSE.read_text())["services"]["api"]
    (tmp,) = [t for t in api["tmpfs"] if t.split(":")[0] == "/tmp"]  # noqa: S108
    m = re.search(r"(?:^|[:,])size=(\d+)([kmg])", tmp)
    assert m, tmp
    size = int(m.group(1)) * _UNITS[m.group(2)]
    assert 2 * 210 * 1024**2 + 32 * 1024**2 <= size <= 1024**3
    assert size > 2 * MAX_BACKUP_BYTES


ROOT = COMPOSE.parent


def test_uvicorn_never_trusts_forwarding_headers() -> None:
    """INF-6: uvicorn's default trusts X-Forwarded-For/-Proto from FORWARDED_ALLOW_IPS
    (127.0.0.1 unless set), which would quietly change request.client and the scheme.
    finpanel does its own trusted-proxy handling (`core/security.client_ip`), so every
    uvicorn command line turns it off."""
    lines = [
        line
        for path in (ROOT / "backend" / "entrypoint.sh", ROOT / "docker-compose.dev.yml")
        for line in path.read_text().splitlines()
        if "uvicorn finpanel" in line
    ]
    assert len(lines) == 2
    assert all("--no-proxy-headers" in line for line in lines), lines


def test_only_db_init_logs_in_as_the_superuser() -> None:
    """POSTGRES_USER is the server's superuser: the api, the worker and the backup tool log in
    as finpanel's own role (modules/backup/dbrole.py), and env_file's copy of the superuser's
    password is blanked for the api and the worker."""
    compose = yaml.safe_load(COMPOSE.read_text())
    services = compose["services"]
    for name in ("api", "worker"):
        env = services[name]["environment"]
        assert env["DATABASE_URL"].startswith("postgresql+asyncpg://finpanel_app@"), name
        assert env["FINPANEL_DATABASE_PASSWORD_FILE"] == "/data/database.password"
        assert env["POSTGRES_PASSWORD"] == ""
    assert services["api"]["depends_on"]["db-init"] == {
        "condition": "service_completed_successfully"
    }
    for name in ("backup", "restore"):
        assert services[name]["environment"]["PGUSER"] == "finpanel_app"
        assert "db-init" in services[name]["depends_on"]
    assert "POSTGRES_PASSWORD" not in compose["configs"]["backup-secrets"]["content"]
    init = services["db-init"]
    assert init["command"] == ["db-init"]
    assert "${POSTGRES_USER}" in init["environment"]["FINPANEL_DB_SUPERUSER_URL"]
    holders = [
        name
        for name, service in services.items()
        if name not in ("db", "db-init")
        and "POSTGRES_PASSWORD}" in str(service.get("environment", ""))
    ]
    assert holders == []


def test_the_webs_body_buffer_has_a_size() -> None:
    """nginx writes request bodies over 16 KB to /var/cache/nginx/client_temp: without a size
    that tmpfs takes host memory up to half the RAM, one slow upload after another (I-4). The
    largest buffered body is DEGIRO's 11m preview; a few at once fit."""
    web = yaml.safe_load(COMPOSE.read_text())["services"]["web"]
    (cache,) = [t for t in web["tmpfs"] if t.split(":")[0] == "/var/cache/nginx"]
    m = re.search(r"(?:^|[:,])size=(\d+)([kmg])", cache)
    assert m, cache
    size = int(m.group(1)) * _UNITS[m.group(2)]
    assert 4 * 11 * 1024**2 <= size <= 128 * 1024**2
