"""Fleets CRUD (DL-12) on SQLite + fakeredis, no Docker."""

import uuid
from pathlib import Path
from typing import Any

import pytest
from api_settings import make_settings
from test_auth import client
from vtc_api.app import create_app
from vtc_api.fleets import parse_mmsis

URL = "/api/v1/fleets"


@pytest.fixture
def settings(tmp_path: Path) -> Any:
    return make_settings(
        app_profile="local",
        auth_mode="none",
        database_url=f"sqlite+aiosqlite:///{(tmp_path / 'vtc.db').as_posix()}",
        redis_url=f"fakeredis://{uuid.uuid4().hex}",
    )


def test_mmsis_parse_from_commas_spaces_newlines_deduped() -> None:
    assert parse_mmsis("123456789, 987654321\n123456789  111222333,\n") == [
        "123456789",
        "987654321",
        "111222333",
    ]
    assert parse_mmsis(["123456789", " 123456789 "]) == ["123456789"]
    assert parse_mmsis("") == []
    for bad in ("12345678", "1234567890", "12345678a", "abc"):
        with pytest.raises(ValueError):
            parse_mmsis(bad)
    with pytest.raises(ValueError):
        parse_mmsis([str(100_000_000 + i) for i in range(2001)])


async def test_crud_duplicate_name_and_audit(settings: Any) -> None:
    async with client(create_app(settings)) as c:
        assert (await c.get(URL)).json() == {"items": []}
        r = await c.post(URL, json={"name": "Alpha", "mmsis": "242424242 242424243\n242424242"})
        assert r.status_code == 201 and r.json()["mmsis"] == ["242424242", "242424243"]
        fid = r.json()["id"]
        r = await c.post(URL, json={"name": "Alpha", "mmsis": ""})
        assert r.status_code == 409
        beta = (await c.post(URL, json={"name": "Beta", "mmsis": ["242424243"]})).json()
        # Rename onto an existing name: 409 (IntegrityError path), not 500.
        r = await c.put(f"{URL}/{beta['id']}", json={"name": "Alpha", "mmsis": []})
        assert r.status_code == 409
        r = await c.put(f"{URL}/{fid}", json={"name": "Alpha", "mmsis": "111222333"})
        assert r.status_code == 200 and r.json()["mmsis"] == ["111222333"]
        names = [i["name"] for i in (await c.get(URL)).json()["items"]]
        assert names == ["Alpha", "Beta"]
        gone = uuid.uuid4()
        assert (await c.put(f"{URL}/{gone}", json={"name": "X", "mmsis": []})).status_code == 404
        assert (await c.delete(f"{URL}/{gone}")).status_code == 404
        assert (await c.delete(f"{URL}/{fid}")).status_code == 204
        assert [i["name"] for i in (await c.get(URL)).json()["items"]] == ["Beta"]
        actions = [a["action"] for a in (await c.get("/api/v1/audit")).json()["items"]]
    assert {"fleet_created", "fleet_updated", "fleet_deleted"} <= set(actions)


@pytest.mark.parametrize(
    "body",
    [
        {"name": "", "mmsis": []},
        {"name": "x" * 61, "mmsis": []},
        {"name": "ok", "mmsis": "12345"},
        {"name": "ok", "mmsis": 5},
    ],
)
async def test_validation(settings: Any, body: dict[str, Any]) -> None:
    async with client(create_app(settings)) as c:
        assert (await c.post(URL, json=body)).status_code == 422


def geofence(mode: str, values: list[str], name: str = "Zone") -> dict[str, Any]:
    return {
        "name": name,
        "geometry": {"kind": "circle", "center": [10, 100], "radiusNm": 5},
        "ruleType": "entry_exit",
        "targetMode": mode,
        "targetValues": values,
        "severity": "info",
        "color": "#112233",
    }


async def test_geofence_targets_are_validated_and_in_use_targets_cannot_be_deleted(
    settings: Any,
) -> None:
    gf = "/api/v1/geofences"
    async with client(create_app(settings)) as c:
        fid = (await c.post(URL, json={"name": "A", "mmsis": []})).json()["id"]
        vt = (await c.get("/api/v1/vessel-types")).json()["items"][0]["id"]
        for mode, bad in (
            ("by_group", [str(uuid.uuid4())]),
            ("by_group", ["Third-Party Transit"]),
            ("by_group", []),
            ("by_type", [fid]),  # a fleet id is no vessel type id
            ("by_asset_list", ["12345"]),
        ):
            assert (await c.post(gf, json=geofence(mode, bad))).status_code == 422, (mode, bad)
        ok = await c.post(gf, json=geofence("by_group", [fid.upper()], "Fleet zone"))
        assert ok.status_code == 201
        assert ok.json()["targetValues"] == [fid]  # stored canonical, so the 409 below holds
        dup = await c.post(gf, json=geofence("by_group", [fid, fid.replace("-", "")], "Dup"))
        assert dup.status_code == 201 and dup.json()["targetValues"] == [fid]
        assert (await c.delete(f"{gf}/{dup.json()['id']}")).status_code == 204
        assert (await c.post(gf, json=geofence("by_type", [vt], "Type zone"))).status_code == 201
        assert (await c.post(gf, json=geofence("by_asset_list", ["123456789"]))).status_code == 201
        r = await c.delete(f"{URL}/{fid}")
        assert r.status_code == 409 and "Fleet zone" in r.json()["error"]["message"]
        r = await c.delete(f"/api/v1/vessel-types/{vt}")
        assert r.status_code == 409 and "Type zone" in r.json()["error"]["message"]
        assert (await c.post("/api/v1/vessel-types/reset")).status_code == 409
        assert (await c.delete(f"{gf}/{ok.json()['id']}")).status_code == 204
        assert (await c.delete(f"{URL}/{fid}")).status_code == 204
