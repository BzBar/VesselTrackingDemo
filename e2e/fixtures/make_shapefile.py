"""Writes e2e/fixtures/zone.zip: one WGS84 polygon in the Gulf of Thailand (own data).

uv run python e2e/fixtures/make_shapefile.py
"""

import io
import zipfile
from pathlib import Path

import shapefile

WGS84_PRJ = (
    'GEOGCS["GCS_WGS_1984",DATUM["D_WGS_1984",SPHEROID["WGS_1984",6378137.0,298.257223563]],'
    'PRIMEM["Greenwich",0.0],UNIT["Degree",0.0174532925199433]]'
)
RING = [(101.0, 9.0), (101.4, 9.0), (101.4, 9.3), (101.0, 9.3), (101.0, 9.0)]  # lon, lat


def build() -> bytes:
    shp, shx, dbf = io.BytesIO(), io.BytesIO(), io.BytesIO()
    with shapefile.Writer(shp=shp, shx=shx, dbf=dbf, shapeType=shapefile.POLYGON) as w:
        w.field("NAME", "C", size=40)
        w.poly([list(reversed(RING))])  # clockwise outer ring (shapefile spec)
        w.record("E2E zone")
    out = io.BytesIO()
    with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as z:
        for ext, data in (("shp", shp), ("shx", shx), ("dbf", dbf), ("prj", WGS84_PRJ)):
            raw = data.encode() if isinstance(data, str) else data.getvalue()
            # Fixed timestamp: same bytes on every run.
            z.writestr(zipfile.ZipInfo(f"zone.{ext}", (2026, 1, 1, 0, 0, 0)), raw)
    return out.getvalue()


if __name__ == "__main__":
    Path(__file__).with_name("zone.zip").write_bytes(build())
