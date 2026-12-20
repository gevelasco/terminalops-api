import { parseMoney } from './client-balance-money.util';
import {
  isTripBillableForReporting,
  isTripClientCollected,
  tripRevenue,
  type ClientBalanceTripRow,
} from './client-balance-trip.util';

export type ClientBalancePaymentRow = {
  id: string;
  tripId: string;
  amount: number;
  paidAt: string;
};

const MONEY_EPS = 0.004;

export function roundMoney(value: number): number {
  return Math.round(value * 100) / 100;
}

export function paymentsForTrip(
  tripId: string,
  payments: readonly ClientBalancePaymentRow[],
): ClientBalancePaymentRow[] {
  const id = tripId.trim();
  return payments.filter((row) => row.tripId.trim() === id);
}

export function tripCollectedAmountFromPayments(
  trip: ClientBalanceTripRow,
  payments: readonly ClientBalancePaymentRow[],
): number {
  if (!isTripBillableForReporting(trip)) {
    return 0;
  }
  const charge = tripRevenue(trip);
  const sum = roundMoney(
    paymentsForTrip(trip.id, payments).reduce((acc, row) => acc + row.amount, 0),
  );
  if (sum > MONEY_EPS) {
    return Math.min(charge, sum);
  }
  if (isTripClientCollected(trip)) {
    return charge;
  }
  return 0;
}

export function tripCreditReceivableWithPayments(
  trip: ClientBalanceTripRow,
  payments: readonly ClientBalancePaymentRow[],
): number {
  if (!isTripBillableForReporting(trip)) {
    return 0;
  }
  const charge = tripRevenue(trip);
  const collected = tripCollectedAmountFromPayments(trip, payments);
  return roundMoney(Math.max(0, charge - collected));
}

export function isTripFullyCollectedWithPayments(
  trip: ClientBalanceTripRow,
  payments: readonly ClientBalancePaymentRow[],
): boolean {
  return tripCreditReceivableWithPayments(trip, payments) <= MONEY_EPS;
}

export function mapTripClientPaymentEntity(row: {
  id: number;
  tripId: number;
  amount: string | number;
  paidAt: Date;
}): ClientBalancePaymentRow {
  return {
    id: String(row.id),
    tripId: String(row.tripId),
    amount: roundMoney(parseMoney(row.amount)),
    paidAt: row.paidAt.toISOString(),
  };
}