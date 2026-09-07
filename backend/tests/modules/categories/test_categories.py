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
