"""Guards on deploy/nginx/default.conf.template: what it logs and how big a body it takes."""

from __future__ import annotations

import re
from pathlib import Path

import pytest

from finpanel.modules.expenses import importer
from finpanel.modules.investments.importers import statement

TEMPLATE = Path(__file__).resolve().parents[3] / "deploy/nginx/default.conf.template"
LOGGED_VARIABLES = {
    "$remote_addr",
    "$remote_user",
    "$time_local",
    "$request_method",
    "$request_path",
    "$server_protocol",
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
    # Exactly eight limits: the server's, the spreadsheet preview's, the utilities preview's,
    # the two broker import previews' and its commit's, and one each for the two restore
    # routes. A raise anywhere else (say in location /api/) would lift every route nested under it.
    conf = TEMPLATE.read_text()
    assert re.findall(r"client_max_body_size (\S+);", conf) == [
        "1m", "6m", "6m", "6m", "11m", "2m", "210m", "210m",
    ]  # fmt: skip


def test_the_preview_route_takes_any_file_the_importer_accepts_and_no_more_than_8m() -> None:
    # nginx answers an oversized body itself, with HTML the app can only describe generically.
    # Above MAX_FILE_BYTES + framing, a file the API refuses still reaches it and gets its
    # plain message; the ceiling keeps the raise bounded.
    _, preview = _limits()
    assert importer.MAX_FILE_BYTES + HEADROOM <= preview <= CEILING


@pytest.mark.parametrize(("broker", "files"), [("xtb", 1), ("degiro", 2)])
def test_a_broker_import_preview_takes_its_files_and_no_more(broker: str, files: int) -> None:
    """XTB's report is one file, DEGIRO's export two: each up to the importer's 5 MiB
    reaches the API (which refuses a larger one in plain words), and the raise stays bounded.
    Exact matches, and the read timeout is the /api/ one."""
    conf = TEMPLATE.read_text()
    body = _nested(conf, f"location = /api/v1/investments/imports/{broker}/preview")
    limit = re.search(r"client_max_body_size (\S+);", body)
    assert limit is not None
    assert files * statement.MAX_FILE_BYTES + HEADROOM <= _bytes(limit.group(1))
    assert _bytes(limit.group(1)) <= files * statement.MAX_FILE_BYTES + 1024 * 1024
    assert "proxy_read_timeout" not in body and "proxy_request_buffering" not in body
    assert "proxy_pass http://api:8000;" in body


def _nested(conf: str, head: str) -> str:
    """A location inside `location /api/`."""
    found = re.search(rf"\n        {re.escape(head)} \{{(.*?)\n        \}}", conf, flags=re.S)
    assert found, f"{head} missing"
    return found.group(1)


def _largest_commit() -> tuple[int, int]:
    """The longest commit the API accepts, as a browser sends it (compact JSON): every field
    at its longest, 200 lines and 2,000 lots. Also with each lot's preview-only `key` and
    `already` echoed back, which the API ignores."""
    import json

    from finpanel.modules.investments.schemas import (
        MAX_IMPORT_LOTS,
        MAX_IMPORT_POSITIONS,
        BrokerImportCommitIn,
    )

    units = "9" * 18 + "." + "9" * 10
    listing = {
        "kind": "other", "name": "N" * 140, "symbol": "S" * 32, "exchange": "E" * 32,
        "currency": "EUR", "isin": "I" * 12, "yahoo_symbol": "Y" * 40, "av_symbol": "A" * 40,
        "coingecko_id": "C" * 80,
    }  # fmt: skip
    one_id = "0" * 8 + "-0000-7000-8000-" + "0" * 12
    body = {
        "broker": "degiro",
        "account_id": one_id,
        "new_account": None,
        "cash": {"amount": "-" + "9" * 13 + ".9999", "currency": "EUR"},
        "start_day": "2025-01-01",
        "end_day": "2025-12-31",
        "positions": [
            {"key": f"{i:080d}", "listing": {**listing, "symbol": f"{i:032d}"}, "units": units}
            for i in range(MAX_IMPORT_POSITIONS)
        ],
        "lots": [
            {
                "position_key": f"{i % MAX_IMPORT_POSITIONS:080d}",
                "external_id": f"{i:080d}",
                "day": "2025-12-31",
                "type": "sell",
                "units": "-" + units,
                "price": units,
                "currency": "EUR",
                "fees": "9" * 13 + ".9999",
                "fees_currency": "EUR",
                "owner_child_id": one_id,
            }  # fmt: skip
            for i in range(MAX_IMPORT_LOTS)
        ],
    }
    BrokerImportCommitIn.model_validate(body)
    compact = len(json.dumps(body, separators=(",", ":")))
    for lot in body["lots"]:
        assert isinstance(lot, dict)
        lot["key"] = f"{lot['position_key']}|{lot['external_id']}"
        lot["already"] = False
    return compact, len(json.dumps(body, separators=(",", ":")))


def test_the_import_commit_takes_the_longest_body_the_api_accepts() -> None:
    """Measured: 997,818 bytes compact (1m would leave 5%), 1,369,818 with the preview's
    `key` and `already` echoed. The commit's own limit holds both, and stays bounded."""
    compact, echoed = _largest_commit()
    assert compact < 1024 * 1024 < echoed
    body = _nested(TEMPLATE.read_text(), "location = /api/v1/investments/imports/commit")
    limit = re.search(r"client_max_body_size (\S+);", body)
    assert limit is not None
    assert echoed + HEADROOM <= _bytes(limit.group(1)) <= 2 * 1024 * 1024
    assert "proxy_read_timeout" not in body and "proxy_request_buffering" not in body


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


@pytest.mark.parametrize("path", ["/api/v1/backup/restore", "/api/v1/setup/restore"])
def test_the_restore_routes_take_a_whole_backup_streamed_and_wait_for_the_swap(path: str) -> None:
    from finpanel.modules.backup.restore import MAX_BACKUP_BYTES

    conf = TEMPLATE.read_text()
    block = re.search(rf"location = {re.escape(path)} \{{([^}}]*)\}}", conf)
    assert block, path
    body = block.group(1)
    limit = re.search(r"client_max_body_size (\S+);", body)
    assert (
        limit and MAX_BACKUP_BYTES + 1024 + HEADROOM <= _bytes(limit.group(1)) <= 256 * 1024 * 1024
    )
    assert "proxy_request_buffering off;" in body
    assert "proxy_read_timeout 600s;" in body and "proxy_send_timeout 600s;" in body


@pytest.mark.parametrize("path", ["/api/v1/backup/restore", "/api/v1/setup/restore"])
def test_the_proxy_waits_longer_than_a_restore_may_run(path: str) -> None:
    """The restore answers within RESTORE_BUDGET_S of receiving the files, restart_required
    included: the proxy must not cut it first. The rest is the files' copy into the api's temp
    dir and the response."""
    from finpanel.modules.backup.restore import RESTORE_BUDGET_S

    conf = TEMPLATE.read_text()
    block = re.search(rf"location = {re.escape(path)} \{{([^}}]*)\}}", conf)
    assert block, path
    read = re.search(r"proxy_read_timeout (\d+)s;", block.group(1))
    assert read and int(read.group(1)) >= RESTORE_BUDGET_S + 60


def test_no_proxy_limit_can_block_a_restore() -> None:
    """The api's guard and slot let one restore body through and refuse the rest from their
    headers alone. A proxy-wide connection limit would add nothing, and an early answer keeps
    nginx's count held while the client goes on sending: a stranger could block every
    restore. Only the buffered upload locations carry one."""
    conf = TEMPLATE.read_text()
    for path in ("/api/v1/backup/restore", "/api/v1/setup/restore"):
        assert "limit_conn" not in _nested(conf, f"location = {path}")
    outside = re.sub(r"\n        location = [^{]*\{.*?\n        \}", "", conf, flags=re.S)
    assert not re.search(r"^\s*limit_conn ", outside, flags=re.M)


UPLOADS = [
    "/api/v1/expenses/import/preview",
    "/api/v1/utilities/import/preview",
    "/api/v1/investments/imports/xtb/preview",
    "/api/v1/investments/imports/degiro/preview",
    "/api/v1/investments/imports/commit",
]


@pytest.mark.parametrize("path", UPLOADS)
def test_a_buffered_upload_takes_a_few_connections_per_address(path: str) -> None:
    """nginx buffers these bodies (up to 11m) before the api sees a session: without a
    per-address cap, one client could hold hundreds of slow uploads (I-4)."""
    conf = TEMPLATE.read_text()
    assert re.search(r"^limit_conn_zone \$binary_remote_addr zone=uploads:\S+;$", conf, flags=re.M)
    limit = re.search(r"limit_conn uploads (\d+);", _nested(conf, f"location = {path}"))
    assert limit and 1 <= int(limit.group(1)) <= 8


def test_a_body_that_stops_arriving_is_dropped_soon() -> None:
    """nginx's default waits 60 s between two reads of a body; a slow upload holds its buffer
    that long each time (I-4)."""
    found = re.search(r"^    client_body_timeout (\d+)s;$", TEMPLATE.read_text(), flags=re.M)
    assert found and int(found.group(1)) <= 20


def test_the_access_log_never_carries_a_query_string() -> None:
    """A query string holds the bank's one-time code and state on /banking/callback, the
    search text on /transactions and an account's name on a delete (S3-6): the log keeps the
    path alone."""
    conf = TEMPLATE.read_text()
    fmt = re.search(r"log_format finpanel (.*?);\n", conf, flags=re.S)
    assert fmt
    used = set(re.findall(r"\$\w+", fmt.group(1)))
    assert not used & {"$request", "$request_uri", "$args", "$query_string", "$is_args"}
    path = re.search(r"map \$request_uri \$request_path \{(.*?)\}", conf, flags=re.S)
    assert path, "the path-only map is missing"
    # The map's one rule keeps what comes before the first "?".
    assert re.search(r"~\^\(\?<\w+>\[\^\?\]\*\)", path.group(1)), path.group(1)


def test_the_utilities_preview_takes_what_the_importer_accepts_and_no_more_than_8m() -> None:
    """The same upload as the Expenses preview, on its own exact location."""
    conf = TEMPLATE.read_text()
    body = _nested(conf, "location = /api/v1/utilities/import/preview")
    limit = re.search(r"client_max_body_size (\S+);", body)
    assert limit is not None
    assert importer.MAX_FILE_BYTES + HEADROOM <= _bytes(limit.group(1)) <= CEILING
    assert "proxy_pass http://api:8000;" in body
