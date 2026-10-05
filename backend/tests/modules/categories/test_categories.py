import httpx


async def _csrf(c: httpx.AsyncClient) -> dict[str, str]:
    return {"X-CSRF-Token": (await c.get("/api/v1/auth/session")).json()["csrf_token"]}


async def test_seed_then_crud_and_reorder(logged_in: httpx.AsyncClient) -> None:
    h = await _csrf(logged_in)
    r = await logged_in.post("/api/v1/categories/seed", headers=h)
    assert r.status_code == 200
    cats = r.json()
    names = [c["name"] for c in cats]
    assert names[0] == "Rent" and "Electricity" in names and "Salary" in names
    assert next(c for c in cats if c["name"] == "Electricity")["is_utility"] is True
    assert next(c for c in cats if c["name"] == "Salary")["kind"] == "income"
    # seeding again is a no-op
    assert len((await logged_in.post("/api/v1/categories/seed", headers=h)).json()) == len(cats)

    r = await logged_in.post(
        "/api/v1/categories",
        headers=h,
        json={"name": "Pets", "emoji": "🐶", "kind": "expense", "is_utility": False},
    )
    assert r.status_code == 201 and r.json()["sort_order"] == len(cats)
    dup = await logged_in.post(
        "/api/v1/categories",
        headers=h,
        json={"name": "pets", "emoji": "🐱", "kind": "expense", "is_utility": False},
    )
    assert dup.status_code == 409

    pets = r.json()["id"]
    r = await logged_in.patch(
        f"/api/v1/categories/{pets}", headers=h, json={"emoji": "🐕", "name": "Dogs"}
    )
    assert r.json()["emoji"] == "🐕" and r.json()["name"] == "Dogs"

    ids = [c["id"] for c in (await logged_in.get("/api/v1/categories")).json()]
    ids.insert(0, ids.pop())  # move Dogs first
    assert (
        await logged_in.put("/api/v1/categories/order", headers=h, json={"ids": ids})
    ).status_code == 204
    assert (await logged_in.get("/api/v1/categories")).json()[0]["name"] == "Dogs"

    assert (await logged_in.delete(f"/api/v1/categories/{pets}", headers=h)).status_code == 204
    assert all(c["id"] != pets for c in (await logged_in.get("/api/v1/categories")).json())
    assert any(
        c["id"] == pets
        for c in (await logged_in.get("/api/v1/categories?include_archived=true")).json()
    )


async def test_invalid_emoji_rejected(logged_in: httpx.AsyncClient) -> None:
    h = await _csrf(logged_in)
    r = await logged_in.post(
        "/api/v1/categories",
        headers=h,
        json={"name": "X", "emoji": "not-an-emoji", "kind": "expense", "is_utility": False},
    )
    assert r.status_code == 422


async def test_archived_name_conflict_points_at_restore(logged_in: httpx.AsyncClient) -> None:
    h = await _csrf(logged_in)
    ids = {}
    for name, emoji in (("Food", "🍽️"), ("Rent", "🏠"), ("Taxes", "🧾")):
        r = await logged_in.post(
            "/api/v1/categories",
            headers=h,
            json={"name": name, "emoji": emoji, "kind": "expense", "is_utility": False},
        )
        ids[name] = r.json()["id"]
    rent = ids["Rent"]
    assert (await logged_in.delete(f"/api/v1/categories/{rent}", headers=h)).status_code == 204

    dup = await logged_in.post(
        "/api/v1/categories",
        headers=h,
        json={"name": "rent", "emoji": "🏠", "kind": "expense", "is_utility": False},
    )
    assert dup.status_code == 409
    assert dup.json()["detail"] == "A category named 'Rent' is archived; restore it instead"

    r = await logged_in.post(f"/api/v1/categories/{rent}/restore", headers=h)
    assert r.status_code == 200
    assert r.json()["archived_at"] is None
    # Back in the middle, where it was archived from, with the neighbours renumbered around it.
    active = (await logged_in.get("/api/v1/categories")).json()
    assert [c["name"] for c in active] == ["Food", "Rent", "Taxes"]
    assert [c["sort_order"] for c in active] == [0, 1, 2]
    # restoring an active category is a no-op, not an error
    again = await logged_in.post(f"/api/v1/categories/{rent}/restore", headers=h)
    assert again.status_code == 200


async def test_restore_unknown_category_is_404(logged_in: httpx.AsyncClient) -> None:
    h = await _csrf(logged_in)
    r = await logged_in.post(
        "/api/v1/categories/00000000-0000-7000-8000-000000000000/restore", headers=h
    )
    assert r.status_code == 404


async def test_an_unused_category_can_be_deleted_and_a_used_one_cannot(
    app: object, household: object, logged_in: httpx.AsyncClient
) -> None:
    import uuid
    from datetime import date

    from finpanel.modules.banking.models import BankTransaction
    from tests.modules.expenses.conftest import add_tx, bank_account, committed

    h = await _csrf(logged_in)
    make = lambda name: logged_in.post(  # noqa: E731
        "/api/v1/categories",
        headers=h,
        json={"name": name, "emoji": "🏷️", "kind": "expense", "is_utility": False},
    )
    unused = (await make("Unused")).json()["id"]
    used = (await make("Used")).json()["id"]
    async with committed(app) as s:  # type: ignore[arg-type]
        account = await bank_account(household, s)  # type: ignore[arg-type]
        row: BankTransaction = await add_tx(s, account, "-5.00", date(2026, 9, 1))
        row.classification, row.category_id, row.triage_source = (
            "categorised",
            uuid.UUID(used),
            "manual",
        )
    listed = {c["name"]: c for c in (await logged_in.get("/api/v1/categories")).json()}
    # The list says which can go: nothing points at Unused, a transaction points at Used.
    assert (listed["Unused"]["in_use"], listed["Used"]["in_use"]) == (False, True)
    r = await logged_in.delete(f"/api/v1/categories/{used}/permanent", headers=h)
    assert r.status_code == 409
    assert "archive" in r.json()["detail"].lower()
    r = await logged_in.delete(f"/api/v1/categories/{unused}/permanent", headers=h)
    assert r.status_code == 204
    names = [c["name"] for c in (await logged_in.get("/api/v1/categories")).json()]
    assert "Unused" not in names and "Used" in names
