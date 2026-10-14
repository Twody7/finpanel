"""Guards on deploy/nginx/default.conf.template: what it logs and how big a body it takes."""

from __future__ import annotations

import re
from pathlib import Path

from finpanel.modules.expenses import importer

TEMPLATE = Path(__file__).resolve().parents[3] / "deploy/nginx/default.conf.template"


def test_access_log_records_declared_and_received_request_sizes() -> None:
    # A body that never finished arriving logs 400 with req_len far below declared_len; an
    # oversized one logs 413 with declared_len over the limit. Without these the two look alike.
    conf = TEMPLATE.read_text()
    fmt = re.search(r"log_format finpanel (.*?);\n", conf, flags=re.S)
    assert fmt, "log_format finpanel missing"
    for field in ("$status", "$http_content_length", "$request_length", "$request_time"):
        assert field in fmt.group(1), field
    # Never bodies or credentials in a log line.
    for secret in ("$request_body", "$http_cookie", "$http_x_csrf_token", "$http_authorization"):
        assert secret not in fmt.group(1), secret
    assert re.search(r"^    access_log /var/log/nginx/access.log finpanel;$", conf, flags=re.M)


_UNITS = {"": 1, "k": 1024, "m": 1024 * 1024}
# Multipart boundaries, part headers and the small form fields (orientations is capped at 4000
# characters by the route) on top of the file itself.
HEADROOM = 64 * 1024
CEILING = 8 * 1024 * 1024


def _bytes(value: str) -> int:
    m = re.fullmatch(r"(\d+)([km]?)", value.strip().lower())
    assert m, value
    return int(m.group(1)) * _UNITS[m.group(2)]


def _limits() -> tuple[int, int]:
    conf = TEMPLATE.read_text()
    server = re.search(r"^    client_max_body_size (\S+);", conf, flags=re.M)
    preview = re.search(
        r"location = /api/v1/expenses/import/preview \{[^}]*client_max_body_size (\S+);", conf
    )
    assert server and preview
    return _bytes(server.group(1)), _bytes(preview.group(1))


def test_every_other_route_keeps_the_1m_body_limit() -> None:
    server, _ = _limits()
    assert server == 1024 * 1024


def test_the_preview_route_takes_any_file_the_importer_accepts_and_no_more_than_8m() -> None:
    # nginx answers an oversized body itself, with HTML the app can only describe generically.
    # Above MAX_FILE_BYTES + framing, a file the API refuses still reaches it and gets its
    # plain message; the ceiling keeps the raise bounded.
    _, preview = _limits()
    assert importer.MAX_FILE_BYTES + HEADROOM <= preview <= CEILING
