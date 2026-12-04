"""Shapefile .zip -> geofence dicts (T-109), matching apps/web shapefileParser.ts
`convertShapefilePolygonsToGeofences`: one zone per Polygon, one per MultiPolygon part
("label (n)"), label from NAME/name/ZONE/Zone_Name or "<layer> #<n>", other geometry skipped.

Unlike the web parser, a projected .prj is reprojected to EPSG:4326 (pyproj) instead of refused;
no .prj means WGS84, as in the web app. Untrusted input: the archive is read in memory, never
extracted; only one .shp/.shx/.dbf/.prj set is accepted and declared unpacked sizes are capped
(zipfile never inflates a member past its declared size, and checks its CRC).
"""

import io
import zipfile
from pathlib import PurePosixPath
from typing import Any

import shapefile
from pyproj import CRS, Transformer

ALLOWED = (".shp", ".shx", ".dbf", ".prj")
MAX_UNZIPPED = 10 * 1024 * 1024
MAX_FEATURES = 500
MAX_VERTICES = 5000  # per geofence (geofences.MAX_VERTICES uses this)
MAX_RINGS = 100  # per shape
MAX_TOTAL_POINTS = 50_000  # per file
LABEL_KEYS = ("NAME", "name", "ZONE", "Zone_Name")
NAME_MAX = 200
Ring = list[tuple[float, float]]


class ShapefileError(ValueError):
    """Message is safe to return to the client."""


def members(data: bytes) -> dict[str, bytes]:
    with zipfile.ZipFile(io.BytesIO(data)) as archive:
        files: dict[str, bytes] = {}
        total = 0
        for info in archive.infolist():
            if info.is_dir():
                continue
            path = PurePosixPath(info.filename.replace("\\", "/"))
            if path.is_absolute() or ".." in path.parts or ":" in info.filename:
                raise ShapefileError("Archive contains an unsafe path")
            ext = path.suffix.lower()
            if ext not in ALLOWED:
                raise ShapefileError("Archive may contain only .shp, .shx, .dbf and .prj files")
            if ext in files:
                raise ShapefileError("Archive must contain exactly one shapefile")
            total += info.file_size
            if total > MAX_UNZIPPED:
                raise ShapefileError("Archive is too large when unpacked (max 10 MB)")
            files[ext] = archive.read(info)
    if ".shp" not in files:
        raise ShapefileError("Archive contains no .shp file")
    return files


def zone(name: str, layer: str, rings: list[Ring], color: str) -> dict[str, Any]:
    return {
        "name": name,
        "description": f'Promoted from WGS84 shapefile "{layer}"',
        "geometry": {"kind": "polygon", "rings": rings},
        "source": "shapefile",
        "rule_type": "entry_exit",
        "target_mode": "all",
        "target_values": [],
        "severity": "warning",
        "enabled": True,
        "color": color,
    }


def read_zones(data: bytes, layer: str, color: str) -> list[dict[str, Any]]:
    """Zones in [lat, lon] (the web shape). Raises ShapefileError."""
    try:
        files = members(data)
        prj = files.get(".prj")
        to_wgs84 = (
            Transformer.from_crs(CRS.from_wkt(prj.decode("utf-8", "replace")), 4326, always_xy=True)
            if prj
            else None
        )
        reader = shapefile.Reader(
            shp=io.BytesIO(files[".shp"]),
            shx=io.BytesIO(files[".shx"]) if ".shx" in files else None,
            dbf=io.BytesIO(files[".dbf"]) if ".dbf" in files else None,
            encodingErrors="replace",
        )
        records = reader.iterRecords() if ".dbf" in files else None

        def lat_lon(ring: Any) -> Ring:
            xs = [p[0] for p in ring]
            ys = [p[1] for p in ring]
            if to_wgs84:
                xs, ys = to_wgs84.transform(xs, ys)
            return [(float(y), float(x)) for x, y in zip(xs, ys, strict=True)]

        zones: list[dict[str, Any]] = []
        total_points = 0
        for index, shape in enumerate(reader.iterShapes()):
            if index >= MAX_FEATURES:
                raise ShapefileError(f"Shapefile has more than {MAX_FEATURES} features")
            record = next(records, None) if records else None
            props = record.as_dict() if record else {}
            # Caps before __geo_interface__: its ring sorting is CPU-heavy on huge shapes.
            if shape and len(shape.points) > MAX_VERTICES:
                raise ShapefileError(f"Shape {index + 1} has more than {MAX_VERTICES} vertices")
            if shape and len(shape.parts) > MAX_RINGS:
                raise ShapefileError(f"Shape {index + 1} has more than {MAX_RINGS} rings")
            total_points += len(shape.points) if shape else 0
            if total_points > MAX_TOTAL_POINTS:
                raise ShapefileError(f"Shapefile has more than {MAX_TOTAL_POINTS} vertices")
            geo: dict[str, Any] = dict(shape.__geo_interface__) if shape and shape.points else {}
            label = next((props[k] for k in LABEL_KEYS if props.get(k)), f"{layer} #{index + 1}")
            label = str(label).strip()[: NAME_MAX - 8] or f"{layer} #{index + 1}"
            if geo.get("type") == "Polygon":
                polygons, names = [geo["coordinates"]], [label]
            elif geo.get("type") == "MultiPolygon":
                polygons = list(geo["coordinates"])
                names = [f"{label} ({n + 1})" for n in range(len(polygons))]
            else:
                continue
            for name, poly in zip(names, polygons, strict=True):
                if poly and len(poly[0]) >= 3:
                    zones.append(zone(name, layer, [lat_lon(r) for r in poly], color))
                if len(zones) > MAX_FEATURES:
                    raise ShapefileError(f"Shapefile has more than {MAX_FEATURES} polygons")
    except ShapefileError:
        raise
    except Exception as exc:  # untrusted binary: any parser failure is a client error
        raise ShapefileError("Unreadable shapefile archive") from exc
    if not zones:
        raise ShapefileError("Shapefile contains no polygons")
    return zones
