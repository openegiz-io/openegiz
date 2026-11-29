#!/bin/sh
# Creates the normalized Telemetry schema (ADR-0006) in TimescaleDB.
#
# Single source of truth for Docker Compose (mounted from this chart into
# /docker-entrypoint-initdb.d) and the Helm chart (ConfigMap via .Files.Get).
# The image's entrypoint runs it once, on an empty data directory, as the
# superuser against $POSTGRES_DB. Every statement is idempotent so it can also
# be re-run by hand: psql ... -f, with the same environment variables set.
#
# Environment:
#   POSTGRES_USER, POSTGRES_DB         set by the image entrypoint
#   TELEMETRY_WRITER_PASSWORD          password for openegiz_writer (Telegraf)
#   TELEMETRY_READER_PASSWORD          password for openegiz_reader (Grafana)
set -eu

: "${TELEMETRY_WRITER_PASSWORD:?TELEMETRY_WRITER_PASSWORD is required}"
: "${TELEMETRY_READER_PASSWORD:?TELEMETRY_READER_PASSWORD is required}"

psql -v ON_ERROR_STOP=1 --no-psqlrc \
  --username "${POSTGRES_USER:-postgres}" --dbname "${POSTGRES_DB:-openegiz}" \
  -v writer_password="$TELEMETRY_WRITER_PASSWORD" \
  -v reader_password="$TELEMETRY_READER_PASSWORD" <<'SQL'
CREATE EXTENSION IF NOT EXISTS timescaledb;

-- One row per measured feature property per Twin Event. Exactly one of the
-- value_* columns is set, so numeric and string Telemetry never collide.
CREATE TABLE IF NOT EXISTS telemetry (
  time       timestamptz      NOT NULL,
  thing_id   text             NOT NULL,
  feature    text             NOT NULL,
  parent     text,
  unit       text,
  value_num  double precision,
  value_str  text,
  value_bool boolean
);
SELECT create_hypertable('telemetry', by_range('time', INTERVAL '7 days'), if_not_exists => TRUE);
CREATE INDEX IF NOT EXISTS telemetry_thing_feature_time_idx
  ON telemetry (thing_id, feature, time DESC);
CREATE INDEX IF NOT EXISTS telemetry_parent_time_idx
  ON telemetry (parent, time DESC) WHERE parent IS NOT NULL;

-- Latest value of every (thing_id, feature), maintained on insert: 3D Scene
-- and status queries read it without scanning history.
CREATE TABLE IF NOT EXISTS telemetry_latest (
  thing_id   text             NOT NULL,
  feature    text             NOT NULL,
  time       timestamptz      NOT NULL,
  parent     text,
  unit       text,
  value_num  double precision,
  value_str  text,
  value_bool boolean,
  PRIMARY KEY (thing_id, feature)
);

CREATE OR REPLACE FUNCTION telemetry_latest_upsert() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  INSERT INTO telemetry_latest AS l
    (thing_id, feature, time, parent, unit, value_num, value_str, value_bool)
  VALUES
    (NEW.thing_id, NEW.feature, NEW.time, NEW.parent, NEW.unit,
     NEW.value_num, NEW.value_str, NEW.value_bool)
  ON CONFLICT (thing_id, feature) DO UPDATE SET
    time = EXCLUDED.time, parent = EXCLUDED.parent, unit = EXCLUDED.unit,
    value_num = EXCLUDED.value_num, value_str = EXCLUDED.value_str,
    value_bool = EXCLUDED.value_bool
  WHERE l.time <= EXCLUDED.time;
  RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION telemetry_latest_upsert() FROM PUBLIC;

DROP TRIGGER IF EXISTS telemetry_latest_upsert ON telemetry;
CREATE TRIGGER telemetry_latest_upsert AFTER INSERT ON telemetry
  FOR EACH ROW EXECUTE FUNCTION telemetry_latest_upsert();

-- Least-privilege roles: Telegraf only appends, Grafana only reads.
SELECT format('CREATE ROLE openegiz_writer LOGIN PASSWORD %L', :'writer_password')
  WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'openegiz_writer') \gexec
SELECT format('ALTER ROLE openegiz_writer LOGIN PASSWORD %L', :'writer_password') \gexec
SELECT format('CREATE ROLE openegiz_reader LOGIN PASSWORD %L', :'reader_password')
  WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'openegiz_reader') \gexec
SELECT format('ALTER ROLE openegiz_reader LOGIN PASSWORD %L', :'reader_password') \gexec

REVOKE CREATE ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO openegiz_writer, openegiz_reader;
GRANT INSERT ON telemetry TO openegiz_writer;
-- Telegraf's postgresql output inspects the table's columns before writing.
GRANT SELECT ON telemetry TO openegiz_writer;
GRANT SELECT ON telemetry, telemetry_latest TO openegiz_reader;
ALTER ROLE openegiz_reader SET default_transaction_read_only = on;
ALTER ROLE openegiz_reader SET statement_timeout = '60s';
SQL
