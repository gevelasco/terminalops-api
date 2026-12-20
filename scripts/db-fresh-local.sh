#!/usr/bin/env bash
# Postgres local desde cero: borra el volumen Docker, recrea el contenedor y aplica migraciones + migrate.ts.
#
# Uso:
#   CONFIRM_DB_FRESH=yes npm run db:fresh-local
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
# shellcheck disable=SC1091
source "$ROOT/scripts/load-env.sh"
load_env_file "$ROOT/.env"

if [[ "${CONFIRM_DB_FRESH:-}" != "yes" ]]; then
  echo "Abortado: define CONFIRM_DB_FRESH=yes para borrar el volumen local de Postgres." >&2
  exit 1
fi

COMPOSE=(docker compose -p terminalops-api -f "$ROOT/docker-compose.local.yml" --env-file "$ROOT/.env")

echo "==> Bajando Postgres local y eliminando volumen terminalops_postgres_data"
"${COMPOSE[@]}" down -v

echo "==> Subiendo Postgres local"
"${COMPOSE[@]}" up -d

POSTGRES_CONTAINER="${POSTGRES_CONTAINER:-terminalops-postgres}"
DB_USER="${DB_USERNAME:-terminalops-developer}"
DB_NAME="${DB_DATABASE:-terminalops-dev}"

echo "==> Esperando Postgres..."
deadline=$((SECONDS + 90))
until docker exec "$POSTGRES_CONTAINER" pg_isready -U "$DB_USER" -d "$DB_NAME" >/dev/null 2>&1; do
  if (( SECONDS > deadline )); then
    echo "Timeout esperando Postgres." >&2
    exit 1
  fi
  sleep 2
done

cd "$ROOT"
echo "==> TypeORM migrations (desde cero)"
npm run migration:run

echo "==> migrate.ts (hard ensure + invitation_codes)"
npm run migration:ensure

echo "==> Listo. Base local vacía y esquema al día."
echo "    Vacía bucket S3/R2 local si usas RW_* en .env."
echo "    En el navegador: cierra sesión o borra datos del sitio (localhost:4200)."