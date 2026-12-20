import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { IsNull, Repository } from 'typeorm';
import { parseOptionalNumericId } from 'src/common/utils/tenant.util';
import {
  mapTripEntityToBalanceRow,
  tripDueDate,
  isTripBillableForReporting,
} from 'src/clients/utils/client-balance-trip.util';
import {
  mapTripClientPaymentEntity,
  roundMoney,
  tripCollectedAmountFromPayments,
  tripCreditReceivableWithPayments,
  type ClientBalancePaymentRow,
} from 'src/clients/utils/client-balance-payments.util';
import { parseMoney } from 'src/clients/utils/client-balance-money.util';
import { operationalYmd } from 'src/clients/utils/client-balance-operational-date.util';
import { parseOptionalIsoDate } from 'src/trips/actual-schedule/actual-schedule-update.util';
import { Trip } from 'src/trips/entities/trip.entity';
import { TripClientPayment } from 'src/trips/entities/trip-client-payment.entity';
import type AuthUser from 'src/types/auth-user.type';

export type TripClientPaymentAllocationDto = {
  tripId: string;
  maneuverCode: string;
  amount: number;
};

@Injectable()
export class TripClientPaymentsService {
  constructor(
    @InjectRepository(Trip) private readonly tripsRepo: Repository<Trip>,
    @InjectRepository(TripClientPayment)
    private readonly paymentsRepo: Repository<TripClientPayment>,
  ) {}

  async listPaymentsForTripIds(
    companyId: number,
    tripIds: number[],
  ): Promise<ClientBalancePaymentRow[]> {
    const ids = tripIds.filter((id) => id > 0);
    if (ids.length === 0) {
      return [];
    }
    const rows = await this.paymentsRepo
      .createQueryBuilder('p')
      .where('p.company_id = :companyId', { companyId })
      .andWhere('p.trip_id IN (:...ids)', { ids })
      .orderBy('p.paid_at', 'ASC')
      .addOrderBy('p.id', 'ASC')
      .getMany();
    return rows.map((row) => mapTripClientPaymentEntity(row));
  }

  async registerClientPayment(params: {
    companyId: number;
    clientIdRef: string;
    amountRaw: unknown;
    paidAtRaw?: string;
    tripIdRef?: string;
    actor?: AuthUser;
  }): Promise<{ allocations: TripClientPaymentAllocationDto[] }> {
    const clientId = parseOptionalNumericId(params.clientIdRef, 'Client');
    if (clientId == null) {
      throw new NotFoundException('Client not found');
    }
    const amount = roundMoney(parseMoney(params.amountRaw));
    if (amount <= 0) {
      throw new BadRequestException('El monto del abono debe ser mayor a cero.');
    }
    const paidAt =
      params.paidAtRaw?.trim()
        ? parseOptionalIsoDate(params.paidAtRaw, 'paidAt')!
        : new Date();

    const tripEntities = await this.tripsRepo.find({
      where: { companyId: params.companyId, clientId, deletedAt: IsNull() },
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
        'returnAt',
        'plannedCompletionAt',
        'createdAt',
      ],
    });

    const tripRows = tripEntities.map((t) => mapTripEntityToBalanceRow(t));
    const billable = tripRows.filter((t) => isTripBillableForReporting(t));
    const tripIds = billable.map((t) => Number(t.id)).filter((id) => id > 0);
    const payments = await this.listPaymentsForTripIds(params.companyId, tripIds);

    const targetTripId = params.tripIdRef?.trim();
    if (targetTripId) {
      const trip = billable.find((t) => t.id === targetTripId);
      if (!trip) {
        throw new BadRequestException('Maniobra no válida para este cliente.');
      }
      const receivable = tripCreditReceivableWithPayments(trip, payments);
      if (receivable <= 0) {
        throw new BadRequestException('Esta maniobra ya está liquidada.');
      }
      if (amount > receivable + 0.004) {
        throw new BadRequestException(
          `El abono excede el saldo pendiente (${receivable}).`,
        );
      }
      await this.insertPaymentAndSyncTrip({
        companyId: params.companyId,
        tripId: Number(trip.id),
        amount,
        paidAt,
      });
      return {
        allocations: [
          {
            tripId: trip.id,
            maneuverCode: trip.maneuverCode,
            amount,
          },
        ],
      };
    }

    const openTrips = billable
      .map((trip) => {
        const due = tripDueDate(trip);
        return {
          trip,
          receivable: tripCreditReceivableWithPayments(trip, payments),
          dueYmd: due ? operationalYmd(due) : '9999-12-31',
        };
      })
      .filter((row) => row.receivable > 0)
      .sort((a, b) => a.dueYmd.localeCompare(b.dueYmd));

    const totalReceivable = roundMoney(
      openTrips.reduce((sum, row) => sum + row.receivable, 0),
    );
    if (totalReceivable <= 0) {
      throw new BadRequestException('Este cliente no tiene saldo pendiente.');
    }
    if (amount > totalReceivable + 0.004) {
      throw new BadRequestException(
        `El abono excede el saldo por cobrar (${totalReceivable}).`,
      );
    }

    let remaining = amount;
    const allocations: TripClientPaymentAllocationDto[] = [];
  const mutablePayments = [...payments];

    for (const row of openTrips) {
      if (remaining <= 0.004) {
        break;
      }
      const apply = roundMoney(Math.min(remaining, row.receivable));
      if (apply <= 0) {
        continue;
      }
      await this.insertPaymentAndSyncTrip({
        companyId: params.companyId,
        tripId: Number(row.trip.id),
        amount: apply,
        paidAt,
      });
      mutablePayments.push({
        id: 'pending',
        tripId: row.trip.id,
        amount: apply,
        paidAt: paidAt.toISOString(),
      });
      allocations.push({
        tripId: row.trip.id,
        maneuverCode: row.trip.maneuverCode,
        amount: apply,
      });
      remaining = roundMoney(remaining - apply);
    }

    return { allocations };
  }

  async applyRemainingAsPayment(params: {
    companyId: number;
    tripId: number;
    paidAt: Date;
  }): Promise<void> {
    const trip = await this.getBillableTripEntity(params.companyId, params.tripId);
    const row = mapTripEntityToBalanceRow(trip);
    const payments = await this.listPaymentsForTripIds(params.companyId, [params.tripId]);
    const receivable = tripCreditReceivableWithPayments(row, payments);
    if (receivable <= 0) {
      await this.syncTripCollectedState(params.companyId, params.tripId);
      return;
    }
    await this.insertPaymentAndSyncTrip({
      companyId: params.companyId,
      tripId: params.tripId,
      amount: receivable,
      paidAt: params.paidAt,
    });
  }

  async revertAllPaymentsForTrip(companyId: number, tripId: number): Promise<void> {
    await this.paymentsRepo.delete({ companyId, tripId });
    await this.tripsRepo.update(
      { id: tripId, companyId },
      { clientCollectedAt: null },
    );
  }

  /** Elimina un abono o el pago de liquidación sin borrar otros movimientos de la maniobra. */
  async revertClientPayment(params: {
    companyId: number;
    clientIdRef: string;
    paymentIdRef: string;
  }): Promise<TripClientPaymentAllocationDto> {
    const clientId = parseOptionalNumericId(params.clientIdRef, 'Client');
    if (clientId == null) {
      throw new NotFoundException('Client not found');
    }
    const paymentId = parseOptionalNumericId(params.paymentIdRef, 'Payment');
    if (paymentId == null) {
      throw new NotFoundException('Payment not found');
    }
    const payment = await this.paymentsRepo.findOne({
      where: { id: paymentId, companyId: params.companyId },
    });
    if (!payment) {
      throw new NotFoundException('Payment not found');
    }
    const trip = await this.tripsRepo.findOne({
      where: {
        id: payment.tripId,
        companyId: params.companyId,
        clientId,
        deletedAt: IsNull(),
      },
      select: ['id', 'maneuverCode', 'clientId'],
    });
    if (!trip) {
      throw new BadRequestException(
        'El pago no pertenece a este cliente o ya no está disponible.',
      );
    }
    const amount = roundMoney(parseMoney(payment.amount));
    await this.paymentsRepo.delete({ id: paymentId, companyId: params.companyId });
    await this.syncTripCollectedState(params.companyId, payment.tripId);
    return {
      tripId: String(trip.id),
      maneuverCode: trip.maneuverCode?.trim() || `M-${trip.id}`,
      amount,
    };
  }

  private async insertPaymentAndSyncTrip(params: {
    companyId: number;
    tripId: number;
    amount: number;
    paidAt: Date;
  }): Promise<void> {
    await this.paymentsRepo.save({
      companyId: params.companyId,
      tripId: params.tripId,
      amount: String(roundMoney(params.amount)),
      paidAt: params.paidAt,
    });
    await this.syncTripCollectedState(params.companyId, params.tripId);
  }

  async syncTripCollectedState(companyId: number, tripId: number): Promise<void> {
    const trip = await this.tripsRepo.findOne({
      where: { id: tripId, companyId, deletedAt: IsNull() },
      select: ['id', 'clientCharge', 'clientCollectedAt'],
    });
    if (!trip) {
      return;
    }
    const payments = await this.listPaymentsForTripIds(companyId, [tripId]);
    const row = mapTripEntityToBalanceRow(trip);
    const collected = tripCollectedAmountFromPayments(row, payments);
    const charge = this.tripRevenueFromEntity(trip);
    const receivable = roundMoney(Math.max(0, charge - collected));
    let clientCollectedAt: Date | null = null;
    if (receivable <= 0.004 && charge > 0) {
      const lastPaid = payments.reduce<Date | null>((latest, p) => {
        const d = new Date(p.paidAt);
        return !latest || d > latest ? d : latest;
      }, null);
      clientCollectedAt = lastPaid ?? new Date();
    }
    await this.tripsRepo.update(
      { id: tripId, companyId },
      { clientCollectedAt },
    );
  }

  private tripRevenueFromEntity(trip: Trip): number {
    return roundMoney(parseMoney(trip.clientCharge));
  }

  private async getBillableTripEntity(companyId: number, tripId: number): Promise<Trip> {
    const trip = await this.tripsRepo.findOne({
      where: { id: tripId, companyId, deletedAt: IsNull() },
    });
    if (!trip) {
      throw new NotFoundException('Trip not found');
    }
    const row = mapTripEntityToBalanceRow(trip);
    if (!isTripBillableForReporting(row)) {
      throw new BadRequestException(
        'Esta maniobra no tiene cobro a cliente registrado.',
      );
    }
    return trip;
  }
}