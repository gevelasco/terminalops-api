#!/usr/bin/env bash
# Reset total de datos + esquema app en la base apuntada por .env (local remoto o PRD).
# Borra schema terminalops, limpia migrations_list y vuelve a correr todas las migraciones + migrate.ts.
#
# Uso (con .env de PRD o túnel):
#   CONFIRM_DB_FRESH=yes npm run db:fresh
#
# No toca el volumen Docker; para local con volumen nuevo usa db:fresh-local.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
# shellcheck disable=SC1091
source "$ROOT/scripts/load-env.sh"
load_env_file "$ROOT/.env"

if [[ "${CONFIRM_DB_FRESH:-}" != "yes" ]]; then
  echo "Abortado: define CONFIRM_DB_FRESH=yes para reset total en \${DB_DATABASE} @ \${DB_HOST}." >&2
  exit 1
fi

DB_HOST="${DB_HOST:-127.0.0.1}"
DB_PORT="${DB_PORT:-5433}"
DB_USER="${DB_USERNAME:-terminalops-developer}"
DB_PASSWORD="${DB_PASSWORD:-}"
DB_NAME="${DB_DATABASE:-terminalops-dev}"
POSTGRES_CONTAINER="${POSTGRES_CONTAINER:-}"

if [[ -z "$DB_PASSWORD" && -z "$POSTGRES_CONTAINER" ]]; then
  echo "Falta DB_PASSWORD (o POSTGRES_CONTAINER)." >&2
  exit 1
fi

run_psql() {
  if [[ -n "$POSTGRES_CONTAINER" ]]; then
    docker exec -i "$POSTGRES_CONTAINER" psql -v ON_ERROR_STOP=1 -U "$DB_USER" -d "$DB_NAME" "$@"
  else
    PGPASSWORD="$DB_PASSWORD" psql -h "$DB_HOST" -p "$DB_PORT" -v ON_ERROR_STOP=1 -U "$DB_USER" -d "$DB_NAME" "$@"
  fi
}

echo "==> RESET TOTAL en $DB_NAME @ $DB_HOST:$DB_PORT"
run_psql <<'SQL'
DROP SCHEMA IF EXISTS terminalops CASCADE;
CREATE SCHEMA terminalops;
SQL

run_psql -c "TRUNCATE TABLE migrations_list;" 2>/dev/null \
  || run_psql -c "DELETE FROM migrations_list;" 2>/dev/null \
  || echo "==> (sin migrations_list previa; primera corrida)"

cd "$ROOT"
echo "==> TypeORM migrations"
npm run migration:run

echo "==> migrate.ts"
npm run migration:ensure

echo "==> Listo. Vacía el bucket S3/R2 de este entorno y redeploy FE/API si aplica."
echo "    Usuarios: registro nuevo con código de invitación (migrate inserta betas si faltan)."