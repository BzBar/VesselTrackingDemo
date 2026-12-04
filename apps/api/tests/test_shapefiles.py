"""Shapefile .zip reader (T-109): web parser naming rules, reprojection, archive safety.

The repo has no sample .shp file: `corridor_zip` rebuilds the web app's sample Gulf of Thailand
corridor (shapefileParser.ts buildSampleGulfCorridorShpFile) with pyshp. No Docker needed.
"""

import io
import time
import zipfile
from collections.abc import Mapping
from typing import Any

import pytest
import shapefile
from pyproj import CRS, Transformer
from vtc_api.shapefiles import (
    MAX_FEATURES,
    MAX_RINGS,
    MAX_TOTAL_POINTS,
    MAX_VERTICES,
    ShapefileError,
    read_zones,
)

# Same two polygons as the web sample (lon, lat).
CORRIDOR = [
    [(101.02, 8.95), (101.36, 8.95), (101.42, 9.24), (101.08, 9.24), (101.02, 8.95)],
    [(101.85, 7.82), (102.22, 7.82), (102.25, 8.15), (101.88, 8.15), (101.85, 7.82)],
]
WGS84_PRJ = CRS.from_epsg(4326).to_wkt("WKT1_ESRI")
UTM47N = CRS.from_epsg(32647)


def shapefile_parts(polygons: list[list[Any]], names: list[str] | None) -> dict[str, bytes]:
    """One record per polygon (a list of parts); a NAME field when names are given."""
    shp, shx, dbf = io.BytesIO(), io.BytesIO(), io.BytesIO()
    w = shapefile.Writer(shp=shp, shx=shx, dbf=dbf, shapeType=shapefile.POLYGON)
    w.field("NAME", "C")  # type: ignore[arg-type]  # pyshp 3 decorator typing
    for i, parts in enumerate(polygons):
        w.poly(parts)
        w.record(names[i] if names else "")
    w.close()
    files = {"x.shp": shp.getvalue(), "x.shx": shx.getvalue()}
    return files | ({"x.dbf": dbf.getvalue()} if names is not None else {})


def zipped(files: Mapping[str, bytes | str]) -> bytes:
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
        for name, data in files.items():
            z.writestr(name, data)
    return buf.getvalue()


def corridor_zip(**extra: Any) -> bytes:
    parts = shapefile_parts([[CORRIDOR[0]], [CORRIDOR[1]]], ["Pipeline A", ""])
    return zipped({**parts, "x.prj": WGS84_PRJ, **extra})


def test_corridor_matches_web_conversion() -> None:
    zones = read_zones(corridor_zip(), "gulf_corridor", "#06B6D4")
    assert [z["name"] for z in zones] == ["Pipeline A", "gulf_corridor #2"]
    first = zones[0]
    assert first["description"] == 'Promoted from WGS84 shapefile "gulf_corridor"'
    assert (first["source"], first["rule_type"], first["target_mode"]) == (
        "shapefile",
        "entry_exit",
        "all",
    )
    assert (first["severity"], first["enabled"], first["color"]) == ("warning", True, "#06B6D4")
    [ring] = first["geometry"]["rings"]
    assert ring[0] == pytest.approx((8.95, 101.02)) and ring[0] == ring[-1]  # [lat, lon]


def test_multipolygon_parts_are_numbered_and_no_dbf_uses_layer_name() -> None:
    square = [(1.0, 1.0), (1.0, 2.0), (2.0, 2.0), (2.0, 1.0), (1.0, 1.0)]
    far = [(5.0, 5.0), (5.0, 6.0), (6.0, 6.0), (6.0, 5.0), (5.0, 5.0)]
    zones = read_zones(zipped(shapefile_parts([[square, far]], None)), "L", "#000000")
    assert [z["name"] for z in zones] == ["L #1 (1)", "L #1 (2)"]


def test_projected_prj_is_reprojected_to_wgs84() -> None:
    to_utm = Transformer.from_crs(4326, UTM47N, always_xy=True)
    utm = [to_utm.transform(lon, lat) for lon, lat in CORRIDOR[0]]
    files = shapefile_parts([[utm]], ["U"]) | {"x.prj": UTM47N.to_wkt("WKT1_ESRI")}
    [zone] = read_zones(zipped(files), "utm", "#000000")
    lat, lon = zone["geometry"]["rings"][0][1]
    assert (lat, lon) == (pytest.approx(8.95, abs=1e-6), pytest.approx(101.36, abs=1e-6))


@pytest.mark.parametrize(
    ("archive", "message"),
    [
        (corridor_zip(**{"../evil.shp": b""}), "unsafe path"),
        (corridor_zip(**{"/abs/x.dbf": b""}), "unsafe path"),
        (corridor_zip(**{"readme.txt": "hi"}), "only .shp"),
        (corridor_zip(**{"y.shp": b""}), "exactly one"),
        (zipped({"x.dbf": b""}), "no .shp"),
        (zipped({"x.shp": b"\0" * (11 * 1024 * 1024)}), "too large"),  # zip bomb: ~10 KB zipped
        (b"not a zip", "Unreadable"),
        (zipped({"x.shp": b"garbage"}), "Unreadable"),
        (zipped({"x.shp": b"", "x.prj": "not a crs"}), "Unreadable"),
    ],
    ids=["slip", "absolute", "foreign", "two-shp", "no-shp", "bomb", "not-zip", "bad-shp", "prj"],
)
def test_unsafe_or_broken_archives_are_refused(archive: bytes, message: str) -> None:
    with pytest.raises(ShapefileError, match=message):
        read_zones(archive, "L", "#000000")


def test_bomb_archive_is_small() -> None:
    assert len(zipped({"x.shp": b"\0" * (11 * 1024 * 1024)})) < 64 * 1024


def test_feature_cap_and_no_polygons() -> None:
    square = [(1.0, 1.0), (1.0, 2.0), (2.0, 2.0), (2.0, 1.0), (1.0, 1.0)]
    many = zipped(shapefile_parts([[square]] * (MAX_FEATURES + 1), None))
    with pytest.raises(ShapefileError, match="more than 500"):
        read_zones(many, "L", "#000000")
    shp, shx = io.BytesIO(), io.BytesIO()
    w = shapefile.Writer(shp=shp, shx=shx, shapeType=shapefile.POINT)
    w.point(1, 1)
    w.close()
    with pytest.raises(ShapefileError, match="no polygons"):
        read_zones(zipped({"p.shp": shp.getvalue()}), "L", "#000000")


def ring(n: int, x0: float = 0.0) -> list[tuple[float, float]]:
    """Closed ring of n points (n - 1 distinct)."""
    pts = [(x0 + i * 1e-6, (i % 2) * 1e-6) for i in range(n - 1)]
    return [*pts, pts[0]]


@pytest.mark.parametrize(
    ("polygons", "message"),
    [
        ([[ring(MAX_VERTICES + 1)]], "vertices"),
        ([[ring(4, x0=i) for i in range(MAX_RINGS + 1)]], "rings"),
        ([[ring(MAX_VERTICES)]] * (MAX_TOTAL_POINTS // MAX_VERTICES + 1), "Shapefile has more"),
    ],
    ids=["points-per-shape", "rings-per-shape", "total-points"],
)
def test_heavy_shapes_are_refused_before_ring_sorting(
    polygons: list[list[Any]], message: str
) -> None:
    archive = zipped(shapefile_parts(polygons, None))
    start = time.perf_counter()
    with pytest.raises(ShapefileError, match=message):
        read_zones(archive, "L", "#000000")
    assert time.perf_counter() - start < 0.5
