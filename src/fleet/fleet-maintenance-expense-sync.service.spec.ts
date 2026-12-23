jest.mock('src/expenses/expenses.service', () => ({
  ExpensesService: class ExpensesService {},
}));

import { FleetMaintenanceExpenseSyncService } from './fleet-maintenance-expense-sync.service';
import type { ExpensesService } from 'src/expenses/expenses.service';
import type { Repository } from 'typeorm';
import type { Expense } from 'src/expenses/entities/expense.entity';
import { parseOperationalIncurredAt } from 'src/expenses/expenses-incurred-at.util';

describe('FleetMaintenanceExpenseSyncService', () => {
  function buildService(overrides?: {
    ledgerRows?: Partial<Expense>[];
    create?: jest.Mock;
  }): {
    service: FleetMaintenanceExpenseSyncService;
    create: jest.Mock;
  } {
    const create = overrides?.create ?? jest.fn().mockResolvedValue({});
    const expensesService = { create } as unknown as ExpensesService;

    const qb = {
      where: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      getMany: jest.fn().mockResolvedValue(overrides?.ledgerRows ?? []),
    };
    const expensesRepo = {
      createQueryBuilder: jest.fn().mockReturnValue(qb),
    } as unknown as Repository<Expense>;

    const service = new FleetMaintenanceExpenseSyncService(
      expensesService,
      expensesRepo,
    );
    return { service, create };
  }

  it('creates ledger row for new billable maintenance entry', async () => {
    const { service, create } = buildService();
    await service.syncForMaintenanceSave({
      companyId: 3,
      relatedUnitId: 10,
      previous: [],
      incoming: [
        {
          date: '2026-06-01',
          type: 'Aceite',
          cost: 1200,
          notes: 'Cambio aceite',
        },
      ],
    });
    expect(create).toHaveBeenCalledTimes(1);
    expect(create).toHaveBeenCalledWith(
      3,
      expect.objectContaining({
        category: 'Aceite',
        amount: 1200,
        incurredAt: '2026-06-01',
        relatedUnitId: '10',
      }),
    );
  });

  it('skips create when ledger already matches the entry', async () => {
    const { service, create } = buildService({
      ledgerRows: [
        {
          category: 'Aceite',
          amount: '1200',
          description: 'Cambio aceite',
          incurredAt: parseOperationalIncurredAt('2026-06-01'),
        } as Expense,
      ],
    });
    await service.syncForMaintenanceSave({
      companyId: 3,
      relatedUnitId: 10,
      previous: [],
      incoming: [
        {
          date: '2026-06-01',
          type: 'Aceite',
          cost: 1200,
          notes: 'Cambio aceite',
        },
      ],
    });
    expect(create).not.toHaveBeenCalled();
  });
});