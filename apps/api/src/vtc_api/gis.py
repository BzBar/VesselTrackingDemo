"""ArcGIS REST proxies for GIS Admins (SPEC §5.7, §6.2; T-108), ported from legacy/server.ts
`/api/arcgis/probe` and `/api/arcgis/feature`.

The browser sends a service URL only. Internal ArcGIS is reachable when its host:port is on
INTERNAL_ALLOWLIST; every call goes through safe_fetch (`app.state.fetch`). A token, if any, comes
from ARCGIS_TOKENS for that host and is sent as X-Esri-Authorization (gap G5): a URL carrying a
`token` parameter is refused, and no upstream field is passed through unchecked. Only ArcGIS REST
service paths are accepted, so the proxy cannot GET arbitrary pages on an allowlisted host.
"""

import re
from typing import Annotated, Any, Literal

import httpx
from fastapi import APIRouter, Depends, Query, Request
from pydantic import BaseModel, Field, TypeAdapter, ValidationError

from vtc_api.auth import CurrentUser
from vtc_api.net.upstream import Fetch, UpstreamError, fetch_json
from vtc_api.rbac import Permission, require
from vtc_api.settings import Settings

router = APIRouter(prefix="/gis/arcgis", tags=["gis"])
GisAdmin = Annotated[CurrentUser, Depends(require(Permission.GIS_MANAGE))]
Url = Annotated[str, Field(min_length=1, max_length=2048)]

# Checked on the raw (undecoded) path, which is then sent unchanged. Segments are plain names: no
# percent-escapes, `;`, `\` or dot segments, so upstream cannot decode or resolve it elsewhere.
SEG = r"[A-Za-z0-9_][A-Za-z0-9_.-]*"
SERVICE = rf"(/{SEG})?/rest/services(/{SEG})?/{SEG}/(MapServer|FeatureServer)"
SERVICE_PATH = re.compile(rf"{SERVICE}(/\d+)?/?", re.I)
LAYER_PATH = re.compile(rf"{SERVICE}/\d+/?", re.I)
DOT_SEGMENT = re.compile(r"/\.\.?(?=[/?#]|$)")  # httpx would resolve it before we see the path
TIMEOUT_S = 8.0
PROBE_MAX_BYTES = 1024 * 1024
FEATURE_MAX_BYTES = 2 * 1024 * 1024
MAX_POSITIONS = 200_000  # all coordinates of one answer: bounds validation memory
MAX_LAYERS = 20  # legacy
MAX_FEATURES = 500  # legacy resultRecordCount
MAX_PROPERTIES = 100
MAX_KEY, MAX_STRING = 128, 1000
CONTROL = re.compile(r"[\x00-\x1f\x7f-\x9f]+")


def clean(value: object, max_len: int = MAX_STRING) -> str:
    """Upstream text for display: str only, no control characters, bounded."""
    return CONTROL.sub(" ", value)[:max_len].strip() if isinstance(value, str) else ""


# --- Upstream shapes (only what we read; extra keys ignored). ---


class SpatialRef(BaseModel):
    wkid: int | None = None
    latestWkid: int | None = None


Finite = Annotated[float, Field(strict=True, allow_inf_nan=False)]  # no "1" -> 1.0


class Extent(BaseModel):
    xmin: Finite
    ymin: Finite
    xmax: Finite
    ymax: Finite
    spatialReference: SpatialRef | None = None


class LayerRef(BaseModel):
    id: int
    name: str = ""


class ArcgisError(BaseModel):
    code: int | None = None


class ServiceInfo(BaseModel):
    error: ArcgisError | None = None
    mapName: str | None = None
    name: str | None = None
    documentInfo: dict[str, Any] | None = None
    serviceDescription: str | None = None
    description: str | None = None
    capabilities: str | None = None
    tileInfo: dict[str, Any] | None = None
    spatialReference: SpatialRef | None = None
    fullExtent: Extent | None = None
    extent: Extent | None = None
    layers: list[LayerRef] | None = None


Position = Annotated[list[Finite], Field(min_length=2, max_length=4)]
Ring = Annotated[list[Position], Field(min_length=4)]
Line = Annotated[list[Position], Field(min_length=2)]


class Point(BaseModel):
    type: Literal["Point"]
    coordinates: Position


class MultiPoint(BaseModel):
    type: Literal["MultiPoint"]
    coordinates: list[Position]


class LineString(BaseModel):
    type: Literal["LineString"]
    coordinates: Line


class MultiLineString(BaseModel):
    type: Literal["MultiLineString"]
    coordinates: list[Line]


class Polygon(BaseModel):
    type: Literal["Polygon"]
    coordinates: list[Ring]


class MultiPolygon(BaseModel):
    type: Literal["MultiPolygon"]
    coordinates: list[list[Ring]]


Geometry = Annotated[
    Point | MultiPoint | LineString | MultiLineString | Polygon | MultiPolygon,
    Field(discriminator="type"),
]
Scalar = str | int | float | bool | None


class Feature(BaseModel):
    type: Literal["Feature"]
    id: int | str | None = None
    geometry: Geometry | None
    properties: dict[str, Any] | None = None


class FeatureCollection(BaseModel):
    type: Literal["FeatureCollection"]
    features: list[Feature]
    properties: dict[str, Any] | None = None  # ArcGIS: exceededTransferLimit


SERVICE_INFO = TypeAdapter(ServiceInfo)
COLLECTION = TypeAdapter(FeatureCollection)

# --- Responses (legacy field names, so the current UI keeps working). ---


class ProbeBody(BaseModel):
    url: Url


class ProbeOut(BaseModel):
    ok: Literal[True] = True
    serviceName: str
    description: str
    capabilities: str
    tileInfo: bool
    spatialReference: SpatialRef | None
    extent: Extent | None
    layers: list[LayerRef]


class FeatureOut(BaseModel):
    type: Literal["Feature"] = "Feature"
    id: int | str | None
    geometry: Geometry | None
    properties: dict[str, Scalar]


class CollectionOut(BaseModel):
    type: Literal["FeatureCollection"] = "FeatureCollection"
    features: list[FeatureOut]


class FeatureResult(BaseModel):
    ok: Literal[True] = True
    truncated: bool  # more features exist than were returned
    geojson: CollectionOut


def service_url(raw: str, path: re.Pattern[str]) -> httpx.URL:
    """The browser's URL reduced to scheme, host, port and an ArcGIS REST path."""
    invalid = UpstreamError(
        422, "invalid_url", "URL must be an ArcGIS REST MapServer or FeatureServer (layer) URL"
    )
    if DOT_SEGMENT.search(raw.strip()):
        raise invalid
    try:
        url = httpx.URL(raw.strip())
        if any(k.lower() == "token" for k in url.params):
            msg = "ArcGIS tokens are configured on the server, not sent in the URL"
            raise UpstreamError(422, "token_in_url", msg)
        raw_path = url.raw_path.split(b"?", 1)[0].decode("ascii")
        if not path.fullmatch(raw_path):
            raise invalid
        return url.copy_with(path=raw_path.rstrip("/"), query=None, fragment=None)
    except (httpx.InvalidURL, UnicodeDecodeError):
        raise invalid from None


async def arcgis_json(request: Request, url: httpx.URL, max_bytes: int) -> object:
    settings: Settings = request.app.state.settings
    fetch: Fetch = request.app.state.fetch
    host = url.raw_host.decode("ascii").lower().rstrip(".")
    token = settings.arcgis_tokens.get(host)
    if token and url.scheme != "https":
        raise UpstreamError(422, "https_required", "This ArcGIS host has a token: use https")
    headers = {"X-Esri-Authorization": f"Bearer {token.get_secret_value()}"} if token else None
    data = await fetch_json(
        fetch, str(url), headers=headers, max_bytes=max_bytes, total_timeout=TIMEOUT_S
    )
    if isinstance(data, dict) and isinstance(data.get("error"), dict):
        code = data["error"].get("code")  # 498 invalid / 499 required token, ...
        msg = f"ArcGIS error {code}" if isinstance(code, int) else "ArcGIS error"
        raise UpstreamError(502, "arcgis_error", msg)
    return data


def count_positions(data: object) -> int:
    """Coordinate positions in a parsed FeatureCollection (iterative: no recursion limit)."""
    features = data.get("features") if isinstance(data, dict) else None
    stack = [
        f["geometry"].get("coordinates")
        for f in features or []
        if isinstance(f, dict) and isinstance(f.get("geometry"), dict)
    ]
    count = 0
    while stack and count <= MAX_POSITIONS:
        item = stack.pop()
        if isinstance(item, list) and item and not isinstance(item[0], list):
            count += 1
        elif isinstance(item, list):
            stack.extend(item)
    return count


def bad_shape() -> UpstreamError:
    return UpstreamError(502, "bad_upstream_response", "Unexpected ArcGIS response")


@router.post("/probe")
async def probe(body: ProbeBody, request: Request, _: GisAdmin) -> ProbeOut:
    url = service_url(body.url, SERVICE_PATH).copy_with(params={"f": "json"})
    try:
        meta = SERVICE_INFO.validate_python(await arcgis_json(request, url, PROBE_MAX_BYTES))
    except ValidationError:
        raise bad_shape() from None
    title = (meta.documentInfo or {}).get("Title")
    extent = meta.fullExtent or meta.extent
    return ProbeOut(
        serviceName=clean(meta.mapName or meta.name or title, 200) or "ArcGIS Service",
        description=clean(meta.serviceDescription or meta.description),
        capabilities=clean(meta.capabilities, 200),
        tileInfo=meta.tileInfo is not None,
        spatialReference=meta.spatialReference or (extent.spatialReference if extent else None),
        extent=extent,
        layers=[
            LayerRef(id=layer.id, name=clean(layer.name, 200))
            for layer in (meta.layers or [])[:MAX_LAYERS]
        ],
    )


def scalar_props(props: dict[str, Any] | None) -> dict[str, Scalar]:
    """Scalars only (nested values dropped), bounded key count and sizes."""
    out: dict[str, Scalar] = {}
    for key, value in (props or {}).items():
        if len(out) == MAX_PROPERTIES:
            break
        if isinstance(value, str):
            out[key[:MAX_KEY]] = value[:MAX_STRING]
        elif value is None or isinstance(value, int | float | bool):
            out[key[:MAX_KEY]] = value
    return out


@router.get("/feature")
async def feature(url: Annotated[Url, Query()], request: Request, _: GisAdmin) -> FeatureResult:
    layer = service_url(url, LAYER_PATH)
    query = layer.copy_with(
        path=layer.path + "/query",
        params={
            "where": "1=1",
            "outFields": "*",
            "outSR": "4326",
            "f": "geojson",
            "resultRecordCount": str(MAX_FEATURES),
        },
    )
    data = await arcgis_json(request, query, FEATURE_MAX_BYTES)
    if count_positions(data) > MAX_POSITIONS:
        raise UpstreamError(502, "too_many_positions", "ArcGIS layer is too detailed to proxy")
    try:
        fc = COLLECTION.validate_python(data)
    except ValidationError:
        raise bad_shape() from None
    exceeded = (fc.properties or {}).get("exceededTransferLimit") is True
    features = [
        FeatureOut(id=f.id, geometry=f.geometry, properties=scalar_props(f.properties))
        for f in fc.features[:MAX_FEATURES]
    ]
    return FeatureResult(
        truncated=exceeded or len(fc.features) > MAX_FEATURES,
        geojson=CollectionOut(features=features),
    )
