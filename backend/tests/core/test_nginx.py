"""Guards on deploy/nginx/default.conf.template: what it logs and how big a body it takes."""

from __future__ import annotations

import re
from pathlib import Path

from finpanel.modules.expenses import importer

TEMPLATE = Path(__file__).resolve().parents[3] / "deploy/nginx/default.conf.template"
LOGGED_VARIABLES = {
    "$remote_addr",
    "$remote_user",
    "$time_local",
    "$request",
    "$status",
    "$body_bytes_sent",
    "$http_referer",
    "$http_user_agent",
    "$http_x_forwarded_for",
    "$http_content_length",
    "$request_length",
    "$request_time",
}


def test_access_log_records_declared_and_received_request_sizes() -> None:
    # A body that never finished arriving logs 400 with req_len far below declared_len; an
    # oversized one logs 413 with declared_len over the limit. Without these the two look alike.
    conf = TEMPLATE.read_text()
    fmt = re.search(r"log_format finpanel (.*?);\n", conf, flags=re.S)
    assert fmt, "log_format finpanel missing"
    for field in ("$status", "$http_content_length", "$request_length", "$request_time"):
        assert field in fmt.group(1), field
    # Never bodies or credentials in a log line: only these variables may appear, so a new one
    # (a cookie, a header, the body) has to be added here on purpose.
    assert set(re.findall(r"\$\w+", fmt.group(1))) - LOGGED_VARIABLES == set()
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
    # Exactly two limits: the server's and the preview route's. A raise anywhere else (say in
    # location /api/) would lift every route nested under it.
    conf = TEMPLATE.read_text()
    assert re.findall(r"client_max_body_size (\S+);", conf) == ["1m", "6m"]


def test_the_preview_route_takes_any_file_the_importer_accepts_and_no_more_than_8m() -> None:
    # nginx answers an oversized body itself, with HTML the app can only describe generically.
    # Above MAX_FILE_BYTES + framing, a file the API refuses still reaches it and gets its
    # plain message; the ceiling keeps the raise bounded.
    _, preview = _limits()
    assert importer.MAX_FILE_BYTES + HEADROOM <= preview <= CEILING


def _location(conf: str, head: str) -> str:
    m = re.search(rf"\n    location {re.escape(head)} \{{(.*?)\n    \}}", conf, flags=re.S)
    assert m, f"location {head} missing"
    return m.group(1)


def test_the_legal_pages_are_static_files_with_the_security_headers() -> None:
    # /legal/privacy and /legal/terms are public: Enable Banking's form links to them. They
    # must be the generated files (frontend/public/legal/), extensionless or not, and nothing
    # else: never the SPA's index.html for an unknown name, never the API.
    body = _location(TEMPLATE.read_text(), "^~ /legal/")
    assert re.search(r"^\s*try_files \$uri \$uri\.html =404;$", body, flags=re.M), body
    assert "proxy_pass" not in body and "index.html" not in body
    assert "include /etc/nginx/security-headers.inc;" in body


def test_bare_legal_is_a_404_with_the_security_headers() -> None:
    # Without it, /legal (no slash) falls through to `location /` and serves the SPA's shell:
    # through the optional Funnel recipe (docs/guides/https.md) that would reach the internet.
    body = _location(TEMPLATE.read_text(), "= /legal")
    assert re.search(r"^\s*return 404;$", body, flags=re.M), body
    assert "include /etc/nginx/security-headers.inc;" in body
