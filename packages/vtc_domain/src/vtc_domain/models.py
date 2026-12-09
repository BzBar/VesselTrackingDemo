"""Pydantic ports of apps/web/src/types/tracking.ts (domain types only) plus NormalizedTrack
(SPEC §6.3).

Ported models read and write the TS camelCase JSON via aliases; Python code uses snake_case.
"""

from datetime import datetime
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, TypeAdapter
from pydantic.alias_generators import to_camel

AssetDomain = Literal["vessel", "helicopter"]
GeofenceRuleType = Literal["exclusion_breach", "entry_exit", "speed_limit", "loiter_limit"]
GeofenceTargetMode = Literal["all", "by_type", "by_group", "by_asset_list"]
AlertSeverity = Literal["critical", "warning", "info"]
LatLon = tuple[float, float]


class CamelModel(BaseModel):
    model_config = ConfigDict(alias_generator=to_camel, validate_by_name=True)


class TrackAsset(CamelModel):
    id: str
    domain: AssetDomain
    identifier: str  # MMSI for vessels, ICAO24 hex for helicopters
    callsign: str
    name: str
    # TS narrows these to the demo fleet's literal unions; real feeds bring other values.
    asset_type: str
    fleet_group: str
    fleet_ids: list[str] = Field(default_factory=list)  # Fleets holding the MMSI (DL-14)
    vessel_type_rule_id: str | None = None  # vessel type rule whose ranges hold the AIS code
    lat: float
    lon: float
    speed_kts: float
    heading_deg: float
    altitude_ft: float  # 0 for vessels
    nav_status: str
    destination: str
    eta_label: str
    operator: str
    source_adapter: str
    trail: list[LatLon]
    waypoints: list[LatLon]
    waypoint_index: int
    base_speed_kts: float


class PolygonGeometry(CamelModel):
    kind: Literal["polygon"]
    rings: list[list[LatLon]]  # [lat, lon]; ring 0 is the outer ring, the rest are holes


class CircleGeometry(CamelModel):
    kind: Literal["circle"]
    center: LatLon
    radius_nm: float


GeofenceGeometry = Annotated[PolygonGeometry | CircleGeometry, Field(discriminator="kind")]
GeofenceGeometryAdapter: TypeAdapter[PolygonGeometry | CircleGeometry] = TypeAdapter(
    GeofenceGeometry
)


class GeofenceStyle(CamelModel):
    """Map look of a zone (DL-17). Default is also the DB server default and migration 0014."""

    model_config = ConfigDict(extra="forbid")  # merged with CamelModel config
    fill: bool = True
    fill_opacity: float = Field(default=0.15, ge=0, le=0.6)
    weight: int = Field(default=2, ge=1, le=6)
    dash: Literal["solid", "dashed", "dotted"] = "solid"


class GeofenceZone(CamelModel):
    id: str
    name: str
    description: str
    geometry: GeofenceGeometry
    source: Literal["preset", "drawn", "shapefile"]
    rule_type: GeofenceRuleType
    target_mode: GeofenceTargetMode
    target_values: list[str]
    max_speed_kts: float | None = None
    max_loiter_minutes: float | None = None
    severity: AlertSeverity
    enabled: bool
    color: str
    style: GeofenceStyle = Field(default_factory=GeofenceStyle)


class SpatialAlertEvent(CamelModel):
    id: str
    rule_id: str
    rule_name: str
    rule_type: GeofenceRuleType
    asset_id: str
    asset_name: str
    asset_callsign: str
    asset_domain: AssetDomain
    asset_type: str
    fleet_group: str
    reason: str
    severity: AlertSeverity
    timestamp: str  # ISO 8601, ms precision, "Z" suffix (JS Date.toISOString)
    lat: float
    lon: float
    acknowledged: bool


class WindGridPoint(CamelModel):
    lat: float
    lon: float
    speed10m_kts: float = Field(alias="speed10mKts")
    dir10m_deg: float = Field(alias="dir10mDeg")
    gust10m_kts: float = Field(alias="gust10mKts")
    speed80m_kts: float = Field(alias="speed80mKts")
    dir80m_deg: float = Field(alias="dir80mDeg")


class WindGridBounds(CamelModel):
    lat_min: float
    lat_max: float
    lon_min: float
    lon_max: float


class WindGridPayload(CamelModel):
    source: Literal["open-meteo-live", "fallback-monsoon"]
    fetched_at: str
    bounds: WindGridBounds
    cols: int
    rows: int
    points: list[WindGridPoint]


class NormalizedTrack(BaseModel):
    """One position report from any adapter (SPEC §6.3)."""

    source_id: str
    domain: AssetDomain
    identifier: str  # MMSI / ICAO24
    ts: datetime
    lat: float = Field(ge=-90, le=90)
    lon: float = Field(ge=-180, le=180)
    speed_kts: float | None = None
    heading_deg: float | None = None
    altitude_ft: float | None = None
    callsign: str | None = None
    name: str | None = None
    nav_status: str | None = None
    destination: str | None = None
    vessel_type: int | None = Field(default=None, ge=1, le=99)  # AIS ship type code
    old_data: bool = False  # source says this report is old (SIMS isOldData): the map draws a ghost
