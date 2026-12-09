"""initial schema

Revision ID: 0001
Revises:
Create Date: 2026-12-04

SPEC §6.1. No position history table. Downgrade drops everything this created (not the postgis
extension: other databases on the server may share it).
"""

from collections.abc import Sequence

import geoalchemy2
import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "0001"
down_revision: str | None = None
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.execute("CREATE EXTENSION IF NOT EXISTS postgis")
    op.create_table(
        "audit_log",
        sa.Column("id", sa.BigInteger(), sa.Identity(always=False), nullable=False),
        sa.Column(
            "ts", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False
        ),
        sa.Column("user_id", sa.UUID(), nullable=True),
        sa.Column("action", sa.Text(), nullable=False),
        sa.Column("entity", sa.Text(), nullable=False),
        sa.Column("entity_id", sa.Text(), nullable=True),
        sa.Column("before", postgresql.JSONB(astext_type=sa.Text()), nullable=True),
        sa.Column("after", postgresql.JSONB(astext_type=sa.Text()), nullable=True),
        sa.Column("ip", postgresql.INET(), nullable=True),
        sa.Column("request_id", sa.Text(), nullable=True),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_audit_log")),
    )
    op.create_index("ix_audit_log_entity", "audit_log", ["entity", "entity_id"], unique=False)
    op.create_index("ix_audit_log_ts", "audit_log", ["ts"], unique=False)
    op.create_index("ix_audit_log_user_id", "audit_log", ["user_id"], unique=False)
    op.create_table(
        "basemaps",
        sa.Column("id", sa.UUID(), server_default=sa.text("gen_random_uuid()"), nullable=False),
        sa.Column("label", sa.Text(), nullable=False),
        sa.Column("kind", sa.Text(), nullable=False),
        sa.Column("url", sa.Text(), nullable=False),
        sa.Column("attribution", sa.Text(), server_default="", nullable=False),
        sa.Column("is_default", sa.Boolean(), server_default=sa.text("false"), nullable=False),
        sa.Column("theme", sa.Text(), nullable=True),
        sa.CheckConstraint(
            "kind IN ('arcgis_mapserver', 'xyz')", name=op.f("ck_basemaps_kind_valid")
        ),
        sa.CheckConstraint("theme IN ('light', 'dark')", name=op.f("ck_basemaps_theme_valid")),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_basemaps")),
    )
    op.create_index(
        "uq_basemaps_default",
        "basemaps",
        ["is_default"],
        unique=True,
        postgresql_where="is_default",
    )
    op.create_table(
        "data_sources",
        sa.Column("id", sa.UUID(), server_default=sa.text("gen_random_uuid()"), nullable=False),
        sa.Column("alias", sa.Text(), nullable=False),
        sa.Column("adapter_kind", sa.Text(), nullable=False),
        sa.Column("domain", sa.Text(), nullable=False),
        sa.Column("endpoint_url", sa.Text(), nullable=True),
        sa.Column(
            "config",
            postgresql.JSONB(astext_type=sa.Text()),
            server_default=sa.text("'{}'::jsonb"),
            nullable=False,
        ),
        sa.Column("secret_enc", sa.LargeBinary(), nullable=True),
        sa.Column("enabled", sa.Boolean(), server_default=sa.text("false"), nullable=False),
        sa.Column("priority", sa.Integer(), server_default=sa.text("0"), nullable=False),
        sa.Column("poll_interval_s", sa.Integer(), nullable=True),
        sa.Column("last_ok_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("last_error", sa.Text(), nullable=True),
        sa.CheckConstraint(
            "adapter_kind IN ('commercial_ais', 'commercial_adsb', 'ais_nmea', 'adsb_sbs', 'opensky', 'adsb_v2', 'simulator', 'custom_json')",
            name=op.f("ck_data_sources_adapter_kind_valid"),
        ),
        sa.CheckConstraint(
            "domain IN ('vessel', 'helicopter')", name=op.f("ck_data_sources_domain_valid")
        ),
        sa.CheckConstraint(
            "secret_enc IS NULL OR substring(secret_enc FROM 1 FOR 6) = '\\x674141414141'::bytea",
            name=op.f("ck_data_sources_secret_enc_is_fernet"),
        ),
        sa.CheckConstraint(
            "poll_interval_s > 0", name=op.f("ck_data_sources_poll_interval_s_positive")
        ),
        sa.CheckConstraint("priority >= 0", name=op.f("ck_data_sources_priority_non_negative")),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_data_sources")),
        sa.UniqueConstraint("alias", name=op.f("uq_data_sources_alias")),
    )
    op.create_table(
        "facilities",
        sa.Column("id", sa.UUID(), server_default=sa.text("gen_random_uuid()"), nullable=False),
        sa.Column("name", sa.Text(), nullable=False),
        sa.Column("kind", sa.Text(), nullable=False),
        sa.Column(
            "geom",
            geoalchemy2.types.Geography(
                geometry_type="POINT",
                srid=4326,
                dimension=2,
                spatial_index=False,
                from_text="ST_GeogFromText",
                name="geography",
                nullable=False,
            ),
            nullable=False,
        ),
        sa.Column("operator", sa.Text(), nullable=True),
        sa.CheckConstraint(
            "kind IN ('platform', 'helibase', 'port')", name=op.f("ck_facilities_kind_valid")
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_facilities")),
    )
    op.create_index(
        "ix_facilities_geom", "facilities", ["geom"], unique=False, postgresql_using="gist"
    )
    op.create_table(
        "roles",
        sa.Column("id", sa.SmallInteger(), sa.Identity(always=False), nullable=False),
        sa.Column("key", sa.Text(), nullable=False),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_roles")),
        sa.UniqueConstraint("key", name=op.f("uq_roles_key")),
    )
    op.create_table(
        "users",
        sa.Column("id", sa.UUID(), server_default=sa.text("gen_random_uuid()"), nullable=False),
        sa.Column("email", sa.Text(), nullable=False),
        sa.Column("display_name", sa.Text(), nullable=False),
        sa.Column("password_hash", sa.Text(), nullable=True),
        sa.Column("auth_provider", sa.Text(), server_default="local", nullable=False),
        sa.Column("external_id", sa.Text(), nullable=True),
        sa.Column("status", sa.Text(), server_default="active", nullable=False),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column("last_login_at", sa.DateTime(timezone=True), nullable=True),
        sa.CheckConstraint(
            "auth_provider IN ('local', 'oidc')", name=op.f("ck_users_auth_provider_valid")
        ),
        sa.CheckConstraint(
            "status IN ('active', 'disabled', 'locked')", name=op.f("ck_users_status_valid")
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_users")),
        sa.UniqueConstraint(
            "auth_provider", "external_id", name=op.f("uq_users_auth_provider_external_id")
        ),
    )
    op.create_index("uq_users_email", "users", [sa.literal_column("lower(email)")], unique=True)
    op.create_table(
        "assets",
        sa.Column("id", sa.UUID(), server_default=sa.text("gen_random_uuid()"), nullable=False),
        sa.Column("domain", sa.Text(), nullable=False),
        sa.Column("identifier", sa.Text(), nullable=False),
        sa.Column("callsign", sa.Text(), nullable=True),
        sa.Column("name", sa.Text(), nullable=True),
        sa.Column("asset_type", sa.Text(), nullable=True),
        sa.Column("fleet_group", sa.Text(), nullable=True),
        sa.Column("operator", sa.Text(), nullable=True),
        sa.Column(
            "last_geom",
            geoalchemy2.types.Geography(
                geometry_type="POINT",
                srid=4326,
                dimension=2,
                spatial_index=False,
                from_text="ST_GeogFromText",
                name="geography",
            ),
            nullable=True,
        ),
        sa.Column("last_ts", sa.DateTime(timezone=True), nullable=True),
        sa.Column("last_speed_kts", sa.Double(), nullable=True),
        sa.Column("last_heading_deg", sa.Double(), nullable=True),
        sa.Column("last_altitude_ft", sa.Double(), nullable=True),
        sa.Column("last_source_id", sa.UUID(), nullable=True),
        sa.Column(
            "meta",
            postgresql.JSONB(astext_type=sa.Text()),
            server_default=sa.text("'{}'::jsonb"),
            nullable=False,
        ),
        sa.CheckConstraint(
            "domain IN ('vessel', 'helicopter')", name=op.f("ck_assets_domain_valid")
        ),
        sa.CheckConstraint(
            "last_heading_deg >= 0 AND last_heading_deg < 360",
            name=op.f("ck_assets_last_heading_deg_range"),
        ),
        sa.CheckConstraint(
            "last_speed_kts >= 0", name=op.f("ck_assets_last_speed_kts_non_negative")
        ),
        sa.ForeignKeyConstraint(
            ["last_source_id"],
            ["data_sources.id"],
            name=op.f("fk_assets_last_source_id"),
            ondelete="SET NULL",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_assets")),
        sa.UniqueConstraint("domain", "identifier", name=op.f("uq_assets_domain_identifier")),
    )
    op.create_index(
        "ix_assets_last_geom", "assets", ["last_geom"], unique=False, postgresql_using="gist"
    )
    op.create_table(
        "bookmarks",
        sa.Column("id", sa.UUID(), server_default=sa.text("gen_random_uuid()"), nullable=False),
        sa.Column("owner_id", sa.UUID(), nullable=True),
        sa.Column("label", sa.Text(), nullable=False),
        sa.Column(
            "center",
            geoalchemy2.types.Geography(
                geometry_type="POINT",
                srid=4326,
                dimension=2,
                spatial_index=False,
                from_text="ST_GeogFromText",
                name="geography",
                nullable=False,
            ),
            nullable=False,
        ),
        sa.Column("zoom", sa.SmallInteger(), nullable=False),
        sa.CheckConstraint("zoom BETWEEN 0 AND 22", name=op.f("ck_bookmarks_zoom_range")),
        sa.ForeignKeyConstraint(
            ["owner_id"], ["users.id"], name=op.f("fk_bookmarks_owner_id"), ondelete="CASCADE"
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_bookmarks")),
    )
    op.create_index("ix_bookmarks_owner_id", "bookmarks", ["owner_id"], unique=False)
    op.create_table(
        "geofences",
        sa.Column("id", sa.UUID(), server_default=sa.text("gen_random_uuid()"), nullable=False),
        sa.Column("name", sa.Text(), nullable=False),
        sa.Column("description", sa.Text(), server_default="", nullable=False),
        sa.Column(
            "geom",
            geoalchemy2.types.Geography(
                srid=4326,
                dimension=2,
                spatial_index=False,
                from_text="ST_GeogFromText",
                name="geography",
                nullable=False,
            ),
            nullable=False,
        ),
        sa.Column("radius_nm", sa.Double(), nullable=True),
        sa.Column("source", sa.Text(), nullable=False),
        sa.Column("rule_type", sa.Text(), nullable=False),
        sa.Column("target_mode", sa.Text(), nullable=False),
        sa.Column(
            "target_values",
            sa.ARRAY(sa.Text()),
            server_default=sa.text("'{}'::text[]"),
            nullable=False,
        ),
        sa.Column("max_speed_kts", sa.Double(), nullable=True),
        sa.Column("max_loiter_minutes", sa.Double(), nullable=True),
        sa.Column("severity", sa.Text(), nullable=False),
        sa.Column("enabled", sa.Boolean(), server_default=sa.text("true"), nullable=False),
        sa.Column("color", sa.Text(), nullable=False),
        sa.Column("created_by", sa.UUID(), nullable=True),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.CheckConstraint(
            "CASE WHEN radius_nm IS NULL THEN GeometryType(geom::geometry) IN ('POLYGON', 'MULTIPOLYGON') ELSE GeometryType(geom::geometry) = 'POINT' AND radius_nm >= 0 END",
            name=op.f("ck_geofences_geom_matches_radius"),
        ),
        sa.CheckConstraint("color ~ '^#[0-9A-Fa-f]{6}$'", name=op.f("ck_geofences_color_hex")),
        sa.CheckConstraint(
            "rule_type IN ('exclusion_breach', 'entry_exit', 'speed_limit', 'loiter_limit')",
            name=op.f("ck_geofences_rule_type_valid"),
        ),
        sa.CheckConstraint(
            "severity IN ('critical', 'warning', 'info')", name=op.f("ck_geofences_severity_valid")
        ),
        sa.CheckConstraint(
            "source IN ('preset', 'drawn', 'shapefile')", name=op.f("ck_geofences_source_valid")
        ),
        sa.CheckConstraint(
            "target_mode IN ('all', 'by_type', 'by_group', 'by_asset_list')",
            name=op.f("ck_geofences_target_mode_valid"),
        ),
        sa.CheckConstraint(
            "max_loiter_minutes > 0", name=op.f("ck_geofences_max_loiter_minutes_positive")
        ),
        sa.CheckConstraint("max_speed_kts > 0", name=op.f("ck_geofences_max_speed_kts_positive")),
        sa.ForeignKeyConstraint(
            ["created_by"], ["users.id"], name=op.f("fk_geofences_created_by"), ondelete="SET NULL"
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_geofences")),
    )
    op.create_index(
        "ix_geofences_geom", "geofences", ["geom"], unique=False, postgresql_using="gist"
    )
    op.create_table(
        "gis_layers",
        sa.Column("id", sa.UUID(), server_default=sa.text("gen_random_uuid()"), nullable=False),
        sa.Column("name", sa.Text(), nullable=False),
        sa.Column("kind", sa.Text(), nullable=False),
        sa.Column("service_url", sa.Text(), nullable=True),
        sa.Column(
            "style",
            postgresql.JSONB(astext_type=sa.Text()),
            server_default=sa.text("'{}'::jsonb"),
            nullable=False,
        ),
        sa.Column("visible_default", sa.Boolean(), server_default=sa.text("true"), nullable=False),
        sa.Column("created_by", sa.UUID(), nullable=True),
        sa.CheckConstraint(
            "kind IN ('shapefile', 'arcgis_mapserver', 'arcgis_featureserver')",
            name=op.f("ck_gis_layers_kind_valid"),
        ),
        sa.ForeignKeyConstraint(
            ["created_by"], ["users.id"], name=op.f("fk_gis_layers_created_by"), ondelete="SET NULL"
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_gis_layers")),
    )
    op.create_table(
        "user_roles",
        sa.Column("user_id", sa.UUID(), nullable=False),
        sa.Column("role_id", sa.SmallInteger(), nullable=False),
        sa.ForeignKeyConstraint(
            ["role_id"], ["roles.id"], name=op.f("fk_user_roles_role_id"), ondelete="RESTRICT"
        ),
        sa.ForeignKeyConstraint(
            ["user_id"], ["users.id"], name=op.f("fk_user_roles_user_id"), ondelete="CASCADE"
        ),
        sa.PrimaryKeyConstraint("user_id", "role_id", name=op.f("pk_user_roles")),
    )
    op.create_table(
        "alerts",
        sa.Column("id", sa.UUID(), server_default=sa.text("gen_random_uuid()"), nullable=False),
        sa.Column("geofence_id", sa.UUID(), nullable=True),
        sa.Column("asset_id", sa.UUID(), nullable=True),
        sa.Column("rule_type", sa.Text(), nullable=False),
        sa.Column("severity", sa.Text(), nullable=False),
        sa.Column("reason", sa.Text(), nullable=False),
        sa.Column(
            "geom",
            geoalchemy2.types.Geography(
                geometry_type="POINT",
                srid=4326,
                dimension=2,
                spatial_index=False,
                from_text="ST_GeogFromText",
                name="geography",
                nullable=False,
            ),
            nullable=False,
        ),
        sa.Column(
            "opened_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False
        ),
        sa.Column("status", sa.Text(), server_default="open", nullable=False),
        sa.Column("ack_by", sa.UUID(), nullable=True),
        sa.Column("ack_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("resolved_at", sa.DateTime(timezone=True), nullable=True),
        sa.CheckConstraint(
            "rule_type IN ('exclusion_breach', 'entry_exit', 'speed_limit', 'loiter_limit')",
            name=op.f("ck_alerts_rule_type_valid"),
        ),
        sa.CheckConstraint(
            "severity IN ('critical', 'warning', 'info')", name=op.f("ck_alerts_severity_valid")
        ),
        sa.CheckConstraint(
            "status <> 'resolved' OR resolved_at IS NOT NULL",
            name=op.f("ck_alerts_resolved_has_resolved_at"),
        ),
        sa.CheckConstraint(
            "status IN ('open', 'acknowledged', 'resolved')", name=op.f("ck_alerts_status_valid")
        ),
        sa.ForeignKeyConstraint(
            ["ack_by"], ["users.id"], name=op.f("fk_alerts_ack_by"), ondelete="SET NULL"
        ),
        sa.ForeignKeyConstraint(
            ["asset_id"], ["assets.id"], name=op.f("fk_alerts_asset_id"), ondelete="SET NULL"
        ),
        sa.ForeignKeyConstraint(
            ["geofence_id"],
            ["geofences.id"],
            name=op.f("fk_alerts_geofence_id"),
            ondelete="SET NULL",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_alerts")),
    )
    op.create_index("ix_alerts_asset_id", "alerts", ["asset_id"], unique=False)
    op.create_index("ix_alerts_geofence_id", "alerts", ["geofence_id"], unique=False)
    op.create_index("ix_alerts_status_opened_at", "alerts", ["status", "opened_at"], unique=False)
    op.create_table(
        "gis_features",
        sa.Column("id", sa.BigInteger(), sa.Identity(always=False), nullable=False),
        sa.Column("layer_id", sa.UUID(), nullable=False),
        sa.Column(
            "geom",
            geoalchemy2.types.Geometry(
                srid=4326,
                dimension=2,
                spatial_index=False,
                from_text="ST_GeomFromEWKT",
                name="geometry",
                nullable=False,
            ),
            nullable=False,
        ),
        sa.Column(
            "props",
            postgresql.JSONB(astext_type=sa.Text()),
            server_default=sa.text("'{}'::jsonb"),
            nullable=False,
        ),
        sa.ForeignKeyConstraint(
            ["layer_id"],
            ["gis_layers.id"],
            name=op.f("fk_gis_features_layer_id"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_gis_features")),
    )
    op.create_index(
        "ix_gis_features_geom", "gis_features", ["geom"], unique=False, postgresql_using="gist"
    )
    op.create_index("ix_gis_features_layer_id", "gis_features", ["layer_id"], unique=False)
    op.execute(
        "INSERT INTO roles (key) VALUES ('viewer'), ('dispatcher'), ('gis_admin'), ('system_admin')"
    )
    # NFR-6: resolved alerts are kept 1 year after resolution. No pg_cron: the worker (T-201)
    # calls it daily via vtc_api.db.maintenance.purge_expired_alerts().
    op.execute(
        """
        CREATE FUNCTION purge_expired_alerts() RETURNS integer LANGUAGE sql AS $$
            WITH gone AS (
                DELETE FROM alerts
                WHERE status = 'resolved' AND resolved_at < now() - interval '1 year'
                RETURNING 1
            )
            SELECT count(*)::integer FROM gone
        $$
        """
    )
    # SPEC §6.1: audit_log is append-only (retention >= 1 year, NFR-6; PDPA evidence).
    op.execute(
        """
        CREATE FUNCTION audit_log_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN
            RAISE EXCEPTION 'audit_log is append-only';
        END
        $$
        """
    )
    op.execute(
        "CREATE TRIGGER audit_log_append_only BEFORE UPDATE OR DELETE ON audit_log"
        " FOR EACH ROW EXECUTE FUNCTION audit_log_append_only()"
    )
    # Row triggers do not fire on TRUNCATE; block it with a statement trigger.
    op.execute(
        "CREATE TRIGGER audit_log_no_truncate BEFORE TRUNCATE ON audit_log"
        " FOR EACH STATEMENT EXECUTE FUNCTION audit_log_append_only()"
    )


def downgrade() -> None:
    for table in (
        "gis_features", "alerts", "user_roles", "gis_layers", "geofences", "bookmarks",
        "assets", "users", "roles", "facilities", "data_sources", "basemaps", "audit_log",
    ):  # fmt: skip
        op.drop_table(table)  # drops its indexes, constraints and triggers too
    op.execute("DROP FUNCTION audit_log_append_only()")  # its triggers went with audit_log
    op.execute("DROP FUNCTION purge_expired_alerts()")
