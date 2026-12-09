"""SQLAlchemy models for SPEC §6.1. No position history: `assets` keeps only a `last_*` snapshot.

Enums are text + CHECK (values from vtc_domain where it defines them), so adding a value is a
constraint swap, not an ALTER TYPE. ON DELETE choices keep history: alerts, audit and geofences
outlive the users/assets/rules they mention.
"""

import uuid
from datetime import UTC, datetime
from typing import Any, Literal, get_args

import geoalchemy2.admin
from geoalchemy2 import Geography, Geometry
from sqlalchemy import (
    ARRAY,
    JSON,
    BigInteger,
    CheckConstraint,
    DateTime,
    ForeignKey,
    Identity,
    Index,
    Integer,
    LargeBinary,
    MetaData,
    SmallInteger,
    String,
    Text,
    TypeDecorator,
    UniqueConstraint,
    func,
    text,
)
from sqlalchemy.dialects.postgresql import INET, JSONB, UUID
from sqlalchemy.engine import Dialect
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column
from vtc_domain.models import (
    AlertSeverity,
    AssetDomain,
    GeofenceRuleType,
    GeofenceStyle,
    GeofenceTargetMode,
    GeofenceZone,
)

from vtc_api.db.vessel_type_defaults import DEFAULT_COLOUR, DEFAULT_SYMBOL
from vtc_api.db.vessel_type_defaults import SYMBOLS as VESSEL_SYMBOLS

ROLES = ("viewer", "dispatcher", "gis_admin", "system_admin")  # SPEC §5.7
ADAPTER_KINDS = (  # SPEC §6.3 TrackAdapter.kind
    "commercial_ais", "commercial_adsb", "ais_nmea", "adsb_sbs",
    "opensky", "adsb_v2", "simulator", "custom_json", "aisstream", "sims_json",
    "base_station_health",
)  # fmt: skip
GEOFENCE_SOURCES: tuple[str, ...] = get_args(GeofenceZone.model_fields["source"].annotation)
ALERT_STATUSES = ("open", "acknowledged", "resolved")
USER_STATUSES = ("active", "disabled", "locked")
AUTH_PROVIDERS = ("local", "oidc")
Locale = Literal["th", "en"]  # web i18n resources (FR-11)
LOCALES = get_args(Locale)
GIS_LAYER_KINDS = ("shapefile", "arcgis_mapserver", "arcgis_featureserver")  # web GisOverlayLayer
BASEMAP_KINDS = ("arcgis_mapserver", "xyz")
FACILITY_KINDS = ("platform", "helibase", "port")  # web OffshoreFacility


def one_of(column: str, values: tuple[str, ...]) -> str:
    return f"{column} IN ({', '.join(repr(v) for v in values)})"


def enum_check(column: str, values: tuple[str, ...]) -> CheckConstraint:
    return CheckConstraint(one_of(column, values), name=f"{column}_valid")


def gist(table: str, column: str) -> Index:
    return Index(f"ix_{table}_{column}", column, postgresql_using="gist")


# SQLite (profile local, DL-02) variants: every PostgreSQL column type keeps its PostgreSQL
# form; only the sqlite dialect swaps it (create_all builds the local schema, Alembic the real one).
class WktText(TypeDecorator[Any]):
    """Geography/geometry on SQLite: WKT text (vtc_api.db.local registers the ST_* functions)."""

    impl = Text
    cache_ok = True

    def process_bind_param(self, value: Any, dialect: Dialect) -> str | None:
        if value is None:
            return None
        wkt = str(value)  # EWKT "SRID=4326;POINT(..)" as the routes write it
        return wkt.split(";", 1)[1] if wkt.startswith("SRID=") else wkt


class UtcDateTime(TypeDecorator[datetime]):
    """SQLite stores naive datetimes: keep UTC in, aware UTC out, like timestamptz."""

    impl = DateTime
    cache_ok = True

    def process_bind_param(self, value: datetime | None, dialect: Dialect) -> datetime | None:
        if value is None:
            return None
        return value.astimezone(UTC).replace(tzinfo=None) if value.tzinfo else value

    def process_result_value(self, value: datetime | None, dialect: Dialect) -> datetime | None:
        return value.replace(tzinfo=UTC) if value is not None else None


TIMESTAMPTZ = DateTime(timezone=True).with_variant(UtcDateTime(), "sqlite")
BIGINT_ID = BigInteger().with_variant(Integer(), "sqlite")  # SQLite autoincrements INTEGER only
SMALLINT_ID = SmallInteger().with_variant(Integer(), "sqlite")
JSON_OBJ = JSONB().with_variant(JSON(), "sqlite")
# Same text as the default of GeofenceStyle and Postgres migration 0014.
GEOFENCE_STYLE_DEFAULT = '\'{"fill": true, "fillOpacity": 0.15, "weight": 2, "dash": "solid"}\''
TEXT_ARRAY = ARRAY(Text).with_variant(JSON(), "sqlite")
IP_ADDRESS = INET().with_variant(String(), "sqlite")


# geoalchemy2 would run SpatiaLite DDL on SQLite (RecoverGeometryColumn, not installed); the
# sqlite columns are WktText, so give that dialect the no-op handlers and leave the rest alone.
_select_dialect: Any = geoalchemy2.admin.select_dialect
geoalchemy2.admin.select_dialect = lambda name: (
    geoalchemy2.admin.dialects.common if name == "sqlite" else _select_dialect(name)
)


def point() -> Any:
    # indexes declared explicitly
    return Geography("POINT", srid=4326, spatial_index=False).with_variant(WktText(), "sqlite")


def geo_any() -> Any:
    return Geography(srid=4326, spatial_index=False).with_variant(WktText(), "sqlite")


def geometry_any() -> Any:
    return Geometry(srid=4326, spatial_index=False).with_variant(WktText(), "sqlite")


Pk = Mapped[uuid.UUID]
Timestamp = Mapped[datetime]


def uuid_pk() -> Pk:
    # Python-side default for SQLite (no gen_random_uuid); PostgreSQL keeps the server default.
    return mapped_column(
        UUID, primary_key=True, default=uuid.uuid4, server_default=func.gen_random_uuid()
    )


def now() -> Timestamp:
    return mapped_column(
        TIMESTAMPTZ, nullable=False, default=lambda: datetime.now(UTC), server_default=func.now()
    )


def json_obj() -> Mapped[dict[str, Any]]:
    # The literal '{}' coerces to jsonb in PostgreSQL and is valid DDL on SQLite.
    return mapped_column(JSON_OBJ, nullable=False, default=dict, server_default=text("'{}'"))


def user_fk() -> Mapped[uuid.UUID | None]:
    return mapped_column(ForeignKey("users.id", ondelete="SET NULL"))


class Base(DeclarativeBase):
    metadata = MetaData(
        naming_convention={
            "pk": "pk_%(table_name)s",
            "fk": "fk_%(table_name)s_%(column_0_name)s",
            "uq": "uq_%(table_name)s_%(column_0_N_name)s",
            "ck": "ck_%(table_name)s_%(constraint_name)s",
            "ix": "ix_%(table_name)s_%(column_0_N_name)s",
        }
    )


class User(Base):
    __tablename__ = "users"
    __table_args__ = (
        enum_check("auth_provider", AUTH_PROVIDERS),
        enum_check("status", USER_STATUSES),
        enum_check("locale", LOCALES),
        Index("uq_users_email", func.lower(text("email")), unique=True),
        UniqueConstraint("auth_provider", "external_id"),
    )
    id: Pk = uuid_pk()
    email: Mapped[str] = mapped_column(Text)
    display_name: Mapped[str] = mapped_column(Text)
    password_hash: Mapped[str | None] = mapped_column(Text)  # argon2id, local accounts only
    auth_provider: Mapped[str] = mapped_column(Text, server_default="local")
    external_id: Mapped[str | None] = mapped_column(Text)
    status: Mapped[str] = mapped_column(Text, server_default="active")
    created_at: Timestamp = now()
    last_login_at: Mapped[datetime | None] = mapped_column(TIMESTAMPTZ)
    locale: Mapped[Locale | None] = mapped_column(Text)  # UI language; NULL = not chosen yet


class Role(Base):
    __tablename__ = "roles"
    id: Mapped[int] = mapped_column(SMALLINT_ID, Identity(), primary_key=True)
    key: Mapped[str] = mapped_column(Text, unique=True)


class UserRole(Base):
    __tablename__ = "user_roles"
    user_id: Pk = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), primary_key=True)
    role_id: Mapped[int] = mapped_column(
        ForeignKey("roles.id", ondelete="RESTRICT"), primary_key=True
    )


class AuditLog(Base):
    """Append-only: triggers in the migration block UPDATE, DELETE and TRUNCATE.
    user_id has no FK so deleting a user never rewrites audit rows."""

    __tablename__ = "audit_log"
    __table_args__ = (
        Index("ix_audit_log_ts", "ts"),
        Index("ix_audit_log_entity", "entity", "entity_id"),
        Index("ix_audit_log_user_id", "user_id"),
    )
    id: Mapped[int] = mapped_column(BIGINT_ID, Identity(), primary_key=True)
    ts: Timestamp = now()
    user_id: Mapped[uuid.UUID | None] = mapped_column(UUID)
    action: Mapped[str] = mapped_column(Text)
    entity: Mapped[str] = mapped_column(Text)
    entity_id: Mapped[str | None] = mapped_column(Text)
    before: Mapped[dict[str, Any] | None] = mapped_column(JSON_OBJ)
    after: Mapped[dict[str, Any] | None] = mapped_column(JSON_OBJ)
    ip: Mapped[str | None] = mapped_column(IP_ADDRESS)
    request_id: Mapped[str | None] = mapped_column(Text)
    user_agent: Mapped[str | None] = mapped_column(Text)


class DataSource(Base):
    __tablename__ = "data_sources"
    __table_args__ = (
        enum_check("adapter_kind", ADAPTER_KINDS),
        enum_check("domain", get_args(AssetDomain)),
        CheckConstraint("priority >= 0", name="priority_non_negative"),
        CheckConstraint("poll_interval_s > 0", name="poll_interval_s_positive"),
        # Fernet tokens (SECRETS_KEY) start with version byte 0x80 = "gAAAAA" in base64.
        CheckConstraint(
            "secret_enc IS NULL OR substring(secret_enc FROM 1 FOR 6) = '\\x674141414141'::bytea",
            name="secret_enc_is_fernet",
        ).ddl_if(dialect="postgresql"),
    )
    id: Pk = uuid_pk()
    alias: Mapped[str] = mapped_column(Text, unique=True)
    adapter_kind: Mapped[str] = mapped_column(Text)
    domain: Mapped[str] = mapped_column(Text)
    endpoint_url: Mapped[str | None] = mapped_column(Text)
    config: Mapped[dict[str, Any]] = json_obj()
    secret_enc: Mapped[bytes | None] = mapped_column(LargeBinary)  # Fernet token, never plaintext
    # sims_json + oauth2_browser (DL-05): the OAuth refresh token, Fernet like secret_enc. Own
    # column, so the worker's rotation never races an admin edit of `secret`. Nullable: no default.
    oauth_refresh_enc: Mapped[bytes | None] = mapped_column(LargeBinary)
    enabled: Mapped[bool] = mapped_column(server_default=text("false"))
    priority: Mapped[int] = mapped_column(server_default=text("0"))
    poll_interval_s: Mapped[int | None]
    last_ok_at: Mapped[datetime | None] = mapped_column(TIMESTAMPTZ)
    last_error: Mapped[str | None] = mapped_column(Text)


class Asset(Base):
    __tablename__ = "assets"
    __table_args__ = (
        UniqueConstraint("domain", "identifier"),
        enum_check("domain", get_args(AssetDomain)),
        CheckConstraint("last_speed_kts >= 0", name="last_speed_kts_non_negative"),
        CheckConstraint(
            "last_heading_deg >= 0 AND last_heading_deg < 360", name="last_heading_deg_range"
        ),
        gist("assets", "last_geom"),
    )
    id: Pk = uuid_pk()
    domain: Mapped[str] = mapped_column(Text)
    identifier: Mapped[str] = mapped_column(Text)  # MMSI / ICAO24
    callsign: Mapped[str | None] = mapped_column(Text)
    name: Mapped[str | None] = mapped_column(Text)
    asset_type: Mapped[str | None] = mapped_column(Text)
    fleet_group: Mapped[str | None] = mapped_column(Text)
    operator: Mapped[str | None] = mapped_column(Text)
    last_geom: Mapped[Any] = mapped_column(point(), nullable=True)
    last_ts: Mapped[datetime | None] = mapped_column(TIMESTAMPTZ)
    last_speed_kts: Mapped[float | None]
    last_heading_deg: Mapped[float | None]
    last_altitude_ft: Mapped[float | None]
    last_source_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("data_sources.id", ondelete="SET NULL")
    )
    meta: Mapped[dict[str, Any]] = json_obj()


class Geofence(Base):
    """Circle = Point geom + radius_nm; polygon = (Multi)Polygon geom, radius_nm NULL."""

    __tablename__ = "geofences"
    __table_args__ = (
        enum_check("source", GEOFENCE_SOURCES),
        enum_check("rule_type", get_args(GeofenceRuleType)),
        enum_check("target_mode", get_args(GeofenceTargetMode)),
        enum_check("severity", get_args(AlertSeverity)),
        CheckConstraint(
            "CASE WHEN radius_nm IS NULL"
            " THEN GeometryType(geom::geometry) IN ('POLYGON', 'MULTIPOLYGON')"
            " ELSE GeometryType(geom::geometry) = 'POINT' AND radius_nm >= 0 END",
            name="geom_matches_radius",
        ).ddl_if(dialect="postgresql"),
        CheckConstraint("max_speed_kts > 0", name="max_speed_kts_positive"),
        CheckConstraint("max_loiter_minutes > 0", name="max_loiter_minutes_positive"),
        CheckConstraint("color ~ '^#[0-9A-Fa-f]{6}$'", name="color_hex").ddl_if(
            dialect="postgresql"
        ),
        gist("geofences", "geom"),
    )
    id: Pk = uuid_pk()
    name: Mapped[str] = mapped_column(Text)
    description: Mapped[str] = mapped_column(Text, server_default="")
    geom: Mapped[Any] = mapped_column(geo_any())
    radius_nm: Mapped[float | None]
    source: Mapped[str] = mapped_column(Text)
    rule_type: Mapped[str] = mapped_column(Text)
    target_mode: Mapped[str] = mapped_column(Text)
    target_values: Mapped[list[str]] = mapped_column(
        TEXT_ARRAY, default=list, server_default=text("'{}'")
    )
    max_speed_kts: Mapped[float | None]
    max_loiter_minutes: Mapped[float | None]  # vtc_domain name (SPEC §6.1 says max_loiter_min)
    severity: Mapped[str] = mapped_column(Text)
    enabled: Mapped[bool] = mapped_column(server_default=text("true"))
    color: Mapped[str] = mapped_column(Text)
    style: Mapped[dict[str, Any]] = mapped_column(
        JSON_OBJ,
        default=lambda: GeofenceStyle().model_dump(by_alias=True),
        server_default=text(GEOFENCE_STYLE_DEFAULT),
    )
    created_by: Mapped[uuid.UUID | None] = user_fk()
    updated_at: Timestamp = now()


class Alert(Base):
    """Kept 1 year after resolution (NFR-6): purge_expired_alerts() (migration 0001), run daily
    by the worker (T-201) through vtc_api.db.maintenance. Written by vtc_worker.geofencing."""

    __tablename__ = "alerts"
    __table_args__ = (
        enum_check("rule_type", get_args(GeofenceRuleType)),
        enum_check("severity", get_args(AlertSeverity)),
        enum_check("status", ALERT_STATUSES),
        CheckConstraint(
            "status <> 'resolved' OR resolved_at IS NOT NULL", name="resolved_has_resolved_at"
        ),
        Index("ix_alerts_status_opened_at", "status", "opened_at"),
        Index("ix_alerts_asset_id", "asset_id"),
        Index("ix_alerts_geofence_id", "geofence_id"),
        # One OPEN alert per geofence x track x in/out (T-208 worker dedupe); once acknowledged,
        # the next breach opens a new alert.
        Index(
            "uq_alerts_dedupe_key_open",
            "dedupe_key",
            unique=True,
            postgresql_where="status = 'open'",
            sqlite_where=text("status = 'open'"),
        ),
        # Loiter / speed keys (rule:track:stay:{enteredAtMs}): one alert per stay, any status.
        Index(
            "uq_alerts_dedupe_key_stay",
            "dedupe_key",
            unique=True,
            postgresql_where="dedupe_key LIKE '%:stay:%'",
            sqlite_where=text("dedupe_key LIKE '%:stay:%'"),
        ),
    )
    id: Pk = uuid_pk()
    geofence_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("geofences.id", ondelete="SET NULL")
    )
    asset_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("assets.id", ondelete="SET NULL"))
    rule_type: Mapped[str] = mapped_column(Text)
    severity: Mapped[str] = mapped_column(Text)
    reason: Mapped[str] = mapped_column(Text)
    geom: Mapped[Any] = mapped_column(point())
    opened_at: Timestamp = now()
    status: Mapped[str] = mapped_column(Text, server_default="open")
    ack_by: Mapped[uuid.UUID | None] = user_fk()
    ack_at: Mapped[datetime | None] = mapped_column(TIMESTAMPTZ)
    resolved_at: Mapped[datetime | None] = mapped_column(TIMESTAMPTZ)
    resolved_by: Mapped[uuid.UUID | None] = user_fk()
    track_id: Mapped[str | None] = mapped_column(Text)  # live track key `domain:identifier`
    dedupe_key: Mapped[str | None] = mapped_column(Text)


class GisLayer(Base):
    __tablename__ = "gis_layers"
    __table_args__ = (enum_check("kind", GIS_LAYER_KINDS),)
    id: Pk = uuid_pk()
    name: Mapped[str] = mapped_column(Text)
    kind: Mapped[str] = mapped_column(Text)
    service_url: Mapped[str | None] = mapped_column(Text)
    style: Mapped[dict[str, Any]] = json_obj()
    visible_default: Mapped[bool] = mapped_column(server_default=text("true"))
    created_by: Mapped[uuid.UUID | None] = user_fk()


class GisFeature(Base):
    __tablename__ = "gis_features"
    __table_args__ = (gist("gis_features", "geom"), Index("ix_gis_features_layer_id", "layer_id"))
    id: Mapped[int] = mapped_column(BIGINT_ID, Identity(), primary_key=True)
    layer_id: Pk = mapped_column(ForeignKey("gis_layers.id", ondelete="CASCADE"))
    geom: Mapped[Any] = mapped_column(geometry_any())
    props: Mapped[dict[str, Any]] = json_obj()


class Basemap(Base):
    __tablename__ = "basemaps"
    __table_args__ = (
        enum_check("kind", BASEMAP_KINDS),
        CheckConstraint("theme IN ('light', 'dark')", name="theme_valid"),
        # At most one default basemap per theme (NULL theme = any theme, one default too).
        Index(
            "uq_basemaps_default_theme",
            func.coalesce(text("theme"), ""),
            unique=True,
            postgresql_where="is_default",
            sqlite_where=text("is_default"),
        ),
    )
    id: Pk = uuid_pk()
    label: Mapped[str] = mapped_column(Text)
    kind: Mapped[str] = mapped_column(Text)
    url: Mapped[str] = mapped_column(Text)
    attribution: Mapped[str] = mapped_column(Text, server_default="")
    is_default: Mapped[bool] = mapped_column(server_default=text("false"))
    theme: Mapped[str | None] = mapped_column(Text)


class VesselTypeRule(Base):
    """Named set of AIS ship type code ranges -> map colour and symbol (DL-09). Seeded, editable.
    `ranges` is a list of `[lo, hi]` (0-99); rows never overlap (checked by the API)."""

    __tablename__ = "vessel_type_rules"
    __table_args__ = (
        CheckConstraint("colour LIKE '#______'", name="colour_hex"),
        enum_check("symbol", VESSEL_SYMBOLS),
    )
    id: Pk = uuid_pk()
    name: Mapped[str] = mapped_column(Text, server_default="")
    ranges: Mapped[list[list[int]]] = mapped_column(
        JSON_OBJ, default=list, server_default=text("'[]'")
    )
    colour: Mapped[str] = mapped_column(Text, server_default=DEFAULT_COLOUR)
    symbol: Mapped[str] = mapped_column(Text, server_default=DEFAULT_SYMBOL)
    position: Mapped[int] = mapped_column(SmallInteger, server_default=text("0"))


class Fleet(Base):
    """A named list of vessels (MMSI, 9-digit strings); a vessel may sit in several fleets (DL-12).
    The map and the asset list filter by the chosen fleets."""

    __tablename__ = "fleets"
    __table_args__ = (UniqueConstraint("name"),)
    id: Pk = uuid_pk()
    name: Mapped[str] = mapped_column(Text)
    mmsis: Mapped[list[str]] = mapped_column(JSON_OBJ, default=list, server_default=text("'[]'"))
    position: Mapped[int] = mapped_column(SmallInteger, server_default=text("0"))


class Bookmark(Base):
    __tablename__ = "bookmarks"
    __table_args__ = (
        CheckConstraint("zoom BETWEEN 0 AND 22", name="zoom_range"),
        Index("ix_bookmarks_owner_id", "owner_id"),
    )
    id: Pk = uuid_pk()
    # NULL = shared with everyone; a user's own bookmarks go with the user.
    owner_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"))
    label: Mapped[str] = mapped_column(Text)
    center: Mapped[Any] = mapped_column(point())
    zoom: Mapped[int] = mapped_column(SmallInteger)


class Facility(Base):
    __tablename__ = "facilities"
    __table_args__ = (enum_check("kind", FACILITY_KINDS), gist("facilities", "geom"))
    id: Pk = uuid_pk()
    name: Mapped[str] = mapped_column(Text)
    kind: Mapped[str] = mapped_column(Text)
    geom: Mapped[Any] = mapped_column(point())
    operator: Mapped[str | None] = mapped_column(Text)
