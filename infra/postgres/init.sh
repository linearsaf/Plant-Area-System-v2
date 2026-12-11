#!/bin/sh
# The official image sources non-executable scripts. Keep strict mode local.
(
set -eu
for password in "$PLANT_POSTGRES_MIGRATION_PASSWORD" "$AUTH_DB_PASSWORD" "$BAG_DB_PASSWORD" "$CONSUMABLES_DB_PASSWORD" "$DRAWINGS_DB_PASSWORD" "$COMPRESSED_AIR_DB_PASSWORD"; do
  if [ -z "$password" ]; then
    echo 'PostgreSQL role passwords must be set.' >&2
    exit 1
  fi
done

psql -X -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" <<'SQL'
\getenv migration_password PLANT_POSTGRES_MIGRATION_PASSWORD
\getenv auth_password AUTH_DB_PASSWORD
\getenv bag_password BAG_DB_PASSWORD
\getenv consumables_password CONSUMABLES_DB_PASSWORD
\getenv drawings_password DRAWINGS_DB_PASSWORD
\getenv cas_password COMPRESSED_AIR_DB_PASSWORD
-- Query statistics for all databases, read from this maintenance database (needs the preload in compose).
CREATE EXTENSION IF NOT EXISTS pg_stat_statements;
CREATE ROLE plant_migrate LOGIN PASSWORD :'migration_password';
CREATE ROLE plant_auth LOGIN PASSWORD :'auth_password';
CREATE ROLE plant_bag LOGIN PASSWORD :'bag_password';
CREATE ROLE plant_consumables LOGIN PASSWORD :'consumables_password';
CREATE ROLE plant_drawings LOGIN PASSWORD :'drawings_password';
CREATE ROLE plant_compressed_air LOGIN PASSWORD :'cas_password';

CREATE DATABASE plant_auth OWNER plant_migrate;
CREATE DATABASE plant_bag_filter OWNER plant_migrate;
CREATE DATABASE plant_consumables OWNER plant_migrate;
CREATE DATABASE plant_drawings OWNER plant_migrate;
CREATE DATABASE plant_compressed_air OWNER plant_migrate;

REVOKE ALL ON DATABASE plant_auth, plant_bag_filter, plant_consumables, plant_drawings, plant_compressed_air FROM PUBLIC;
GRANT CONNECT ON DATABASE plant_auth TO plant_auth;
GRANT CONNECT ON DATABASE plant_bag_filter TO plant_bag;
GRANT CONNECT ON DATABASE plant_consumables TO plant_consumables;
GRANT CONNECT ON DATABASE plant_drawings TO plant_drawings;
GRANT CONNECT ON DATABASE plant_compressed_air TO plant_compressed_air;
SQL

if [ -n "${PLANT_POSTGRES_BACKUP_PASSWORD:-}" ]; then
  psql -X -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" <<'SQL'
\getenv backup_password PLANT_POSTGRES_BACKUP_PASSWORD
CREATE ROLE plant_backup LOGIN PASSWORD :'backup_password';
GRANT pg_read_all_data TO plant_backup;
GRANT CONNECT ON DATABASE plant_auth, plant_bag_filter, plant_consumables, plant_drawings, plant_compressed_air TO plant_backup;
SQL
fi

grant_runtime() {
  psql -X -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$1" -v "runtime_role=$2" <<'SQL'
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO :"runtime_role";
ALTER DEFAULT PRIVILEGES FOR ROLE plant_migrate IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO :"runtime_role";
ALTER DEFAULT PRIVILEGES FOR ROLE plant_migrate IN SCHEMA public
  GRANT USAGE ON SEQUENCES TO :"runtime_role";
SQL
}
grant_runtime plant_auth plant_auth
grant_runtime plant_bag_filter plant_bag
grant_runtime plant_consumables plant_consumables
grant_runtime plant_drawings plant_drawings
grant_runtime plant_compressed_air plant_compressed_air
)
