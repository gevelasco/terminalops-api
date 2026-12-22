import {
  addDaysYmd,
  operationalYmd,
} from './client-balance-operational-date.util';
import { parseMoney } from './client-balance-money.util';
import {
  tripCollectedAmountFromPayments,
  tripCreditReceivableWithPayments,
  type ClientBalancePaymentRow,
} from './client-balance-payments.util';
import {
  isTripBillableForReporting,
  isTripClientCollected,
  tripDueDate,
  tripKm,
  tripRevenue,
  tripResolvedDirectCost,
  type ClientBalanceExpenseRow,
  type ClientBalanceTripRow,
  type ClientBalanceTripStatus,
} from './client-balance-trip.util';

export type ClientPaymentDueBadgeVariant =
  | 'success'
  | 'warning'
  | 'danger'
  | 'neutral';

export interface ClientManeuverStatusCountsDto {
  completed: number;
  inTransit: number;
  scheduled: number;
  cancelled: number;
  total: number;
}

export interface ClientUpcomingPaymentRowDto {
  tripId: string;
  maneuverCode: string;
  dueYmd: string;
  dueLabel: string;
  /** Saldo pendiente de la maniobra. */
  amount: number;
  /** Monto pactado (`client_charge`). */
  chargeAmount: number;
  /** Suma de abonos aplicados a la maniobra. */
  paidAmount: number;
  badgeVariant: ClientPaymentDueBadgeVariant;
  statusHint: string;
}

export interface ClientPaymentHistoryRowDto {
  paymentId?: string;
  tripId: string;
  maneuverCode: string;
  dueYmd: string;
  dueLabel: string;
  collectedYmd: string;
  collectedLabel: string;
  amount: number;
  delayDays: number;
  /** `installment` = abono parcial; `settlement` = liquidación del saldo. */
  paymentKind?: 'installment' | 'settlement';
  destinationLocality?: string;
  destinationCityMunicipality?: string;
  originLocality?: string;
  originCityMunicipality?: string;
  departureAt?: string | null;
  plannedDepartureAt?: string;
  operationType?: string;
}

export interface ClientBalanceSummaryDto {
  hasTrips: boolean;
  hasBillable: boolean;
  statusCounts: ClientManeuverStatusCountsDto;
  completedCount: number;
  totalKm: number;
  collected: number;
  receivable: number;
  totalRevenue: number;
  directCost: number;
  margin: number;
  marginPct: number;
  nextDueYmd: string | null;
  nextDueLabel: string;
  nextDueBadgeVariant: ClientPaymentDueBadgeVariant;
  upcomingPayments: ClientUpcomingPaymentRowDto[];
  paymentHistory: ClientPaymentHistoryRowDto[];
  avgDelayDays: number | null;
  volumeMonthsWindow: number;
  volumeBillableCount: number;
  volumeAllCount: number;
  volumeManeuversPerMonth: number;
  volumeBilledPerMonth: number;
  volumeOperationalPerMonth: number;
  volumeProfitPerMonth: number;
}

export interface ClientBalancePeriodSummaryDto {
  from: string;
  to: string;
  paymentHistory: ClientPaymentHistoryRowDto[];
  statusCounts: ClientManeuverStatusCountsDto;
  completedCount: number;
  totalKm: number;
  volumeMonthsWindow: number;
  volumeBillableCount: number;
  volumeAllCount: number;
  volumeManeuversPerMonth: number;
  volumeBilledPerMonth: number;
  volumeOperationalPerMonth: number;
  volumeProfitPerMonth: number;
}

export type ClientCommercialHealthDto =
  | 'watch_list'
  | 'good_standing'
  | 'restricted';

/** Campos de cartera que pintan las tarjetas del tab Clientes. */
export type ClientBalanceOverviewCardSummaryDto = {
  hasTrips: boolean;
  completedCount: number;
  receivable: number;
  nextDueYmd: string | null;
  upcomingPayments: ClientUpcomingPaymentRowDto[];
};

export interface ClientBalanceOverviewItemDto {
  clientId: string;
  name: string;
  commercialHealth: ClientCommercialHealthDto;
  summary: ClientBalanceOverviewCardSummaryDto;
}

export interface ClientBalanceOverviewResponseDto {
  asOf: string;
  items: ClientBalanceOverviewItemDto[];
}

function tripMatchesClient(trip: ClientBalanceTripRow, clientId: string): boolean {
  const id = clientId.trim();
  if (!id) {
    return false;
  }
  return trip.clientId.trim() === id;
}

function dateLabel(ymd: string): string {
  const date = new Date(`${ymd}T12:00:00`);
  if (Number.isNaN(date.getTime())) {
    return ymd;
  }
  return new Intl.DateTimeFormat('es-MX', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  }).format(date);
}

function dateLabelFromIso(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return iso;
  }
  return new Intl.DateTimeFormat('es-MX', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  }).format(date);
}

function dueBadgeVariant(
  dueYmd: string,
  asOfYmd: string,
): ClientPaymentDueBadgeVariant {
  if (dueYmd < asOfYmd) {
    return 'danger';
  }
  if (dueYmd <= addDaysYmd(asOfYmd, 7)) {
    return 'warning';
  }
  return 'success';
}

function dueStatusHint(dueYmd: string, asOfYmd: string): string {
  if (dueYmd < asOfYmd) {
    return 'Vencido';
  }
  if (dueYmd <= addDaysYmd(asOfYmd, 7)) {
    return 'Vence pronto';
  }
  return 'Programado';
}

function countByStatus(
  trips: readonly ClientBalanceTripRow[],
): ClientManeuverStatusCountsDto {
  const counts: Record<ClientBalanceTripStatus, number> = {
    completed: 0,
    in_transit: 0,
    scheduled: 0,
    cancelled: 0,
  };
  for (const trip of trips) {
    counts[trip.status] = (counts[trip.status] ?? 0) + 1;
  }
  return {
    completed: counts.completed,
    inTransit: counts.in_transit,
    scheduled: counts.scheduled,
    cancelled: counts.cancelled,
    total: trips.length,
  };
}

function completedBillableManeuvers(
  trips: readonly ClientBalanceTripRow[],
): ClientBalanceTripRow[] {
  return trips.filter(
    (trip) =>
      trip.status === 'completed' && isTripBillableForReporting(trip),
  );
}

/** Una entrada por código de maniobra (los abonos no crean viajes extra). */
function completedBillableManeuverCount(
  trips: readonly ClientBalanceTripRow[],
): number {
  const seen = new Set<string>();
  let count = 0;
  for (const trip of completedBillableManeuvers(trips)) {
    const key = trip.maneuverCode.trim() || trip.id.trim();
    if (!key || seen.has(key)) {
      continue;
    }
    seen.add(key);
    count += 1;
  }
  return count;
}

function paymentHistoryTripHintDto(
  trip: ClientBalanceTripRow,
): Pick<
  ClientPaymentHistoryRowDto,
  | 'destinationLocality'
  | 'destinationCityMunicipality'
  | 'originLocality'
  | 'originCityMunicipality'
  | 'departureAt'
  | 'plannedDepartureAt'
  | 'operationType'
> {
  const destinationLocality = (trip.destinationLocality ?? '').trim();
  const destinationCityMunicipality = (trip.destinationCityMunicipality ?? '').trim();
  const originLocality = (trip.originLocality ?? '').trim();
  const originCityMunicipality = (trip.originCityMunicipality ?? '').trim();
  const departureAt = (trip.departureAt ?? '').trim() || null;
  const plannedDepartureAt = (trip.plannedDepartureAt ?? '').trim();
  const operationType = (trip.operationType ?? '').trim();
  return {
    ...(destinationLocality ? { destinationLocality } : {}),
    ...(destinationCityMunicipality ? { destinationCityMunicipality } : {}),
    ...(originLocality ? { originLocality } : {}),
    ...(originCityMunicipality ? { originCityMunicipality } : {}),
    ...(departureAt ? { departureAt } : {}),
    ...(plannedDepartureAt ? { plannedDepartureAt } : {}),
    ...(operationType ? { operationType } : {}),
  };
}

export function deriveClientCommercialHealthFromSummary(
  summary: ClientBalanceSummaryDto,
): ClientCommercialHealthDto {
  if (!summary.hasTrips) {
    return 'watch_list';
  }
  const hasOverdue = summary.upcomingPayments.some(
    (row) => row.badgeVariant === 'danger',
  );
  if (hasOverdue) {
    return 'restricted';
  }
  return 'good_standing';
}

function paymentsForClientTrips(
  trips: readonly ClientBalanceTripRow[],
  payments: readonly ClientBalancePaymentRow[] | undefined,
): ClientBalancePaymentRow[] {
  const list = payments ?? [];
  const tripIds = new Set(trips.map((t) => t.id.trim()));
  return list.filter((p) => tripIds.has(p.tripId.trim()));
}

export function buildClientBalanceSummary(
  clientId: string,
  trips: readonly ClientBalanceTripRow[],
  expenses: readonly ClientBalanceExpenseRow[] = [],
  payments: readonly ClientBalancePaymentRow[] = [],
  asOf: Date = new Date(),
): ClientBalanceSummaryDto {
  const subset = trips.filter((trip) => tripMatchesClient(trip, clientId));
  const billable = subset.filter((trip) => isTripBillableForReporting(trip));
  const completedBillable = completedBillableManeuvers(subset);
  const asOfYmd = operationalYmd(asOf);
  const scopedPayments = paymentsForClientTrips(subset, payments);

  const collected = billable.reduce(
    (sum, trip) => sum + tripCollectedAmountFromPayments(trip, scopedPayments),
    0,
  );
  const receivable = billable.reduce(
    (sum, trip) => sum + tripCreditReceivableWithPayments(trip, scopedPayments),
    0,
  );
  const totalRevenue = billable.reduce((sum, trip) => sum + tripRevenue(trip), 0);
  const directCost = billable.reduce(
    (sum, trip) => sum + tripResolvedDirectCost(trip, expenses),
    0,
  );
  const margin = totalRevenue - directCost;
  const marginPct =
    totalRevenue > 0 ? Math.round((margin / totalRevenue) * 100) : 0;
  const totalKm = completedBillable.reduce((sum, trip) => sum + tripKm(trip), 0);

  const paymentHistory: ClientPaymentHistoryRowDto[] = [];
  const delayDaysSamples: number[] = [];

  const tripById = new Map(billable.map((trip) => [trip.id, trip]));

  for (const trip of billable) {
    const charge = tripRevenue(trip);
    const tripPayments = scopedPayments
      .filter((p) => p.tripId === trip.id)
      .sort((a, b) => a.paidAt.localeCompare(b.paidAt));
    let cumulative = 0;
    const due = tripDueDate(trip);
    const dueYmdDefault = due ? operationalYmd(due) : asOfYmd;
    for (const payment of tripPayments) {
      cumulative += payment.amount;
      const collectedDate = new Date(payment.paidAt);
      const collectedYmd = operationalYmd(collectedDate);
      let delayDays = 0;
      if (due) {
        const diffMs = collectedDate.getTime() - due.getTime();
        delayDays = Math.round(diffMs / 86400000);
        delayDaysSamples.push(delayDays);
      }
      paymentHistory.push({
        paymentId: payment.id,
        tripId: trip.id,
        maneuverCode: trip.maneuverCode,
        dueYmd: dueYmdDefault,
        dueLabel: dateLabel(dueYmdDefault),
        collectedYmd,
        collectedLabel: dateLabelFromIso(payment.paidAt),
        amount: payment.amount,
        delayDays,
        paymentKind:
          cumulative >= charge - 0.004 ? 'settlement' : 'installment',
        ...paymentHistoryTripHintDto(trip),
      });
    }
  }

  for (const trip of billable) {
    const due = tripDueDate(trip);
    const tripPaymentRows = scopedPayments.filter((p) => p.tripId === trip.id);
    if (
      tripPaymentRows.length === 0 &&
      isTripClientCollected(trip)
    ) {
      const iso = (trip.clientCollectedAt ?? '').trim();
      if (!iso) {
        continue;
      }
      const collectedDate = new Date(iso);
      const collectedYmd = operationalYmd(collectedDate);
      const dueYmd = due ? operationalYmd(due) : asOfYmd;
      let delayDays = 0;
      if (due) {
        const diffMs = collectedDate.getTime() - due.getTime();
        delayDays = Math.round(diffMs / 86400000);
        delayDaysSamples.push(delayDays);
      }
      paymentHistory.push({
        tripId: trip.id,
        maneuverCode: trip.maneuverCode,
        dueYmd,
        dueLabel: dateLabel(dueYmd),
        collectedYmd,
        collectedLabel: dateLabelFromIso(iso),
        amount: tripRevenue(trip),
        delayDays,
        paymentKind: 'settlement',
        ...paymentHistoryTripHintDto(trip),
      });
    } else if (due) {
      const remaining = tripCreditReceivableWithPayments(trip, scopedPayments);
      if (remaining <= 0) {
        continue;
      }
      const diffMs = asOf.getTime() - due.getTime();
      const overdueDays = Math.round(diffMs / 86400000);
      if (overdueDays > 0) {
        delayDaysSamples.push(overdueDays);
      }
    }
  }
  paymentHistory.sort((a, b) => b.collectedYmd.localeCompare(a.collectedYmd));

  const avgDelayDays =
    delayDaysSamples.length > 0
      ? Math.round(
          (delayDaysSamples.reduce((s, d) => s + d, 0) / delayDaysSamples.length) * 10,
        ) / 10
      : null;

  const upcomingPayments: ClientUpcomingPaymentRowDto[] = [];
  let nextDueYmd: string | null = null;

  for (const trip of billable) {
    const chargeAmount = tripRevenue(trip);
    const paidAmount = tripCollectedAmountFromPayments(trip, scopedPayments);
    const amount = tripCreditReceivableWithPayments(trip, scopedPayments);
    if (amount <= 0) {
      continue;
    }
    const due = tripDueDate(trip);
    const dueYmd = due ? operationalYmd(due) : asOfYmd;
    if (!nextDueYmd || dueYmd < nextDueYmd) {
      nextDueYmd = dueYmd;
    }
    upcomingPayments.push({
      tripId: trip.id,
      maneuverCode: trip.maneuverCode,
      dueYmd,
      dueLabel: dateLabel(dueYmd),
      amount,
      chargeAmount,
      paidAmount,
      badgeVariant: dueBadgeVariant(dueYmd, asOfYmd),
      statusHint: dueStatusHint(dueYmd, asOfYmd),
    });
  }
  upcomingPayments.sort((a, b) => a.dueYmd.localeCompare(b.dueYmd));

  const nextDueBadgeVariant = nextDueYmd
    ? dueBadgeVariant(nextDueYmd, asOfYmd)
    : 'neutral';

  return {
    hasTrips: subset.length > 0,
    hasBillable: billable.length > 0,
    statusCounts: countByStatus(subset),
    completedCount: completedBillableManeuverCount(subset),
    totalKm: Math.round(totalKm),
    collected,
    receivable,
    totalRevenue,
    directCost,
    margin,
    marginPct,
    nextDueYmd,
    nextDueLabel: nextDueYmd ? dateLabel(nextDueYmd) : '—',
    nextDueBadgeVariant,
    upcomingPayments,
    paymentHistory,
    avgDelayDays,
    ...computeVolumeSummary(subset, billable),
  };
}

function computeVolumeSummary(
  allForClient: readonly ClientBalanceTripRow[],
  billable: readonly ClientBalanceTripRow[],
): {
  volumeMonthsWindow: number;
  volumeBillableCount: number;
  volumeAllCount: number;
  volumeManeuversPerMonth: number;
  volumeBilledPerMonth: number;
  volumeOperationalPerMonth: number;
  volumeProfitPerMonth: number;
} {
  const volumeAllCount = allForClient.length;
  const volumeBillableCount = billable.length;

  if (volumeBillableCount === 0) {
    return {
      volumeMonthsWindow: 0,
      volumeBillableCount,
      volumeAllCount,
      volumeManeuversPerMonth: 0,
      volumeBilledPerMonth: 0,
      volumeOperationalPerMonth: 0,
      volumeProfitPerMonth: 0,
    };
  }

  let billedTotal = 0;
  let opsTotal = 0;

  for (const trip of billable) {
    billedTotal += tripRevenue(trip);
    opsTotal +=
      parseMoney(trip.dieselAmount) +
      parseMoney(trip.casetasAmount) +
      parseMoney(trip.operatorQuota) +
      parseMoney(trip.perDiemAmount);
  }

  const volumeBilledPerMonth = Math.round(billedTotal);
  const volumeOperationalPerMonth = Math.round(opsTotal);
  const volumeProfitPerMonth = volumeBilledPerMonth - volumeOperationalPerMonth;

  return {
    volumeMonthsWindow: 0,
    volumeBillableCount,
    volumeAllCount,
    volumeManeuversPerMonth: volumeBillableCount,
    volumeBilledPerMonth,
    volumeOperationalPerMonth,
    volumeProfitPerMonth,
  };
}

export function buildClientBalancePeriodSummary(
  clientId: string,
  trips: readonly ClientBalanceTripRow[],
  expenses: readonly ClientBalanceExpenseRow[],
  from: string,
  to: string,
  payments: readonly ClientBalancePaymentRow[] = [],
  asOf: Date = new Date(),
): ClientBalancePeriodSummaryDto {
  const asOfYmd = operationalYmd(asOf);
  const allForClient = trips.filter((t) => tripMatchesClient(t, clientId));

  const inPeriod = allForClient.filter((t) => {
    const iso = (t.createdAt ?? '').trim();
    if (!iso) return false;
    const ymd = operationalYmd(new Date(iso));
    return ymd >= from && ymd <= to;
  });

  const billable = inPeriod.filter((t) => isTripBillableForReporting(t));
  const completedBillableInPeriod = completedBillableManeuvers(inPeriod);

  const scopedPayments = paymentsForClientTrips(allForClient, payments);
  const tripById = new Map(allForClient.map((t) => [t.id, t]));

  const paymentHistory: ClientPaymentHistoryRowDto[] = [];
  const billableForHistory = allForClient.filter((t) =>
    isTripBillableForReporting(t),
  );
  for (const trip of billableForHistory) {
    const charge = tripRevenue(trip);
    const tripPayments = scopedPayments
      .filter((p) => p.tripId === trip.id)
      .sort((a, b) => a.paidAt.localeCompare(b.paidAt));
    let cumulative = 0;
    const due = tripDueDate(trip);
    const dueYmdDefault = due ? operationalYmd(due) : asOfYmd;
    for (const payment of tripPayments) {
      cumulative += payment.amount;
      const collectedDate = new Date(payment.paidAt);
      const collectedYmd = operationalYmd(collectedDate);
      if (collectedYmd < from || collectedYmd > to) {
        continue;
      }
      const delayDays = due
        ? Math.round((collectedDate.getTime() - due.getTime()) / 86_400_000)
        : 0;
      paymentHistory.push({
        paymentId: payment.id,
        tripId: trip.id,
        maneuverCode: trip.maneuverCode,
        dueYmd: dueYmdDefault,
        dueLabel: dateLabel(dueYmdDefault),
        collectedYmd,
        collectedLabel: dateLabelFromIso(payment.paidAt),
        amount: payment.amount,
        delayDays,
        paymentKind:
          cumulative >= charge - 0.004 ? 'settlement' : 'installment',
        ...paymentHistoryTripHintDto(trip),
      });
    }
  }

  for (const trip of allForClient) {
    const tripPayments = scopedPayments.filter((p) => p.tripId === trip.id);
    if (tripPayments.length > 0 || !isTripClientCollected(trip)) {
      continue;
    }
    const iso = (trip.clientCollectedAt ?? '').trim();
    if (!iso) {
      continue;
    }
    const collectedYmd = operationalYmd(new Date(iso));
    if (collectedYmd < from || collectedYmd > to) {
      continue;
    }
    const due = tripDueDate(trip);
    const dueYmd = due ? operationalYmd(due) : collectedYmd;
    const collectedDate = new Date(`${collectedYmd}T12:00:00`);
    const dueDate = new Date(`${dueYmd}T12:00:00`);
    const delayDays = Math.round((collectedDate.getTime() - dueDate.getTime()) / 86_400_000);
    paymentHistory.push({
      tripId: trip.id,
      maneuverCode: trip.maneuverCode,
      dueYmd,
      dueLabel: dateLabel(dueYmd),
      collectedYmd,
      collectedLabel: dateLabelFromIso(iso),
      amount: tripRevenue(trip),
      delayDays,
      paymentKind: 'settlement',
      ...paymentHistoryTripHintDto(trip),
    });
  }
  paymentHistory.sort((a, b) => b.collectedYmd.localeCompare(a.collectedYmd));

  const tripIdsWithCobrosInPeriod = new Set(
    paymentHistory.map((row) => row.tripId),
  );
  const billableWithCobrosInPeriod =
    tripIdsWithCobrosInPeriod.size > 0
      ? allForClient.filter(
          (t) =>
            isTripBillableForReporting(t) &&
            tripIdsWithCobrosInPeriod.has(t.id),
        )
      : billable;
  const volumeScope =
    tripIdsWithCobrosInPeriod.size > 0 ? billableWithCobrosInPeriod : inPeriod;

  return {
    from,
    to,
    paymentHistory,
    statusCounts: countByStatus(inPeriod),
    completedCount: completedBillableManeuverCount(inPeriod),
    totalKm: Math.round(
      completedBillableInPeriod.reduce((sum, t) => sum + tripKm(t), 0),
    ),
    ...computeVolumeSummary(volumeScope, billableWithCobrosInPeriod),
  };
}

export function toBalanceOverviewCardSummary(
  summary: ClientBalanceSummaryDto,
): ClientBalanceOverviewCardSummaryDto {
  return {
    hasTrips: summary.hasTrips,
    completedCount: summary.completedCount,
    receivable: summary.receivable,
    nextDueYmd: summary.nextDueYmd,
    upcomingPayments: summary.upcomingPayments,
  };
}

export function toBalanceOverviewItem(
  clientId: string,
  name: string,
  summary: ClientBalanceSummaryDto,
): ClientBalanceOverviewItemDto {
  return {
    clientId,
    name,
    commercialHealth: deriveClientCommercialHealthFromSummary(summary),
    summary: toBalanceOverviewCardSummary(summary),
  };
}

export function buildClientBalanceOverview(
  clients: readonly { id: string; name: string }[],
  trips: readonly ClientBalanceTripRow[],
  expenses: readonly ClientBalanceExpenseRow[],
  asOf: Date = new Date(),
): ClientBalanceOverviewResponseDto {
  const items: ClientBalanceOverviewItemDto[] = [...clients]
    .map((client) => ({
      id: String(client.id).trim(),
      name: client.name.trim() || 'Sin nombre',
    }))
    .filter((client) => client.id.length > 0)
    .sort((a, b) => a.name.localeCompare(b.name, 'es'))
    .map((client) =>
      toBalanceOverviewItem(
        client.id,
        client.name,
        buildClientBalanceSummary(client.id, trips, expenses, [], asOf),
      ),
    );

  return {
    asOf: asOf.toISOString(),
    items,
  };
}
