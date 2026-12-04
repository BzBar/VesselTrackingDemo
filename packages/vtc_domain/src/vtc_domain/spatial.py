"""Port of apps/web/src/utils/spatialMath.ts. Same formulas, same spherical earth, no I/O."""

import math
from typing import Literal

from pydantic import BaseModel

from vtc_domain._js import js_round, js_to_fixed
from vtc_domain.models import CircleGeometry, LatLon, PolygonGeometry, WindGridPayload

EARTH_RADIUS_KM = 6371.0088
KM_PER_NAUTICAL_MILE = 1.852
CoordFormat = Literal["dd", "dm", "dms"]


def haversine_distance_km(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    d_lat = math.radians(lat2 - lat1)
    d_lon = math.radians(lon2 - lon1)
    a = (
        math.sin(d_lat / 2) ** 2
        + math.cos(math.radians(lat1)) * math.cos(math.radians(lat2)) * math.sin(d_lon / 2) ** 2
    )
    return EARTH_RADIUS_KM * 2 * math.atan2(math.sqrt(a), math.sqrt(1 - a))


def haversine_distance_nm(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    return haversine_distance_km(lat1, lon1, lat2, lon2) / KM_PER_NAUTICAL_MILE


def compute_bearing_deg(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    phi1 = math.radians(lat1)
    phi2 = math.radians(lat2)
    d_lambda = math.radians(lon2 - lon1)
    y = math.sin(d_lambda) * math.cos(phi2)
    x = math.cos(phi1) * math.sin(phi2) - math.sin(phi1) * math.cos(phi2) * math.cos(d_lambda)
    return math.fmod(math.degrees(math.atan2(y, x)) + 360, 360)


def _point_in_ring(lat: float, lon: float, ring: list[LatLon]) -> bool:
    inside = False
    j = len(ring) - 1
    for i in range(len(ring)):
        yi, xi = ring[i]
        yj, xj = ring[j]
        if (yi > lat) != (yj > lat) and lon < (xj - xi) * (lat - yi) / (yj - yi + 1e-12) + xi:
            inside = not inside
        j = i
    return inside


def is_point_inside_geometry(
    lat: float, lon: float, geometry: PolygonGeometry | CircleGeometry
) -> bool:
    if isinstance(geometry, CircleGeometry):
        return haversine_distance_nm(lat, lon, *geometry.center) <= geometry.radius_nm
    if not geometry.rings or not _point_in_ring(lat, lon, geometry.rings[0]):
        return False
    return not any(_point_in_ring(lat, lon, hole) for hole in geometry.rings[1:])


def get_geometry_center(geometry: PolygonGeometry | CircleGeometry) -> LatLon:
    if isinstance(geometry, CircleGeometry):
        return geometry.center
    ring = geometry.rings[0] if geometry.rings else []
    if not ring:
        return (9.5, 101.3)  # Gulf of Thailand default, as in TS
    return (sum(p[0] for p in ring) / len(ring), sum(p[1] for p in ring) / len(ring))


def move_point_along_bearing(
    lat: float, lon: float, bearing_deg: float, distance_nm: float
) -> LatLon:
    angular = distance_nm * KM_PER_NAUTICAL_MILE / EARTH_RADIUS_KM
    brng = math.radians(bearing_deg)
    lat1 = math.radians(lat)
    lon1 = math.radians(lon)
    lat2 = math.asin(
        math.sin(lat1) * math.cos(angular) + math.cos(lat1) * math.sin(angular) * math.cos(brng)
    )
    lon2 = lon1 + math.atan2(
        math.sin(brng) * math.sin(angular) * math.cos(lat1),
        math.cos(angular) - math.sin(lat1) * math.sin(lat2),
    )
    return (math.degrees(lat2), math.degrees(lon2))


def compute_polygon_area_sq_km(ring: list[LatLon]) -> float:
    n = len(ring)
    if n < 3:
        return 0.0
    area_rad = 0.0
    for i in range(n):
        lat1, lon1 = ring[i]
        lat2, lon2 = ring[(i + 1) % n]
        area_rad += math.radians(lon2 - lon1) * (
            2 + math.sin(math.radians(lat1)) + math.sin(math.radians(lat2))
        )
    return abs(area_rad * EARTH_RADIUS_KM * EARTH_RADIUS_KM / 2)


def _format_single(val: float, pos: str, neg: str, fmt: CoordFormat, pad_deg: int) -> str:
    hem = pos if val >= 0 else neg
    a = abs(val)
    if fmt == "dd":
        return f"{js_to_fixed(a, 4)}°{hem}"
    deg = math.floor(a)
    min_float = (a - deg) * 60
    if fmt == "dm":
        return f"{str(deg).rjust(pad_deg, '0')}°{js_to_fixed(min_float, 3).rjust(6, '0')}'{hem}"
    minutes = math.floor(min_float)
    sec = (min_float - minutes) * 60
    return (
        f"{str(deg).rjust(pad_deg, '0')}°{str(minutes).rjust(2, '0')}'"
        f'{js_to_fixed(sec, 1).rjust(4, "0")}"{hem}'
    )


def format_coordinate(lat: float, lon: float, fmt: CoordFormat = "dd") -> str:
    return f"{_format_single(lat, 'N', 'S', fmt, 2)}  {_format_single(lon, 'E', 'W', fmt, 3)}"


def format_coord_pair(lat: float, lon: float) -> str:
    return format_coordinate(lat, lon, "dd")


class SampledWind(BaseModel):
    u: float  # eastward velocity (kts)
    v: float  # northward velocity (kts)
    speed_kts: float
    dir_deg: float  # meteorological FROM direction (deg)


def sample_wind_at(
    grid: WindGridPayload | None, lat: float, lon: float, altitude_mode: Literal["10m", "80m"]
) -> SampledWind | None:
    """Bilinear wind interpolation; direction is "blowing FROM", flow points to dir + 180."""
    if grid is None or not grid.points:
        return None
    b = grid.bounds
    if lat < b.lat_min or lat > b.lat_max or lon < b.lon_min or lon > b.lon_max:
        return None

    fx = (lon - b.lon_min) / (b.lon_max - b.lon_min) * (grid.cols - 1)
    fy = (lat - b.lat_min) / (b.lat_max - b.lat_min) * (grid.rows - 1)
    c0 = max(0, min(grid.cols - 2, math.floor(fx)))
    r0 = max(0, min(grid.rows - 2, math.floor(fy)))
    tx = fx - c0
    ty = fy - r0

    def vec_at(r: int, c: int) -> LatLon:
        pt = grid.points[r * grid.cols + c]
        spd, d = (
            (pt.speed80m_kts, pt.dir80m_deg)
            if altitude_mode == "80m"
            else (pt.speed10m_kts, pt.dir10m_deg)
        )
        flow = math.radians(math.fmod(d + 180, 360))
        return (spd * math.sin(flow), spd * math.cos(flow))

    weights = ((1 - tx) * (1 - ty), tx * (1 - ty), (1 - tx) * ty, tx * ty)
    vecs = (vec_at(r0, c0), vec_at(r0, c0 + 1), vec_at(r0 + 1, c0), vec_at(r0 + 1, c0 + 1))
    u = sum(w * p[0] for w, p in zip(weights, vecs, strict=True))
    v = sum(w * p[1] for w, p in zip(weights, vecs, strict=True))
    flow_bearing = math.fmod(math.degrees(math.atan2(u, v)) + 360, 360)
    return SampledWind(
        u=u,
        v=v,
        speed_kts=math.hypot(u, v),
        dir_deg=js_round(math.fmod(flow_bearing + 180, 360)),
    )
