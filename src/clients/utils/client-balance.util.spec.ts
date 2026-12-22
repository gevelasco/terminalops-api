import {
  buildClientBalancePeriodSummary,
  buildClientBalanceSummary,
  deriveClientCommercialHealthFromSummary,
  toBalanceOverviewItem,
} from './client-balance.util';
import type {
  ClientBalanceExpenseRow,
  ClientBalanceTripRow,
} from './client-balance-trip.util';

function trip(
  partial: Partial<ClientBalanceTripRow> & Pick<ClientBalanceTripRow, 'id' | 'clientId'>,
): ClientBalanceTripRow {
  return {
    maneuverCode: 'TST-001',
    status: 'completed',
    hasClientBilling: true,
    falseManeuver: false,
    clientCharge: '10000',
    clientCollectedAt: null,
    creditDays: 15,
    dieselAmount: '1000',
    casetasAmount: '0',
    operatorQuota: '0',
    perDiemAmount: '0',
    operationalDistanceKm: 120,
    returnAt: '2026-06-01T18:00:00.000Z',
    plannedCompletionAt: '2026-06-01T18:00:00.000Z',
    createdAt: '2026-06-01T00:00:00.000Z',
    destinationLocality: null,
    destinationCityMunicipality: null,
    originLocality: null,
    originCityMunicipality: null,
    departureAt: null,
    plannedDepartureAt: null,
    operationType: null,
    ...partial,
  };
}

describe('client-balance.util', () => {
  it('completedCount deduplica por código de maniobra', () => {
    const trips: ClientBalanceTripRow[] = [
      trip({ id: '1', clientId: '7', maneuverCode: 'CG-0005', status: 'completed' }),
      trip({ id: '2', clientId: '7', maneuverCode: 'CG-0005', status: 'completed' }),
      trip({ id: '3', clientId: '7', maneuverCode: 'CG-0004', status: 'completed' }),
    ];
    const summary = buildClientBalanceSummary('7', trips, [], []);
    expect(summary.completedCount).toBe(2);
  });

  it('completedCount excluye completadas sin cobro al cliente', () => {
    const trips: ClientBalanceTripRow[] = [
      trip({ id: '1', clientId: '7', status: 'completed', clientCharge: '5000' }),
      trip({
        id: '2',
        clientId: '7',
        status: 'completed',
        hasClientBilling: false,
        clientCharge: '0',
      }),
    ];
    const summary = buildClientBalanceSummary('7', trips, [], []);
    expect(summary.completedCount).toBe(1);
  });

  it('calcula cartera pendiente y estatus comercial', () => {
    const trips: ClientBalanceTripRow[] = [
      trip({ id: '1', clientId: '7', clientCharge: '5000' }),
    ];
    const summary = buildClientBalanceSummary(
      '7',
      trips,
      [],
      [],
      new Date('2026-06-10T12:00:00.000Z'),
    );

    expect(summary.receivable).toBe(5000);
    expect(summary.collected).toBe(0);
    expect(deriveClientCommercialHealthFromSummary(summary)).toBe('good_standing');
  });

  it('serializa overview de tarjeta sin historial ni volumen', () => {
    const summary = buildClientBalanceSummary(
      '7',
      [trip({ id: '1', clientId: '7', clientCharge: '5000' })],
      [],
      [],
      new Date('2026-06-10T12:00:00.000Z'),
    );
    const item = toBalanceOverviewItem('7', 'Cliente Demo', summary);
    expect(item.name).toBe('Cliente Demo');
    expect(item.summary.receivable).toBe(5000);
    expect(item.summary.upcomingPayments.length).toBe(1);
    expect(item.summary).not.toHaveProperty('paymentHistory');
    expect(item.summary).not.toHaveProperty('totalKm');
  });

  it('volumen del periodo suma totales (sin promedio mensual)', () => {
    const trips: ClientBalanceTripRow[] = [
      trip({
        id: '1',
        clientId: '7',
        clientCharge: '51000',
        createdAt: '2026-01-15T00:00:00.000Z',
      }),
      trip({
        id: '2',
        clientId: '7',
        clientCharge: '55000',
        createdAt: '2026-03-15T00:00:00.000Z',
        dieselAmount: '2000',
      }),
    ];
    const period = buildClientBalancePeriodSummary(
      '7',
      trips,
      [],
      '2026-01-01',
      '2026-12-31',
    );
    expect(period.volumeBilledPerMonth).toBe(106_000);
    expect(period.volumeOperationalPerMonth).toBe(3000);
    expect(period.volumeProfitPerMonth).toBe(103_000);
    expect(period.volumeMonthsWindow).toBe(0);
    expect(period.volumeBillableCount).toBe(2);
  });

  it('usa gastos de ledger cuando cubren rubros programados', () => {
    const trips: ClientBalanceTripRow[] = [
      trip({
        id: '2',
        clientId: '8',
        clientCollectedAt: '2026-06-10T12:00:00.000Z',
      }),
    ];
    const expenses: ClientBalanceExpenseRow[] = [
      { tripId: '2', kind: 'fuel', amount: 2500 },
    ];
    const summary = buildClientBalanceSummary('8', trips, expenses);

    expect(summary.directCost).toBe(2500);
    expect(summary.collected).toBe(10000);
  });

  it('marca abonos y liquidación por pago en el historial del periodo', () => {
    const trips: ClientBalanceTripRow[] = [
      trip({
        id: '1',
        clientId: '7',
        clientCharge: '42000',
        createdAt: '2026-11-01T00:00:00.000Z',
      }),
    ];
    const period = buildClientBalancePeriodSummary(
      '7',
      trips,
      [],
      '2026-12-01',
      '2026-12-31',
      [
        {
          id: 'p1',
          tripId: '1',
          amount: 10_000,
          paidAt: '2026-12-10T12:00:00.000Z',
        },
        {
          id: 'p2',
          tripId: '1',
          amount: 5_000,
          paidAt: '2026-12-11T12:00:00.000Z',
        },
        {
          id: 'p3',
          tripId: '1',
          amount: 27_000,
          paidAt: '2026-12-12T12:00:00.000Z',
        },
      ],
    );
    expect(period.paymentHistory.map((row) => row.paymentKind)).toEqual([
      'settlement',
      'installment',
      'installment',
    ]);
    expect(period.paymentHistory.map((row) => row.paymentId)).toEqual([
      'p3',
      'p2',
      'p1',
    ]);
    expect(period.volumeBillableCount).toBe(1);
  });
});
