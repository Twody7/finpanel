"""The line filter between a decrypted backup and psql, and what reaches the log."""

from __future__ import annotations

import pytest

from finpanel.modules.backup import scratch


def _through(*chunks: bytes) -> bytes:
    f = scratch.DumpFilter()
    return b"".join(f.feed(c) for c in chunks) + f.finish()


def test_pg_dumps_restrict_pair_goes_even_split_across_chunks() -> None:
    out = _through(b"SELECT 1;\n\\rest", b"rict abc\nSELECT 2;\n\\unres", b"trict abc\n")
    assert out == b"SELECT 1;\nSELECT 2;\n"


def test_owner_lines_go_but_copy_data_is_never_touched() -> None:
    dump = (
        b"ALTER TABLE public.a OWNER TO finpanel;\n"
        b"COPY public.a (x) FROM stdin;\n"
        b"ALTER TABLE public.a OWNER TO finpanel;\n"
        b"\\restrict looks like a carriage return in data\n"
        b"\\.\n"
        b"ALTER FUNCTION public.f(retention_days integer) OWNER TO someone;\n"
        b"SELECT 1;\n"
    )
    out = _through(dump[:7], dump[7:45], dump[45:46], dump[46:])
    assert out == (
        b"COPY public.a (x) FROM stdin;\n"
        b"ALTER TABLE public.a OWNER TO finpanel;\n"
        b"\\restrict looks like a carriage return in data\n"
        b"\\.\n"
        b"SELECT 1;\n"
    )


def test_a_last_line_without_a_newline_passes() -> None:
    assert _through(b"SELECT", b" 1;") == b"SELECT 1;"


def test_a_long_line_arrives_whole() -> None:
    assert _through(*([b"x" * 1000] * 50), b"\n") == b"x" * 50_000 + b"\n"


def test_the_log_keeps_psqls_error_lines_with_their_quotes_masked() -> None:
    stderr = (
        'psql:<stdin>:12: ERROR:  invalid input syntax for type uuid: "row-secret-id"\n'
        "LINE 1: ...household (id, name) VALUES ('row-secret-id', 'row-secret-name');\n"
        "DETAIL:  Key (id)=(row-secret) already exists.\n"
        'psql:<stdin>:13: ERROR:  syntax error at or near "row-secret\n'
    )
    detail = scratch.error_detail(stderr)
    assert "invalid input syntax for type uuid" in detail and "syntax error" in detail
    assert "row-secret" not in detail


def test_a_check_compares_by_what_it_calls_not_how_it_is_spelled() -> None:
    migrated = (
        "CHECK (((source)::text = ANY ((ARRAY['bank'::character varying, "
        "'manual'::character varying])::text[])))"
    )
    reloaded = (
        "CHECK (((source)::text = ANY (ARRAY[('bank'::character varying)::text, "
        "('manual'::character varying)::text])))"
    )
    assert scratch._calls(migrated) == scratch._calls(reloaded)
    smuggled = "CHECK ((((source)::text = 'bank'::text) OR (lo_export(0, '/tmp/x'::text) > 0)))"
    assert "lo_export" in scratch._calls(smuggled)
    assert 'public."evil fn"' in scratch._calls('CHECK (public."evil fn"(x))')


def test_a_line_over_the_cap_stops_the_filter_whole_or_in_pieces(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(scratch, "MAX_LINE_BYTES", 10)
    assert _through(b"0123456789\n", b"abc\n") == b"0123456789\nabc\n"
    for chunks in ([b"01234567890\n"], [b"012345", b"67890"], [b"0123\n012345", b"67890\n"]):
        with pytest.raises(scratch.LineTooLong):
            _through(*chunks)


def test_the_line_cap_leaves_room_for_any_genuine_dump_line() -> None:
    assert scratch.MAX_LINE_BYTES == 64 * 1024 * 1024
