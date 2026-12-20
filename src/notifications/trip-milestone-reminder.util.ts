import type { Trip } from 'src/trips/entities/trip.entity';
import {
  tripOperativeArrivalAt,
  tripOperativeCompletionAt,
  tripOperativeDepartureAt,
} from 'src/trips/trip-operative-schedule.util';

export type TripMilestoneReminderId =
  | 'load'
  | 'departure'
  | 'arrival'
  | 'completion'
  | 'empty_delivery';

export type TripMilestoneReminderPhase = 'ahead' | 'due';

const ONE_HOUR_MS = 60 * 60 * 1000;

/**
 * Margen interno solo para el cron (≈5 ticks de 1 min): captura el aviso
 * "en el momento" sin mantener la maniobra en el barrido durante una hora.
 * El usuario sigue recibiendo como máximo un ahead + un due por hito.
 */
export const TRIP_MILESTONE_DUE_CATCHUP_MS = 5 * 60 * 1000;

export const TRIP_MILESTONE_REMINDER_KIND: Record<
  TripMilestoneReminderId,
  string
> = {
  load: 'trip.reminder.load',
  departure: 'trip.reminder.departure',
  arrival: 'trip.reminder.arrival',
  completion: 'trip.reminder.completion',
  empty_delivery: 'trip.reminder.empty_delivery',
};

export const TRIP_MILESTONE_UI_LABEL: Record<TripMilestoneReminderId, string> = {
  load: 'Carga',
  departure: 'Salida',
  arrival: 'Cita cliente',
  completion: 'Llegada origen',
  empty_delivery: 'Entrega de vacío',
};

function tripManeuverSubject(trip: Trip): string {
  const code = trip.maneuverCode?.trim() || `M-${trip.id}`;
  const client = trip.clientName?.trim() || 'Sin cliente';
  return `${code} · ${client}`;
}

export function tripMilestoneReminderDedupeKey(
  tripId: number,
  milestone: TripMilestoneReminderId,
  phase: TripMilestoneReminderPhase,
  eventAtIso: string,
): string {
  return `trip_milestone:${tripId}:${milestone}:${phase}:${eventAtIso}`;
}

/**
 * Aviso preventivo: desde T−1h hasta el instante del hito (exclusive).
 */
export function isInTripMilestoneAheadWindow(
  eventAt: Date,
  nowMs: number,
): boolean {
  const eventMs = eventAt.getTime();
  if (!Number.isFinite(eventMs) || eventMs <= nowMs) {
    return false;
  }
  const remindAt = eventMs - ONE_HOUR_MS;
  return nowMs >= remindAt;
}

/** Aviso en el momento: desde el hito hasta T + margen corto de reintento del cron. */
export function isInTripMilestoneDueWindow(
  eventAt: Date,
  nowMs: number,
): boolean {
  const eventMs = eventAt.getTime();
  if (!Number.isFinite(eventMs) || nowMs < eventMs) {
    return false;
  }
  return nowMs <= eventMs + TRIP_MILESTONE_DUE_CATCHUP_MS;
}

/** @deprecated Usar isInTripMilestoneAheadWindow */
export function isInTripMilestoneReminderWindow(
  eventAt: Date,
  nowMs: number,
): boolean {
  return isInTripMilestoneAheadWindow(eventAt, nowMs);
}

function milestoneReminderTitle(
  milestone: TripMilestoneReminderId,
  phase: TripMilestoneReminderPhase,
  trip: Trip,
): string {
  const label = TRIP_MILESTONE_UI_LABEL[milestone];
  if (phase === 'ahead') {
    if (milestone === 'load') {
      const place = trip.loadPlace?.trim();
      return place
        ? `${label} en aproximadamente 1 hora · ${place}`
        : `${label} en aproximadamente 1 hora`;
    }
    return `${label} en aproximadamente 1 hora`;
  }
  if (milestone === 'load') {
    const place = trip.loadPlace?.trim();
    return place
      ? `${label} — hora programada · ${place}`
      : `${label} — hora programada`;
  }
  return `${label} — hora programada`;
}

type MilestoneCandidate = {
  id: TripMilestoneReminderId;
  at: Date | null | undefined;
};

function includeLoadMilestone(trip: Trip): boolean {
  if (!trip.loadDate) {
    return false;
  }
  const status = trip.status?.trim();
  return status === 'scheduled' || status === 'in_transit';
}

function milestonesForTrip(trip: Trip): MilestoneCandidate[] {
  const status = trip.status?.trim();
  const items: MilestoneCandidate[] = [];

  if (includeLoadMilestone(trip)) {
    items.push({ id: 'load', at: trip.loadDate });
  }
  if (status === 'scheduled' || status === 'in_transit') {
    items.push({ id: 'departure', at: tripOperativeDepartureAt(trip) });
    items.push({ id: 'arrival', at: tripOperativeArrivalAt(trip) });
    items.push({ id: 'completion', at: tripOperativeCompletionAt(trip) });
  }
  if (trip.emptyDeliveryAt && trip.emptyDeliveryPlace?.trim()) {
    items.push({ id: 'empty_delivery', at: trip.emptyDeliveryAt });
  }
  return items;
}

export function tripMilestoneRemindersDue(
  trip: Trip,
  nowMs: number,
): Array<{
  milestone: TripMilestoneReminderId;
  phase: TripMilestoneReminderPhase;
  kind: string;
  title: string;
  subjectLabel: string;
  eventAt: Date;
  dedupeKey: string;
}> {
  if (trip.status !== 'scheduled' && trip.status !== 'in_transit') {
    return [];
  }
  const subjectLabel = tripManeuverSubject(trip);
  const out: Array<{
    milestone: TripMilestoneReminderId;
    phase: TripMilestoneReminderPhase;
    kind: string;
    title: string;
    subjectLabel: string;
    eventAt: Date;
    dedupeKey: string;
  }> = [];

  for (const { id, at } of milestonesForTrip(trip)) {
    if (!at || !(at instanceof Date) || Number.isNaN(at.getTime())) {
      continue;
    }
    const eventAtIso = at.toISOString();
    const phases: TripMilestoneReminderPhase[] = [];
    if (isInTripMilestoneAheadWindow(at, nowMs)) {
      phases.push('ahead');
    }
    if (isInTripMilestoneDueWindow(at, nowMs)) {
      phases.push('due');
    }
    for (const phase of phases) {
      out.push({
        milestone: id,
        phase,
        kind: TRIP_MILESTONE_REMINDER_KIND[id],
        title: milestoneReminderTitle(id, phase, trip),
        subjectLabel,
        eventAt: at,
        dedupeKey: tripMilestoneReminderDedupeKey(
          trip.id,
          id,
          phase,
          eventAtIso,
        ),
      });
    }
  }
  return out;
}

/**
 * SQL: maniobras con hito en ventana ahead (próxima hora) o due (margen corto tras T).
 */
export function tripMilestoneReminderWindowSql(alias: string): string {
  const a = alias;

  const ahead = (columnExpr: string) =>
    `(${columnExpr} > :now AND ${columnExpr} <= :nowPlus1h)`;
  const due = (columnExpr: string) =>
    `(${columnExpr} <= :now AND ${columnExpr} >= :nowMinusDueCatchup)`;
  const inScanWindow = (columnExpr: string) =>
    `(${ahead(columnExpr)} OR ${due(columnExpr)})`;

  const operativeDeparture = `COALESCE(${a}.departure_at, ${a}.planned_departure_at)`;
  const operativeArrival = `COALESCE(${a}.arrived_at, ${a}.planned_arrival_at)`;
  const operativeCompletion = `COALESCE(${a}.return_at, ${a}.planned_completion_at)`;

  return `(
    (
      ${a}.load_date IS NOT NULL
      AND ${a}.status IN ('scheduled', 'in_transit')
      AND ${inScanWindow(`${a}.load_date`)}
    )
    OR ${inScanWindow(operativeDeparture)}
    OR ${inScanWindow(operativeArrival)}
    OR ${inScanWindow(operativeCompletion)}
    OR (
      ${a}.empty_delivery_at IS NOT NULL
      AND NULLIF(TRIM(${a}.empty_delivery_place), '') IS NOT NULL
      AND ${inScanWindow(`${a}.empty_delivery_at`)}
    )
  )`;
}

/** Columnas mínimas para evaluar hitos (evita hidratar la entidad completa). */
export const TRIP_MILESTONE_REMINDER_QUERY_COLUMNS = [
  'trip.id',
  'trip.companyId',
  'trip.status',
  'trip.maneuverCode',
  'trip.clientName',
  'trip.createdAt',
  'trip.loadDate',
  'trip.loadPlace',
  'trip.plannedDepartureAt',
  'trip.plannedArrivalAt',
  'trip.plannedCompletionAt',
  'trip.departureAt',
  'trip.arrivedAt',
  'trip.returnAt',
  'trip.emptyDeliveryAt',
  'trip.emptyDeliveryPlace',
] as const;