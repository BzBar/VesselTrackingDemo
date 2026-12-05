"""SQLAlchemy models for SPEC §6.1. No position history: `assets` keeps only a `last_*` snapshot.

Enums are text + CHECK (values from vtc_domain where it defines them), so adding a value is a
constraint swap, not an ALTER TYPE. ON DELETE choices keep history: alerts, audit and geofences
outlive the users/assets/rules they mention.
"""

import uuid
from datetime import datetime
from typing import Any, Literal, get_args

from geoalchemy2 import Geography, Geometry
from sqlalchemy import (
    ARRAY,
    BigInteger,
    CheckConstraint,
    DateTime,
    ForeignKey,
    Identity,
    Index,
    LargeBinary,
    MetaData,
    SmallInteger,
    Text,
    UniqueConstraint,
    func,
    text,
)
from sqlalchemy.dialects.postgresql import INET, JSONB, UUID
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column
from vtc_domain.models import (
    AlertSeverity,
    AssetDomain,
    GeofenceRuleType,
    GeofenceTargetMode,
    GeofenceZone,
)

ROLES = ("viewer", "dispatcher", "gis_admin", "system_admin")  # SPEC §5.7
ADAPTER_KINDS = (  # SPEC §6.3 TrackAdapter.kind
    "commercial_ais", "commercial_adsb", "ais_nmea", "adsb_sbs",
    "opensky", "adsb_v2", "simulator", "custom_json",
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


def point() -> Geography:
    return Geography("POINT", srid=4326, spatial_index=False)  # indexes declared explicitly


Pk = Mapped[uuid.UUID]
Timestamp = Mapped[datetime]


def uuid_pk() -> Pk:
    return mapped_column(UUID, primary_key=True, server_default=func.gen_random_uuid())


def now() -> Timestamp:
    return mapped_column(DateTime(timezone=True), nullable=False, server_default=func.now())


def json_obj() -> Mapped[dict[str, Any]]:
    return mapped_column(JSONB, nullable=False, server_default=text("'{}'::jsonb"))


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
    last_login_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    locale: Mapped[Locale | None] = mapped_column(Text)  # UI language; NULL = not chosen yet


class Role(Base):
    __tablename__ = "roles"
    id: Mapped[int] = mapped_column(SmallInteger, Identity(), primary_key=True)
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
    id: Mapped[int] = mapped_column(BigInteger, Identity(), primary_key=True)
    ts: Timestamp = now()
    user_id: Mapped[uuid.UUID | None] = mapped_column(UUID)
    action: Mapped[str] = mapped_column(Text)
    entity: Mapped[str] = mapped_column(Text)
    entity_id: Mapped[str | None] = mapped_column(Text)
    before: Mapped[dict[str, Any] | None] = mapped_column(JSONB)
    after: Mapped[dict[str, Any] | None] = mapped_column(JSONB)
    ip: Mapped[str | None] = mapped_column(INET)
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
        ),
    )
    id: Pk = uuid_pk()
    alias: Mapped[str] = mapped_column(Text, unique=True)
    adapter_kind: Mapped[str] = mapped_column(Text)
    domain: Mapped[str] = mapped_column(Text)
    endpoint_url: Mapped[str | None] = mapped_column(Text)
    config: Mapped[dict[str, Any]] = json_obj()
    secret_enc: Mapped[bytes | None] = mapped_column(LargeBinary)  # Fernet token, never plaintext
    enabled: Mapped[bool] = mapped_column(server_default=text("false"))
    priority: Mapped[int] = mapped_column(server_default=text("0"))
    poll_interval_s: Mapped[int | None]
    last_ok_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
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
    last_ts: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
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
        ),
        CheckConstraint("max_speed_kts > 0", name="max_speed_kts_positive"),
        CheckConstraint("max_loiter_minutes > 0", name="max_loiter_minutes_positive"),
        CheckConstraint("color ~ '^#[0-9A-Fa-f]{6}$'", name="color_hex"),
        gist("geofences", "geom"),
    )
    id: Pk = uuid_pk()
    name: Mapped[str] = mapped_column(Text)
    description: Mapped[str] = mapped_column(Text, server_default="")
    geom: Mapped[Any] = mapped_column(Geography(srid=4326, spatial_index=False))
    radius_nm: Mapped[float | None]
    source: Mapped[str] = mapped_column(Text)
    rule_type: Mapped[str] = mapped_column(Text)
    target_mode: Mapped[str] = mapped_column(Text)
    target_values: Mapped[list[str]] = mapped_column(
        ARRAY(Text), server_default=text("'{}'::text[]")
    )
    max_speed_kts: Mapped[float | None]
    max_loiter_minutes: Mapped[float | None]  # vtc_domain name (SPEC §6.1 says max_loiter_min)
    severity: Mapped[str] = mapped_column(Text)
    enabled: Mapped[bool] = mapped_column(server_default=text("true"))
    color: Mapped[str] = mapped_column(Text)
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
        ),
        # Loiter / speed keys (rule:track:stay:{enteredAtMs}): one alert per stay, any status.
        Index(
            "uq_alerts_dedupe_key_stay",
            "dedupe_key",
            unique=True,
            postgresql_where="dedupe_key LIKE '%:stay:%'",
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
    ack_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    resolved_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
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
    id: Mapped[int] = mapped_column(BigInteger, Identity(), primary_key=True)
    layer_id: Pk = mapped_column(ForeignKey("gis_layers.id", ondelete="CASCADE"))
    geom: Mapped[Any] = mapped_column(Geometry(srid=4326, spatial_index=False))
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
        ),
    )
    id: Pk = uuid_pk()
    label: Mapped[str] = mapped_column(Text)
    kind: Mapped[str] = mapped_column(Text)
    url: Mapped[str] = mapped_column(Text)
    attribution: Mapped[str] = mapped_column(Text, server_default="")
    is_default: Mapped[bool] = mapped_column(server_default=text("false"))
    theme: Mapped[str | None] = mapped_column(Text)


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
