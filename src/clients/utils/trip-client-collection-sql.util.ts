const OPERATIONAL_TZ = 'America/Mexico_City';

export const DEFAULT_TERMINALOPS_SCHEMA = 'terminalops';

export function resolveTripSchema(schema: string | undefined): string {
  const trimmed = schema?.trim();
  return trimmed ? trimmed : DEFAULT_TERMINALOPS_SCHEMA;
}

/** Misma definición que reportes / cartera. */
/**
 * Conteo para tarjetas: completadas facturables, una por `maneuver_code`
 * (los abonos no duplican maniobras).
 */
export function sqlCompletedBillableManeuverDistinctCount(
  alias = 't',
): string {
  return `COUNT(DISTINCT ${alias}.maneuver_code) FILTER (
    WHERE ${alias}.status = 'completed'
      AND COALESCE(${alias}.has_client_billing, true) = true
      AND COALESCE(${alias}.client_charge, 0) > 0
  )::int`;
}

export function sqlBillableTripCondition(alias = 'trip'): string {
  return `(
    (
      ${alias}.status = 'completed'
      AND ${alias}.completed_at IS NOT NULL
    )
    OR (
      ${alias}.status = 'cancelled'
      AND ${alias}.false_maneuver = true
    )
  )
  AND COALESCE(${alias}.has_client_billing, true) = true
  AND COALESCE(${alias}.client_charge, 0) > 0`;
}

export function sqlTripClientCharge(alias = 'trip'): string {
  return `COALESCE(${alias}.client_charge, 0)::float`;
}

/** Suma de abonos; si no hay filas y `client_collected_at` está set, asume cobro total (legacy). */
/** Pre-agrega cobros por maniobra; usar con `LEFT JOIN trip_paid tp ON tp.trip_id = …`. */
export function sqlTripPaidByTripCte(
  schema: string,
  companyParam = '$1',
): string {
  return `trip_paid AS (
    SELECT
      p.trip_id,
      SUM(p.amount)::float AS paid_amount
    FROM ${schema}.trip_client_payments p
    WHERE p.company_id = ${companyParam}
    GROUP BY p.trip_id
  )`;
}

export function sqlTripClientPaidFromJoin(
  tripAlias = 'trip',
  paidAlias = 'tp',
): string {
  const charge = sqlTripClientCharge(tripAlias);
  return `LEAST(
    ${charge},
    COALESCE(${paidAlias}.paid_amount, 0)
    + CASE
        WHEN ${tripAlias}.client_collected_at IS NOT NULL
          AND ${paidAlias}.trip_id IS NULL
        THEN ${charge}
        ELSE 0
      END
  )`;
}

export function sqlTripClientReceivableFromJoin(
  tripAlias = 'trip',
  paidAlias = 'tp',
): string {
  const charge = sqlTripClientCharge(tripAlias);
  const paid = sqlTripClientPaidFromJoin(tripAlias, paidAlias);
  return `GREATEST(0, (${charge}) - (${paid}))`;
}

/** Solo para expresiones correlacionadas puntuales; en lecturas masivas preferir CTE + join. */
export function sqlTripClientPaidAmount(alias: string, schema: string): string {
  const charge = sqlTripClientCharge(alias);
  return `LEAST(${charge}, (
    COALESCE((
      SELECT SUM(p.amount)::float
      FROM ${schema}.trip_client_payments p
      WHERE p.company_id = ${alias}.company_id
        AND p.trip_id = ${alias}.id
    ), 0)
    + CASE
        WHEN ${alias}.client_collected_at IS NOT NULL
          AND NOT EXISTS (
            SELECT 1
            FROM ${schema}.trip_client_payments p2
            WHERE p2.company_id = ${alias}.company_id
              AND p2.trip_id = ${alias}.id
          )
        THEN ${charge}
        ELSE 0
      END
  ))`;
}

export function sqlTripClientReceivable(alias: string, schema: string): string {
  const charge = sqlTripClientCharge(alias);
  const paid = sqlTripClientPaidAmount(alias, schema);
  return `GREATEST(0, (${charge}) - (${paid}))`;
}

export function sqlOperationalDateFromTimestamptz(column: string): string {
  return `(${column} AT TIME ZONE '${OPERATIONAL_TZ}')::date`;
}

export function sqlTripIncomeEventLabel(alias = 'trip'): string {
  return `CONCAT(
    COALESCE(NULLIF(TRIM(${alias}.client_name), ''), 'Sin cliente'),
    CASE
      WHEN NULLIF(TRIM(${alias}.maneuver_code), '') IS NOT NULL
      THEN CONCAT(' · ', TRIM(${alias}.maneuver_code))
      ELSE ''
    END
  )`;
}