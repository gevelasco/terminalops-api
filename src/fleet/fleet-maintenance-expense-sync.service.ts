import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Expense } from 'src/expenses/entities/expense.entity';
import { ExpensesService } from 'src/expenses/expenses.service';
import { formatOperationalIncurredDateYmd } from 'src/expenses/expenses-incurred-at.util';
import type { ExpenseMaintenanceTarget } from 'src/expenses/expense-payload.util';
import {
  findNewBillableMaintenanceEntries,
  maintenanceEntryDateYmd,
  maintenanceEntryMatchesExpense,
  type MaintenanceEntryLike,
} from './fleet-maintenance-expense-sync.util';

const FLEET_MAINTENANCE_LEDGER_KINDS = ['maintenance', 'repair', 'tires'] as const;

/** Única vía de alta de gastos por servicios registrados en bitácora de flota (unidad/equipo). */
@Injectable()
export class FleetMaintenanceExpenseSyncService {
  constructor(
    private readonly expensesService: ExpensesService,
    @InjectRepository(Expense)
    private readonly expensesRepo: Repository<Expense>,
  ) {}

  async syncForMaintenanceSave(params: {
    companyId: number;
    /** @deprecated derivado de related IDs */
    maintenanceTarget?: ExpenseMaintenanceTarget;
    relatedUnitId?: number;
    relatedEquipmentId?: number;
    previous: MaintenanceEntryLike[];
    incoming: MaintenanceEntryLike[];
  }): Promise<void> {
    const newEntries = findNewBillableMaintenanceEntries(
      params.previous,
      params.incoming,
    );
    for (const entry of newEntries) {
      const date = maintenanceEntryDateYmd(entry.date ?? entry.entryDate);
      if (!date) {
        continue;
      }
      const type = (entry.type ?? entry.entryType ?? '').trim();
      const amount = Number(entry.cost);
      if (!Number.isFinite(amount) || amount <= 0) {
        continue;
      }
      const notes = entry.notes?.trim();
      const paymentMethod = entry.paymentMethod?.trim();
      if (
        await this.ledgerAlreadyReflectsEntry(params, entry, date)
      ) {
        continue;
      }
      await this.expensesService.create(params.companyId, {
        category: type || 'Mantenimiento',
        amount,
        incurredAt: date,
        paidAt: date,
        kind: 'maintenance',
        relatedUnitId:
          params.relatedUnitId != null ? String(params.relatedUnitId) : undefined,
        relatedEquipmentId:
          params.relatedEquipmentId != null
            ? String(params.relatedEquipmentId)
            : undefined,
        description: notes || (type ? `Mantenimiento: ${type}` : 'Mantenimiento'),
        ...(paymentMethod ? { paymentMethod } : {}),
      });
    }
  }

  /** Evita duplicar si el ledger ya tiene el gasto (p. ej. alta previa desde la app). */
  private async ledgerAlreadyReflectsEntry(
    params: {
      companyId: number;
      relatedUnitId?: number;
      relatedEquipmentId?: number;
    },
    entry: MaintenanceEntryLike,
    incurredYmd: string,
  ): Promise<boolean> {
    if (params.relatedUnitId == null && params.relatedEquipmentId == null) {
      return false;
    }
    const qb = this.expensesRepo
      .createQueryBuilder('e')
      .where('e.companyId = :companyId', { companyId: params.companyId })
      .andWhere('e.discardedAt IS NULL')
      .andWhere('e.kind IN (:...kinds)', {
        kinds: [...FLEET_MAINTENANCE_LEDGER_KINDS],
      });
    if (params.relatedUnitId != null) {
      qb.andWhere('e.relatedUnitId = :relatedUnitId', {
        relatedUnitId: params.relatedUnitId,
      });
    } else {
      qb.andWhere('e.relatedEquipmentId = :relatedEquipmentId', {
        relatedEquipmentId: params.relatedEquipmentId,
      });
    }
    const rows = await qb.getMany();
    return rows.some((row) =>
      maintenanceEntryMatchesExpense(
        entry,
        {
          category: row.category,
          amount: row.amount,
          description: row.description,
        },
        formatOperationalIncurredDateYmd(row.incurredAt),
      ),
    );
  }
}
