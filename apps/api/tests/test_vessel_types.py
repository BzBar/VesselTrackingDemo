"""Vessel type rules CRUD (DL-09) on SQLite + fakeredis, no Docker."""

import uuid
from pathlib import Path
from typing import Any

import pytest
from api_settings import make_settings
from test_auth import client
from vtc_api.app import create_app
from vtc_api.vessel_types import normalise

URL = "/api/v1/vessel-types"
BODY = {"name": "Test", "ranges": "31-32, 52", "colour": "#112233", "symbol": "rig"}
DEFAULTS = {
    "Fishing": [[30, 30]],
    "Tug/Towing": [[31, 32], [52, 52]],
    "Special craft": [[33, 35], [50, 51], [53, 59]],
    "Pleasure/Sailing": [[36, 37]],
    "High-speed": [[40, 49]],
    "Passenger": [[60, 69]],
    "Cargo": [[70, 79]],
    "Tanker": [[80, 89]],
    "Other": [[20, 29], [38, 39], [90, 99]],
    "Unknown": [[0, 19]],
}


@pytest.fixture
def settings(tmp_path: Path) -> Any:
    return make_settings(
        app_profile="local",
        auth_mode="none",
        database_url=f"sqlite+aiosqlite:///{(tmp_path / 'vtc.db').as_posix()}",
        redis_url=f"fakeredis://{uuid.uuid4().hex}",
    )


def test_ranges_parse_and_normalise() -> None:
    assert normalise("31-32, 52") == [[31, 32], [52, 52]]
    assert normalise("52,31-32 , 32-34") == [[31, 34], [52, 52]]
    assert normalise([[5, 5], [0, 3]]) == [[0, 3], [5, 5]]
    for bad in ("", "x", "5-", "100", "9-3", "1-2-3", [[1]], [[1, 100]], []):
        with pytest.raises(ValueError):
            normalise(bad)


async def test_seeded_with_the_ten_defaults_all_ship(settings: Any) -> None:
    async with client(create_app(settings)) as c:
        items = (await c.get(URL)).json()["items"]
    assert {i["name"]: i["ranges"] for i in items} == DEFAULTS
    assert [i["name"] for i in items][0] == "Fishing" and items[-1]["name"] == "Unknown"
    assert {i["symbol"] for i in items} == {"ship"}


async def test_crud_overlap_reset_audited(settings: Any) -> None:
    async with client(create_app(settings)) as c:
        items = (await c.get(URL)).json()["items"]
        by = {i["name"]: i["id"] for i in items}
        # Overlap with Tug/Towing (31-32): refused, the body names the clashing row.
        r = await c.post(URL, json=BODY)
        assert r.status_code == 409 and "Tug/Towing" in r.text
        assert (await c.delete(f"{URL}/{by['Tug/Towing']}")).status_code == 204
        r = await c.post(URL, json=BODY)
        assert r.status_code == 201 and r.json()["ranges"] == [[31, 32], [52, 52]]
        new = r.json()
        assert new["symbol"] == "rig" and (await c.get(URL)).json()["items"][-1]["id"] == new["id"]
        # An edit may keep its own ranges but not take another rule's.
        r = await c.put(f"{URL}/{new['id']}", json={**BODY, "colour": "#AABBCC"})
        assert r.status_code == 200 and r.json()["colour"] == "#AABBCC"
        r = await c.put(f"{URL}/{new['id']}", json={**BODY, "ranges": "52, 70"})
        assert r.status_code == 409 and "Cargo" in r.text
        r = await c.put(
            f"{URL}/{by['Cargo']}", json={**BODY, "name": "Cargo", "ranges": [[70, 79]]}
        )
        assert r.status_code == 200 and r.json()["symbol"] == "rig"
        gone = uuid.uuid4()
        assert (await c.put(f"{URL}/{gone}", json=BODY)).status_code == 404
        assert (await c.delete(f"{URL}/{gone}")).status_code == 404
        reset = (await c.post(f"{URL}/reset")).json()["items"]
        assert {i["name"]: i["ranges"] for i in reset} == DEFAULTS
        actions = [a["action"] for a in (await c.get("/api/v1/audit")).json()["items"]]
    assert {"vessel_type_created", "vessel_type_updated", "vessel_type_deleted",
            "vessel_types_reset"} <= set(actions)  # fmt: skip


@pytest.mark.parametrize(
    "patch",
    [
        {"colour": "red"}, {"colour": "#12345"}, {"colour": "#12345G"}, {"symbol": "arrow"},
        {"name": ""}, {"name": "x" * 61}, {"ranges": "100"}, {"ranges": "9-3"}, {"ranges": ""},
        {"ranges": [[1, 2, 3]]}, {"ranges": "a-b"},
    ],
)  # fmt: skip
async def test_validation(settings: Any, patch: dict[str, Any]) -> None:
    async with client(create_app(settings)) as c:
        target = (await c.get(URL)).json()["items"][0]["id"]
        assert (await c.post(URL, json={**BODY, "ranges": "1", **patch})).status_code == 422
        assert (await c.put(f"{URL}/{target}", json={**BODY, **patch})).status_code == 422


def test_migration_0010_freezes_its_seed() -> None:
    src = Path(__file__).parents[1] / "src/vtc_api/db/migrations/versions/0010_vessel_type_rules.py"
    text = src.read_text()
    assert not [ln for ln in text.splitlines() if ln.startswith(("from vtc_api", "import vtc_api"))]
    ns: dict[str, Any] = {}
    exec(compile(text, str(src), "exec"), ns)  # noqa: S102  # revision file, no side effects
    assert {n: r for n, r, _ in ns["SEED"]} == DEFAULTS and ns["down_revision"] == "0009"
