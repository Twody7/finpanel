"""The household's people: anyone signed in lists them, and, with their own password again, adds
one (a temporary password shown once), resets someone else's sign-in or removes someone else.
The audit log names every person, a removed one by the username kept at removal."""

from __future__ import annotations

import asyncio
import json
import re
import uuid
from collections.abc import AsyncIterator
from datetime import UTC, datetime, timedelta
from typing import Any

import httpx
import pytest
from fastapi import FastAPI
from sqlalchemy import func, select

from finpanel.core.audit import AuditLog
from finpanel.core.errors import Unauthorized
from finpanel.modules.auth import people
from finpanel.modules.auth import totp as totp_mod
from finpanel.modules.auth.models import PreAuth, Session, User
from finpanel.modules.auth.service import create_session, create_user
from finpanel.modules.household.models import Household
from tests.conftest import PASSWORD, enable_totp, login, sign_in, totp_code

PROBLEMS = "https://finpanel.dev/problems"
TEMPORARY_SHAPE = re.compile(r"^[a-hjkmnp-z2-9]{5}(-[a-hjkmnp-z2-9]{5}){3}$")
CHOSEN = "N3w-Passw0rd!!"


def _client(app: FastAPI) -> httpx.AsyncClient:
    return httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="https://testserver")


@pytest.fixture
async def other(app: FastAPI) -> AsyncIterator[httpx.AsyncClient]:
    """A second browser."""
    async with _client(app) as c:
        yield c


@pytest.fixture
async def csrf(app: FastAPI, client: httpx.AsyncClient, user: User) -> dict[str, str]:
    """`client` signed in as dave (2FA on); the headers his writes carry."""
    return {"X-CSRF-Token": await sign_in(app, client, user.id)}


async def _sam(app: FastAPI, household: Household) -> User:
    """A second person, finished signing in."""
    async with app.state.session_factory() as s:
        u = await create_user(s, household.id, "sam", PASSWORD)
        await s.commit()
    await enable_totp(app, u.id)
    return await _row(app, u.id)


async def _row(app: FastAPI, user_id: Any) -> User:
    async with app.state.session_factory() as s:
        u = await s.get(User, user_id)
        assert u is not None
        return u


async def _set(app: FastAPI, user_id: Any, **fields: Any) -> None:
    async with app.state.session_factory() as s:
        u = await s.get(User, user_id)
        assert u is not None
        for k, v in fields.items():
            setattr(u, k, v)
        await s.commit()


async def _audits(app: FastAPI, action: str | None = None) -> list[AuditLog]:
    async with app.state.session_factory() as s:
        q = select(AuditLog)
        if action is not None:
            q = q.where(AuditLog.action == action)
        return list((await s.execute(q)).scalars())


async def _user_count(app: FastAPI) -> int:
    async with app.state.session_factory() as s:
        return int((await s.execute(select(func.count()).select_from(User))).scalar_one())


def _problem(r: httpx.Response) -> str:
    return str(r.json()["type"]).removeprefix(PROBLEMS + "/")


async def _add(
    c: httpx.AsyncClient, csrf: dict[str, str], username: str, password: str = PASSWORD
) -> httpx.Response:
    return await c.post(
        "/api/v1/auth/people", json={"username": username, "password": password}, headers=csrf
    )


async def _reset(
    c: httpx.AsyncClient, csrf: dict[str, str], person_id: Any, password: str = PASSWORD
) -> httpx.Response:
    return await c.post(
        f"/api/v1/auth/people/{person_id}/reset", json={"password": password}, headers=csrf
    )


async def _remove(
    c: httpx.AsyncClient, csrf: dict[str, str], person_id: Any, password: str = PASSWORD
) -> httpx.Response:
    return await c.post(
        f"/api/v1/auth/people/{person_id}/remove", json={"password": password}, headers=csrf
    )


def _about(at: str | None, expected: datetime) -> bool:
    assert at is not None
    return abs(datetime.fromisoformat(at) - expected) < timedelta(minutes=1)


def test_a_temporary_password_is_four_groups_of_five_unambiguous_characters() -> None:
    made = {people.generate_temporary_password() for _ in range(50)}
    assert len(made) == 50
    assert all(TEMPORARY_SHAPE.match(p) for p in made)


async def test_adding_someone_gives_a_temporary_password_once(
    app: FastAPI, client: httpx.AsyncClient, csrf: dict[str, str], user: User, other: Any
) -> None:
    r = await _add(client, csrf, "alex")
    assert r.status_code == 201, r.text
    body = r.json()
    temporary = body["temporary_password"]
    assert TEMPORARY_SHAPE.match(temporary)
    person = body["person"]
    assert person["username"] == "alex"
    assert person["you"] is False and person["last_login_at"] is None
    assert person["expired"] is False
    assert _about(person["setup_until"], datetime.now(UTC) + timedelta(days=7))
    row = await _row(app, person["id"])
    assert row.must_change_password is True and row.totp_enabled is False
    assert row.household_id == user.household_id
    assert row.password_hash != temporary

    # The list shows them, still to finish, and never the password.
    r = await client.get("/api/v1/household/people")
    assert r.status_code == 200
    listed = r.json()
    assert [p["username"] for p in listed] == ["alex", "dave"]
    alex, dave = listed
    assert alex == person
    assert dave["you"] is True and dave["setup_until"] is None and dave["expired"] is False
    assert dave["last_login_at"] is not None
    assert temporary not in r.text

    # It opens a limited session: the new password comes first.
    r = await other.post("/api/v1/auth/login", json={"username": "alex", "password": temporary})
    assert r.status_code == 200 and r.json() == {"status": "ok"}
    session = (await other.get("/api/v1/auth/session")).json()
    assert session["user"]["must_change_password"] is True
    r = await other.get("/api/v1/household/people")
    assert r.status_code == 403 and _problem(r) == "sign-in-unfinished"

    # Once replaced, it no longer signs anyone in.
    r = await other.post(
        "/api/v1/auth/password",
        json={"current_password": temporary, "new_password": CHOSEN},
        headers={"X-CSRF-Token": session["csrf_token"]},
    )
    assert r.status_code == 204, r.text
    async with _client(app) as third:
        r = await third.post("/api/v1/auth/login", json={"username": "alex", "password": temporary})
        assert r.status_code == 401

    added = await _audits(app, "user.added")
    assert len(added) == 1
    assert added[0].actor_user_id == user.id and added[0].target_type == "user"
    assert added[0].target_id == person["id"] and added[0].metadata_ == {"username": "alex"}
    everything = json.dumps([[a.action, a.metadata_, a.target_id] for a in await _audits(app)])
    assert temporary not in everything


async def test_a_sign_in_left_past_its_deadline_shows_as_expired(
    app: FastAPI, client: httpx.AsyncClient, csrf: dict[str, str]
) -> None:
    r = await _add(client, csrf, "alex")
    alex_id = r.json()["person"]["id"]
    past = datetime.now(UTC) - timedelta(minutes=1)
    await _set(app, alex_id, sign_in_deadline=past)
    alex = (await client.get("/api/v1/household/people")).json()[0]
    assert alex["expired"] is True and _about(alex["setup_until"], past)


async def test_a_username_taken_in_any_case_is_refused(
    app: FastAPI, client: httpx.AsyncClient, csrf: dict[str, str]
) -> None:
    assert (await _add(client, csrf, "alex")).status_code == 201
    for taken in ("ALEX", "Dave"):
        r = await _add(client, csrf, taken)
        assert r.status_code == 409, r.text
    assert await _user_count(app) == 2


@pytest.mark.parametrize("username", ["al", "a" * 65, "alex smith", "alex@home"])
async def test_a_username_breaking_the_rules_is_refused(
    client: httpx.AsyncClient, csrf: dict[str, str], username: str
) -> None:
    assert (await _add(client, csrf, username)).status_code == 422


async def test_a_wrong_password_is_refused_and_counts_against_the_session(
    app: FastAPI, client: httpx.AsyncClient, csrf: dict[str, str], user: User, household: Household
) -> None:
    """A session alone mustn't buy unlimited guesses at the password: each wrong one counts
    against it (five sign it out, `test_password_recheck.py`), never toward the sign-in lock a
    stranger could then use to stop the owner."""
    sam = await _sam(app, household)
    for r in (
        await _add(client, csrf, "alex", "Wrong-passw0rd"),
        await _reset(client, csrf, sam.id, "Wrong-passw0rd"),
        await _remove(client, csrf, sam.id, "Wrong-passw0rd"),
    ):
        assert r.status_code == 403, r.text
        assert r.json()["detail"] == "Wrong password"
    me = await _row(app, user.id)
    assert me.failed_login_count == 0 and me.locked_until is None
    assert await _user_count(app) == 2
    assert (await _row(app, sam.id)).totp_enabled is True
    assert await _audits(app, "login.failure") == []
    assert len(await _audits(app, "auth.recheck_failed")) == 3


async def test_resetting_someone_signs_them_out_and_starts_their_first_sign_in_again(
    app: FastAPI,
    client: httpx.AsyncClient,
    csrf: dict[str, str],
    user: User,
    household: Household,
    other: httpx.AsyncClient,
) -> None:
    sam = await _sam(app, household)
    await sign_in(app, other, sam.id)
    assert (await other.get("/api/v1/auth/session")).status_code == 200
    async with _client(app) as halfway:
        # A sign-in waiting for its code when the reset lands.
        r = await halfway.post("/api/v1/auth/login", json={"username": "sam", "password": PASSWORD})
        assert r.json() == {"status": "totp_required"}
        codes = totp_mod.generate_recovery_codes()
        await _set(
            app,
            sam.id,
            recovery_codes_hash=[totp_mod.hash_code(c) for c in codes],
            totp_pending_secret_encrypted=b"pending",
            totp_last_counter=1,
            failed_login_count=3,
            locked_until=datetime.now(UTC) + timedelta(minutes=5),
        )

        r = await _reset(client, csrf, sam.id)
        assert r.status_code == 200, r.text
        temporary = r.json()["temporary_password"]
        assert TEMPORARY_SHAPE.match(temporary)
        person = r.json()["person"]
        assert person["username"] == "sam" and person["expired"] is False
        assert _about(person["setup_until"], datetime.now(UTC) + timedelta(days=7))

        r = await halfway.post("/api/v1/auth/totp", json={"code": await totp_code(app, sam.id)})
        assert r.status_code == 401 and _problem(r) == "totp-expired"

    assert (await other.get("/api/v1/auth/session")).status_code == 401
    row = await _row(app, sam.id)
    assert row.must_change_password is True
    assert row.totp_enabled is False and row.totp_secret_encrypted is None
    assert row.totp_pending_secret_encrypted is None and row.totp_last_counter is None
    assert row.recovery_codes_hash == []
    assert row.failed_login_count == 0 and row.locked_until is None
    async with app.state.session_factory() as s:
        live = (
            await s.execute(
                select(func.count())
                .select_from(Session)
                .where(Session.user_id == sam.id, Session.revoked_at.is_(None))
            )
        ).scalar_one()
        pending = (
            await s.execute(
                select(func.count()).select_from(PreAuth).where(PreAuth.user_id == sam.id)
            )
        ).scalar_one()
    assert live == 0 and pending == 0

    # The old password is gone; the temporary one opens a limited session.
    async with _client(app) as again:
        r = await again.post("/api/v1/auth/login", json={"username": "sam", "password": PASSWORD})
        assert r.status_code == 401
        r = await again.post("/api/v1/auth/login", json={"username": "sam", "password": temporary})
        assert r.status_code == 200 and r.json() == {"status": "ok"}
        assert (await again.get("/api/v1/accounts")).status_code == 403

    reset = await _audits(app, "user.sign_in_reset")
    assert len(reset) == 1
    assert reset[0].actor_user_id == user.id and reset[0].target_id == str(sam.id)
    assert reset[0].metadata_ == {"username": "sam"}
    assert temporary not in json.dumps([a.metadata_ for a in await _audits(app)])


async def test_nobody_resets_or_removes_themselves(
    app: FastAPI, client: httpx.AsyncClient, csrf: dict[str, str], user: User, household: Household
) -> None:
    await _sam(app, household)
    r = await _reset(client, csrf, user.id)
    assert r.status_code == 409, r.text
    r = await _remove(client, csrf, user.id)
    assert r.status_code == 409, r.text
    assert (await _row(app, user.id)).totp_enabled is True
    assert await _user_count(app) == 2


async def test_an_unknown_person_is_not_found(
    client: httpx.AsyncClient, csrf: dict[str, str]
) -> None:
    unknown = uuid.uuid4()
    assert (await _reset(client, csrf, unknown)).status_code == 404
    assert (await _remove(client, csrf, unknown)).status_code == 404


async def test_removing_someone_signs_them_out_and_the_audit_log_keeps_their_name(
    app: FastAPI,
    client: httpx.AsyncClient,
    csrf: dict[str, str],
    user: User,
    household: Household,
    other: httpx.AsyncClient,
) -> None:
    sam = await _sam(app, household)
    await sign_in(app, other, sam.id)  # audits sam's login.success
    assert (await other.get("/api/v1/auth/session")).status_code == 200

    r = await _remove(client, csrf, sam.id)
    assert r.status_code == 204, r.text
    assert (await other.get("/api/v1/auth/session")).status_code == 401
    assert [p["username"] for p in (await client.get("/api/v1/household/people")).json()] == [
        "dave"
    ]
    removed = await _audits(app, "user.removed")
    assert len(removed) == 1
    assert removed[0].actor_user_id == user.id and removed[0].target_id == str(sam.id)
    assert removed[0].metadata_ == {"username": "sam"}

    items = (await client.get("/api/v1/audit?limit=500")).json()["items"]
    sams = [i for i in items if i["actor_user_id"] == str(sam.id)]
    assert sams and all(i["actor_username"] == "sam" and i["actor_removed"] is True for i in sams)
    daves = [i for i in items if i["actor_user_id"] == str(user.id)]
    assert daves and all(
        i["actor_username"] == "dave" and i["actor_removed"] is False for i in daves
    )


def _hold_at_the_lock(monkeypatch: pytest.MonkeyPatch) -> list[str]:
    """Both requests, signed in and past `current_user`, wait for each other just before the
    lock, so they really race for it. Returns what each one's lock did: "locked", or
    "refused" when the actor was no longer one of the household's signed-in people."""
    barrier = asyncio.Barrier(2)
    seen: list[str] = []
    lock = people._lock_people

    async def held(session: Any, actor: User) -> Any:
        async with asyncio.timeout(10):
            await barrier.wait()
        try:
            found = await lock(session, actor)
        except Unauthorized:
            seen.append("refused")
            raise
        seen.append("locked")
        return found

    monkeypatch.setattr(people, "_lock_people", held)
    return seen


async def _finished(app: FastAPI) -> list[str]:
    async with app.state.session_factory() as s:
        return sorted(
            u.username for u in (await s.execute(select(User))).scalars() if u.sign_in_finished
        )


async def test_two_people_removing_each_other_at_once_leave_one(
    app: FastAPI,
    client: httpx.AsyncClient,
    csrf: dict[str, str],
    user: User,
    household: Household,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    sam = await _sam(app, household)
    seen = _hold_at_the_lock(monkeypatch)
    async with _client(app) as sams:
        sam_csrf = {"X-CSRF-Token": await sign_in(app, sams, sam.id)}
        results = await asyncio.gather(
            _remove(client, csrf, sam.id), _remove(sams, sam_csrf, user.id)
        )
    statuses = sorted(r.status_code for r in results)
    assert statuses == [204, 401], [r.text for r in results]
    # The loser's session was still there when it reached the lock: its 401 is the lock's.
    assert sorted(seen) == ["locked", "refused"]
    assert await _user_count(app) == 1
    assert len(await _audits(app, "user.removed")) == 1


async def test_two_people_resetting_each_other_at_once_leave_one_signed_in(
    app: FastAPI,
    client: httpx.AsyncClient,
    csrf: dict[str, str],
    user: User,
    household: Household,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    sam = await _sam(app, household)
    seen = _hold_at_the_lock(monkeypatch)
    async with _client(app) as sams:
        sam_csrf = {"X-CSRF-Token": await sign_in(app, sams, sam.id)}
        results = await asyncio.gather(
            _reset(client, csrf, sam.id), _reset(sams, sam_csrf, user.id)
        )
    statuses = sorted(r.status_code for r in results)
    assert statuses == [200, 401], [r.text for r in results]
    assert sorted(seen) == ["locked", "refused"]
    assert len(await _finished(app)) == 1
    assert len(await _audits(app, "user.sign_in_reset")) == 1


async def test_a_reset_and_a_removal_at_once_never_leave_the_household_locked_out(
    app: FastAPI,
    client: httpx.AsyncClient,
    csrf: dict[str, str],
    user: User,
    household: Household,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Sam resets dave while dave removes sam: whichever lands first, the other is refused,
    so someone who can still sign in is left."""
    sam = await _sam(app, household)
    seen = _hold_at_the_lock(monkeypatch)
    async with _client(app) as sams:
        sam_csrf = {"X-CSRF-Token": await sign_in(app, sams, sam.id)}
        results = await asyncio.gather(
            _remove(client, csrf, sam.id), _reset(sams, sam_csrf, user.id)
        )
    statuses = sorted(r.status_code for r in results)
    assert statuses in ([200, 401], [204, 401]), [r.text for r in results]
    assert sorted(seen) == ["locked", "refused"]
    finished = await _finished(app)
    assert finished in (["dave"], ["sam"])
    if finished == ["dave"]:
        assert await _user_count(app) == 1


async def test_writes_without_csrf_are_refused(
    app: FastAPI, client: httpx.AsyncClient, csrf: dict[str, str], household: Household
) -> None:
    sam = await _sam(app, household)
    body = {"password": PASSWORD}
    for r in (
        await client.post("/api/v1/auth/people", json={"username": "alex", **body}),
        await client.post(f"/api/v1/auth/people/{sam.id}/reset", json=body),
        await client.post(f"/api/v1/auth/people/{sam.id}/remove", json=body),
    ):
        assert r.status_code == 403, r.text
    assert await _user_count(app) == 2
    assert (await _row(app, sam.id)).totp_enabled is True


async def test_a_limited_session_can_not_list_or_change_people(
    app: FastAPI, client: httpx.AsyncClient, user_without_2fa: User, household: Household
) -> None:
    sam = await _sam(app, household)
    headers = {"X-CSRF-Token": await sign_in(app, client, user_without_2fa.id)}
    for r in (
        await client.get("/api/v1/household/people"),
        await _add(client, headers, "alex"),
        await _reset(client, headers, sam.id),
        await _remove(client, headers, sam.id),
    ):
        assert r.status_code == 403 and _problem(r) == "sign-in-unfinished", r.text


async def test_a_signed_out_browser_can_not_list_people(client: httpx.AsyncClient) -> None:
    assert (await client.get("/api/v1/household/people")).status_code == 401


async def test_the_audit_log_names_everyone(
    app: FastAPI, client: httpx.AsyncClient, csrf: dict[str, str], household: Household
) -> None:
    sam = await _sam(app, household)
    async with _client(app) as sams:
        assert (await login(app, sams, sam.id)).status_code == 200
    async with app.state.session_factory() as s:
        # Someone gone without a removal on record (the host's reset-account, say), and the
        # system itself.
        ghost = uuid.uuid4()
        s.add(AuditLog(actor_user_id=ghost, action="x.ghost", target_type="t", metadata_={}))
        s.add(AuditLog(actor_user_id=None, action="x.system", target_type="t", metadata_={}))
        await s.commit()

    items = (await client.get("/api/v1/audit?limit=500")).json()["items"]
    by_action = {i["action"]: i for i in items}
    assert by_action["x.ghost"]["actor_username"] is None
    assert by_action["x.ghost"]["actor_removed"] is True
    assert by_action["x.system"]["actor_username"] is None
    assert by_action["x.system"]["actor_removed"] is False
    sams = [i for i in items if i["actor_user_id"] == str(sam.id)]
    assert sams and all(i["actor_username"] == "sam" and not i["actor_removed"] for i in sams)


async def test_someone_removed_while_their_request_waited_can_not_act(
    app: FastAPI, user: User, household: Household
) -> None:
    """Each write locks the household's people and checks the actor is still one of them."""
    sam = await _sam(app, household)
    async with app.state.session_factory() as s:
        await s.delete(await s.get(User, sam.id))
        await s.commit()
    # Sam as their request loaded them, before the removal landed.
    actor = User(
        id=sam.id, household_id=sam.household_id, username="sam", password_hash=sam.password_hash
    )
    for write in (
        lambda s: people.add_person(s, actor, PASSWORD, "alex", session_id=uuid.uuid4()),
        lambda s: people.reset_sign_in(s, actor, PASSWORD, user.id, session_id=uuid.uuid4()),
        lambda s: people.remove_person(s, actor, PASSWORD, user.id, session_id=uuid.uuid4()),
    ):
        async with app.state.session_factory() as s:
            with pytest.raises(Unauthorized):
                await write(s)
    assert await _user_count(app) == 1
    assert (await _row(app, user.id)).totp_enabled is True


async def test_someone_reset_while_their_request_waited_can_not_act(
    app: FastAPI, user: User, household: Household
) -> None:
    """The actor's row is read again under the lock: a reset since (new hash, temporary
    password, 2FA off) means they are no longer signed in, whatever they loaded before."""
    sam = await _sam(app, household)
    # Sam as their request loaded them, before dave's reset of them landed.
    actor = User(
        id=sam.id, household_id=sam.household_id, username="sam", password_hash=sam.password_hash
    )
    async with app.state.session_factory() as s:
        me = await s.get(User, user.id)
        assert me is not None
        await create_session(s, me, None, None, app.state.settings, app.state.data_keys)
        await s.commit()
        mine = (await s.execute(select(Session.id).where(Session.user_id == me.id))).scalar_one()
        await people.reset_sign_in(s, me, PASSWORD, sam.id, session_id=mine)
        await s.commit()
    before = await _row(app, sam.id)
    for write in (
        lambda s: people.add_person(s, actor, PASSWORD, "alex", session_id=uuid.uuid4()),
        lambda s: people.reset_sign_in(s, actor, PASSWORD, user.id, session_id=uuid.uuid4()),
        lambda s: people.remove_person(s, actor, PASSWORD, user.id, session_id=uuid.uuid4()),
    ):
        async with app.state.session_factory() as s:
            with pytest.raises(Unauthorized):
                await write(s)
    assert await _user_count(app) == 2
    assert (await _row(app, user.id)).sign_in_finished is True
    assert (await _row(app, sam.id)).password_hash == before.password_hash
    assert len(await _audits(app, "user.sign_in_reset")) == 1
    assert await _audits(app, "user.added") == []
