"""GIS overlay layers CRUD and their features (SPEC §5.7, §6.2; T-109, gap G8).

A `shapefile` layer holds features in gis_features (GeoJSON import in the create/replace body);
ArcGIS layers hold a service URL only (fetched through /gis/arcgis). Features are read back by
bbox with ST_Intersects on the GIST index, capped per request.
"""

import json
import math
import uuid
from typing import Annotated, Any, Literal, Self

import shapely
from fastapi import APIRouter, Depends, Query, Request
from pydantic import BaseModel, Field, model_validator
from sqlalchemy import delete, func, select, text
from starlette.exceptions import HTTPException

from vtc_api.audit import audit
from vtc_api.auth import CurrentUser, Db
from vtc_api.crud import Limit, Offset, Page, https_or_internal, paged, publish
from vtc_api.db.models import GisFeature, GisLayer
from vtc_api.gis import (
    MAX_POSITIONS,
    CollectionOut,
    FeatureCollection,
    FeatureOut,
    FeatureResult,
    Scalar,
    scalar_props,
)
from vtc_api.rbac import Permission, require

router = APIRouter(prefix="/gis/layers", tags=["gis"])
Viewer = Annotated[CurrentUser, Depends(require(Permission.MAP_VIEW))]
GisAdmin = Annotated[CurrentUser, Depends(require(Permission.GIS_MANAGE))]

MAX_IMPORT_FEATURES = 5000
MAX_READ_FEATURES = 1000


class LayerIn(BaseModel):
    name: str = Field(min_length=1, max_length=200)
    kind: Literal["shapefile", "arcgis_mapserver", "arcgis_featureserver"]
    service_url: str | None = Field(default=None, max_length=2048)
    # Display settings of the web GisOverlayLayer (color, opacity, crsLabel, ...).
    style: dict[Annotated[str, Field(max_length=64)], Scalar] = Field(
        default_factory=dict, max_length=50
    )
    visible_default: bool = True
    geojson: FeatureCollection | None = None  # shapefile only: replaces all features; None keeps

    @model_validator(mode="after")
    def matches_kind(self) -> Self:
        if self.kind == "shapefile" and self.service_url is not None:
            raise ValueError("a shapefile layer has no service_url")
        if self.kind != "shapefile" and (self.service_url is None or self.geojson is not None):
            raise ValueError("an ArcGIS layer needs a service_url and no geojson")
        return self


class LayerOut(BaseModel):
    id: uuid.UUID
    name: str
    kind: str
    service_url: str | None
    style: dict[str, Scalar]
    visible_default: bool
    feature_count: int


def positions(coordinates: Any) -> list[list[float]]:
    """All positions of a GeoJSON coordinates array (iterative, stops past the cap)."""
    found: list[list[float]] = []
    stack = [coordinates]
    while stack and len(found) <= MAX_POSITIONS:
        item = stack.pop()
        if item and isinstance(item[0], float | int):
            found.append(item)
        else:
            stack.extend(item)
    return found


def checked_features(fc: FeatureCollection) -> list[dict[str, Any]]:
    """Features with geometry, as GeoJSON dicts with scalar properties. Raises 422."""
    if len(fc.features) > MAX_IMPORT_FEATURES:
        raise HTTPException(422, f"geojson: more than {MAX_IMPORT_FEATURES} features")
    out, total = [], 0
    for f in fc.features:
        if f.geometry is None:
            continue
        found = positions(f.geometry.coordinates)
        total += len(found)
        if total > MAX_POSITIONS:
            raise HTTPException(422, f"geojson: more than {MAX_POSITIONS} positions")
        if not all(-180 <= p[0] <= 180 and -90 <= p[1] <= 90 for p in found):
            raise HTTPException(422, "geojson: coordinates must be [lon, lat] in WGS84 degrees")
        polygons: dict[str, Any] = {
            "Polygon": [f.geometry.coordinates],
            "MultiPolygon": f.geometry.coordinates,
        }
        if any(r[0] != r[-1] for poly in polygons.get(f.geometry.type, []) for r in poly):
            raise HTTPException(422, "geojson: polygon rings must be closed (first = last)")
        geometry = f.geometry.model_dump(mode="json")
        out.append({"geometry": geometry, "properties": scalar_props(f.properties)})
    return out


async def replace_features(db: Db, layer_id: uuid.UUID, fc: FeatureCollection) -> None:
    await db.execute(delete(GisFeature).where(GisFeature.layer_id == layer_id))
    features = checked_features(fc)
    if not features:
        return
    if db.get_bind().dialect.name == "sqlite":  # profile local: no jsonb_array_elements / PostGIS
        for f in features:
            geom = shapely.force_2d(shapely.from_geojson(json.dumps(f["geometry"])))
            db.add(GisFeature(layer_id=layer_id, geom=geom.wkt, props=f["properties"]))
        await db.flush()
    else:
        await db.execute(
            text(
                "INSERT INTO gis_features (layer_id, geom, props)"
                " SELECT :layer, ST_SetSRID(ST_Force2D(ST_GeomFromGeoJSON(f->>'geometry')), 4326),"
                " f->'properties' FROM jsonb_array_elements(CAST(:features AS jsonb)) f"
            ),
            {"layer": layer_id, "features": json.dumps(features)},
        )
    invalid = await db.scalar(
        select(func.count()).where(
            GisFeature.layer_id == layer_id, ~func.ST_IsValid(GisFeature.geom)
        )
    )
    if invalid:
        raise HTTPException(422, f"geojson: {invalid} invalid (e.g. self-intersecting) geometries")


def with_count() -> Any:
    count = select(func.count()).where(GisFeature.layer_id == GisLayer.id).scalar_subquery()
    return select(GisLayer, count)


def out(row: GisLayer, count: int) -> LayerOut:
    fields = {f: getattr(row, f) for f in LayerOut.model_fields if f != "feature_count"}
    return LayerOut.model_validate({**fields, "feature_count": count})


async def fetch(db: Db, layer_id: uuid.UUID) -> LayerOut:
    row = (await db.execute(with_count().where(GisLayer.id == layer_id))).one_or_none()
    if row is None:
        raise HTTPException(404, "GIS layer not found")
    return out(row[0], row[1])


async def apply(db: Db, request: Request, row: GisLayer, body: LayerIn) -> None:
    if body.service_url is not None:
        https_or_internal(body.service_url, "service_url", request.app.state.egress)
    row.name, row.kind, row.service_url = body.name, body.kind, body.service_url
    row.style, row.visible_default = dict(body.style), body.visible_default
    await db.flush()
    if body.kind != "shapefile" or body.geojson is not None:  # no geojson keeps the features
        await replace_features(
            db, row.id, body.geojson or FeatureCollection(type="FeatureCollection", features=[])
        )


def snapshot(layer: LayerOut) -> dict[str, Any]:
    return layer.model_dump(mode="json")


@router.get("")
async def list_layers(db: Db, _: Viewer, limit: Limit = 100, offset: Offset = 0) -> Page[LayerOut]:
    stmt = with_count().order_by(GisLayer.name, GisLayer.id)
    total, rows = await paged(db, stmt, limit, offset)
    return Page(items=[out(r[0], r[1]) for r in rows], total=total, limit=limit, offset=offset)


@router.get("/{layer_id}")
async def get_layer(layer_id: uuid.UUID, db: Db, _: Viewer) -> LayerOut:
    return await fetch(db, layer_id)


def parse_bbox(raw: str) -> tuple[float, float, float, float]:
    try:
        values = tuple(float(v) for v in raw.split(","))
    except ValueError:
        values = ()
    if len(values) != 4 or not all(math.isfinite(v) for v in values):
        raise HTTPException(422, "bbox: must be minLon,minLat,maxLon,maxLat")
    min_lon, min_lat, max_lon, max_lat = values
    if not (-180 <= min_lon < max_lon <= 180 and -90 <= min_lat < max_lat <= 90):
        raise HTTPException(422, "bbox: must be minLon,minLat,maxLon,maxLat in WGS84, min < max")
    return min_lon, min_lat, max_lon, max_lat


@router.get("/{layer_id}/features")
async def layer_features(
    layer_id: uuid.UUID,
    db: Db,
    _: Viewer,
    bbox: Annotated[
        str | None, Query(max_length=200, description="minLon,minLat,maxLon,maxLat")
    ] = None,
    limit: Annotated[int, Query(ge=1, le=MAX_READ_FEATURES)] = MAX_READ_FEATURES,
) -> FeatureResult:
    await fetch(db, layer_id)  # 404
    stmt = (
        select(GisFeature.id, func.ST_AsGeoJSON(GisFeature.geom, 9), GisFeature.props)
        .where(GisFeature.layer_id == layer_id)
        .order_by(GisFeature.id)
        .limit(limit + 1)
    )
    if bbox is not None:
        envelope = func.ST_MakeEnvelope(*parse_bbox(bbox), 4326)
        stmt = stmt.where(func.ST_Intersects(GisFeature.geom, envelope))
    rows = (await db.execute(stmt)).all()
    features = [
        FeatureOut.model_validate({"id": i, "geometry": json.loads(g), "properties": p})
        for i, g, p in rows[:limit]
    ]
    return FeatureResult(truncated=len(rows) > limit, geojson=CollectionOut(features=features))


@router.post("", status_code=201)
async def create_layer(body: LayerIn, request: Request, db: Db, user: GisAdmin) -> LayerOut:
    row = GisLayer(created_by=user.id)
    db.add(row)
    await apply(db, request, row, body)
    result = await fetch(db, row.id)
    await audit(db, request, "gis_layer_created", "gis_layer", row.id, after=snapshot(result))
    await db.commit()
    await publish(request, "gis_layer", row.id, "created")
    return result


@router.put("/{layer_id}")
async def update_layer(
    layer_id: uuid.UUID, body: LayerIn, request: Request, db: Db, _: GisAdmin
) -> LayerOut:
    row = await db.get(GisLayer, layer_id, with_for_update=True)
    if row is None:
        raise HTTPException(404, "GIS layer not found")
    before = snapshot(await fetch(db, layer_id))
    await apply(db, request, row, body)
    result = await fetch(db, layer_id)
    await audit(
        db,
        request,
        "gis_layer_updated",
        "gis_layer",
        layer_id,
        before=before,
        after=snapshot(result),
    )
    await db.commit()
    await publish(request, "gis_layer", layer_id, "updated")
    return result


@router.delete("/{layer_id}", status_code=204)
async def delete_layer(layer_id: uuid.UUID, request: Request, db: Db, _: GisAdmin) -> None:
    before = snapshot(await fetch(db, layer_id))
    await db.execute(delete(GisLayer).where(GisLayer.id == layer_id))  # features cascade
    await audit(db, request, "gis_layer_deleted", "gis_layer", layer_id, before=before)
    await db.commit()
    await publish(request, "gis_layer", layer_id, "deleted")
