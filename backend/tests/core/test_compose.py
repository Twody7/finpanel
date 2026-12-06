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
