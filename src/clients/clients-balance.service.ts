import { Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, IsNull, Repository } from 'typeorm';
import { Client } from 'src/clients/entities/client.entity';
import { parseOptionalNumericId } from 'src/common/utils/tenant.util';
import { Expense } from 'src/expenses/entities/expense.entity';
import { Trip } from 'src/trips/entities/trip.entity';
import type {
  ClientBalanceOverviewItemDto,
  ClientBalanceOverviewResponseDto,
  ClientBalancePeriodSummaryDto,
  ClientBalanceSummaryDto,
} from './utils/client-balance.util';
import {
  buildClientBalancePeriodSummary,
  buildClientBalanceSummary,
  toBalanceOverviewItem,
} from './utils/client-balance.util';
import { parseMoney } from './utils/client-balance-money.util';
import {
  mapTripEntityToBalanceRow,
  type ClientBalanceExpenseRow,
} from './utils/client-balance-trip.util';
import { TripClientPaymentsService } from 'src/trips/trip-client-payments.service';
import {
  resolveTripSchema,
  sqlBillableTripCondition,
  sqlCompletedBillableManeuverDistinctCount,
  sqlTripClientReceivableFromJoin,
  sqlTripPaidByTripCte,
} from 'src/clients/utils/trip-client-collection-sql.util';

@Injectable()
export class ClientsBalanceService {
  constructor(
    @InjectRepository(Trip) private readonly tripsRepo: Repository<Trip>,
    @InjectRepository(Expense)
    private readonly expensesRepo: Repository<Expense>,
    @InjectRepository(Client) private readonly clientsRepo: Repository<Client>,
    private readonly tripClientPayments: TripClientPaymentsService,
  ) {}

  /**
   * Resumen ligero para las tarjetas del tab Balance: saldo por cobrar,
   * próximos cobros y conteos por estatus. Los conteos se agregan en SQL y
   * solo se cargan las maniobras con cobro abierto; los campos históricos
   * pesados (cobrado total, historial de pagos, volumen, margen) quedan en
   * cero aquí — el detalle por cliente los sirve `getClientBalance`.
   */
  async getBalanceOverview(
    companyId: number,
  ): Promise<ClientBalanceOverviewResponseDto> {
    const schema = resolveTripSchema(this.tripsRepo.metadata.schema);
    const billableSql = sqlBillableTripCondition('t');
    const receivableSql = sqlTripClientReceivableFromJoin('t', 'tp');

    const countsQuery: Promise<
      Array<{
        client_id: number;
        total: number;
        completed: number;
        completed_billable_maneuvers: number;
        in_transit: number;
        scheduled: number;
        cancelled: number;
        billable: number;
      }>
    > = this.tripsRepo.query(
      `
      SELECT
        t.client_id AS client_id,
        COUNT(*)::int AS total,
        COUNT(*) FILTER (WHERE t.status = 'completed')::int AS completed,
        ${sqlCompletedBillableManeuverDistinctCount('t')} AS completed_billable_maneuvers,
        COUNT(*) FILTER (WHERE t.status = 'in_transit')::int AS in_transit,
        COUNT(*) FILTER (WHERE t.status = 'scheduled')::int AS scheduled,
        COUNT(*) FILTER (WHERE t.status = 'cancelled')::int AS cancelled,
        COUNT(*) FILTER (WHERE ${billableSql})::int AS billable
      FROM ${schema}.trips t
      WHERE t.company_id = $1
        AND t.deleted_at IS NULL
        AND t.client_id IS NOT NULL
      GROUP BY t.client_id
      `,
      [companyId],
    );

    const [clients, countRows, openTripIdRows] = await Promise.all([
      this.clientsRepo.find({
        where: { companyId, isActive: true },
        select: ['id', 'name'],
        order: { name: 'ASC' },
      }),
      countsQuery,
      this.tripsRepo.query(
        `
        WITH ${sqlTripPaidByTripCte(schema, '$1')}
        SELECT t.id
        FROM ${schema}.trips t
        LEFT JOIN trip_paid tp ON tp.trip_id = t.id
        WHERE t.company_id = $1
          AND t.deleted_at IS NULL
          AND t.client_id IS NOT NULL
          AND ${billableSql}
          AND (${receivableSql}) > 0.004
        `,
        [companyId],
      ) as Promise<Array<{ id: number }>>,
    ]);

    const openTripIds = openTripIdRows
      .map((row) => Number(row.id))
      .filter((id) => id > 0);
    const openTripEntities =
      openTripIds.length > 0
        ? await this.tripsRepo.find({
            where: {
              companyId,
              id: In(openTripIds),
              deletedAt: IsNull(),
            },
            select: [
              'id',
              'clientId',
              'maneuverCode',
              'status',
              'hasClientBilling',
              'falseManeuver',
              'clientCharge',
              'clientCollectedAt',
              'creditDays',
              'dieselAmount',
              'casetasAmount',
              'operatorQuota',
              'perDiemAmount',
              'routeDistanceKm',
              'departureAt',
              'arrivedAt',
              'returnAt',
              'plannedCompletionAt',
              'createdAt',
              'destinationLocality',
              'destinationCityMunicipality',
              'originLocality',
              'originCityMunicipality',
              'departureAt',
              'plannedDepartureAt',
              'operationType',
            ],
          })
        : [];

    const openRows = openTripEntities.map((trip) =>
      mapTripEntityToBalanceRow(trip),
    );
    const openPayments = await this.tripClientPayments.listPaymentsForTripIds(
      companyId,
      openTripIds,
    );
    const countsByClientId = new Map(
      countRows.map((row) => [String(row.client_id), row]),
    );

    const asOf = new Date();
    const items: ClientBalanceOverviewItemDto[] = clients.map((client) => {
      const clientId = String(client.id);
      const base = buildClientBalanceSummary(
        clientId,
        openRows,
        [],
        openPayments,
        asOf,
      );
      const counts = countsByClientId.get(clientId);
      const summary: ClientBalanceSummaryDto = {
        ...base,
        hasTrips: (counts?.total ?? 0) > 0,
        hasBillable: (counts?.billable ?? 0) > 0,
        completedCount: counts?.completed_billable_maneuvers ?? 0,
      };
      return toBalanceOverviewItem(
        clientId,
        client.name?.trim() || 'Sin nombre',
        summary,
      );
    });

    return { asOf: asOf.toISOString(), items };
  }

  async getClientBalance(
    companyId: number,
    clientIdRef: string,
    periodFrom?: string,
    periodTo?: string,
  ): Promise<
    ClientBalanceSummaryDto & { period?: ClientBalancePeriodSummaryDto }
  > {
    const clientId = parseOptionalNumericId(clientIdRef, 'Client');
    if (clientId == null) {
      throw new NotFoundException('Client not found');
    }

    const tripEntities = await this.tripsRepo.find({
      where: { companyId, clientId, deletedAt: IsNull() },
      order: { createdAt: 'DESC' },
      select: [
        'id',
        'clientId',
        'maneuverCode',
        'status',
        'hasClientBilling',
        'falseManeuver',
        'clientCharge',
        'clientCollectedAt',
        'creditDays',
        'dieselAmount',
        'casetasAmount',
        'operatorQuota',
        'perDiemAmount',
        'routeDistanceKm',
        'departureAt',
        'arrivedAt',
        'returnAt',
        'plannedCompletionAt',
        'createdAt',
        'destinationLocality',
        'destinationCityMunicipality',
        'originLocality',
        'originCityMunicipality',
        'departureAt',
        'plannedDepartureAt',
        'operationType',
      ],
    });

    const clientExists = await this.tripsRepo.manager.query(
      `SELECT 1 FROM ${this.tripsRepo.metadata.schema}.clients WHERE id = $1 AND company_id = $2 LIMIT 1`,
      [clientId, companyId],
    );
    if (!clientExists?.length) {
      throw new NotFoundException('Client not found');
    }

    const trips = tripEntities.map((trip) => mapTripEntityToBalanceRow(trip));
    const tripIds = trips.map((trip) => Number(trip.id)).filter((id) => id > 0);
    const expenses =
      tripIds.length > 0
        ? await this.loadTripExpensesForIds(companyId, tripIds)
        : [];

    const payments = await this.tripClientPayments.listPaymentsForTripIds(
      companyId,
      tripIds,
    );

    const summary = buildClientBalanceSummary(
      String(clientId),
      trips,
      expenses,
      payments,
    );

    if (periodFrom && periodTo) {
      const period = buildClientBalancePeriodSummary(
        String(clientId),
        trips,
        expenses,
        periodFrom,
        periodTo,
        payments,
      );
      return { ...summary, period };
    }

    return summary;
  }

  async registerClientPayment(
    companyId: number,
    clientIdRef: string,
    payload: {
      amount: unknown;
      paidAt?: string;
      tripId?: string;
    },
    actor?: Parameters<TripClientPaymentsService['registerClientPayment']>[0]['actor'],
  ) {
    return this.tripClientPayments.registerClientPayment({
      companyId,
      clientIdRef,
      amountRaw: payload.amount,
      paidAtRaw: payload.paidAt,
      tripIdRef: payload.tripId,
      actor,
    });
  }

  async revertClientPayment(
    companyId: number,
    clientIdRef: string,
    paymentIdRef: string,
  ) {
    return this.tripClientPayments.revertClientPayment({
      companyId,
      clientIdRef,
      paymentIdRef,
    });
  }

  private async loadTripExpensesForIds(
    companyId: number,
    tripIds: number[],
  ): Promise<ClientBalanceExpenseRow[]> {
    const rows = await this.expensesRepo
      .createQueryBuilder('e')
      .select(['e.tripId', 'e.kind', 'e.amount'])
      .where('e.company_id = :companyId', { companyId })
      .andWhere('e.trip_id IN (:...tripIds)', { tripIds })
      .andWhere('e.discarded_at IS NULL')
      .getMany();

    return rows
      .filter((row) => row.tripId != null)
      .map((row) => ({
        tripId: String(row.tripId),
        kind: row.kind,
        amount: parseMoney(row.amount),
      }));
  }
}
