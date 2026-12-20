import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import { ActivityEventsService } from 'src/activity-events/activity-events.service';
import { Company } from 'src/companies/entities/company.entity';
import { Equipment } from 'src/equipment/entities/equipment.entity';
import { ExpensesService } from 'src/expenses/expenses.service';
import { Trip } from 'src/trips/entities/trip.entity';
import { Unit } from 'src/units/entities/unit.entity';
import { OPERATIONAL_TZ } from 'src/reports/reports-filter.util';
import {
  sqlBillableTripCondition,
  resolveTripSchema,
  sqlTripClientReceivableFromJoin,
  sqlTripPaidByTripCte,
} from 'src/clients/utils/trip-client-collection-sql.util';
import { NotificationsQueryDto } from './dto/notifications-query.dto';
import {
  notificationOverdueFetchFrom,
  resolveNotificationPeriodRange,
  ymdAddDays,
} from './notification-period.util';
import {
  buildComputedPaymentNotifications,
  buildReceivableDueNotifications,
  type NotificationFeedItemDto,
} from './notifications-computed.util';
import {
  mergeNotificationFeedItems,
  serializeActivityEventRow,
} from './notifications.serializer';
import {
  coveragePaymentEquipmentIdsToPrefix,
  coveragePaymentExpenseIdsToEnrich,
  coveragePaymentUnitIdsToPrefix,
  enrichCoveragePaymentFeedItems,
  enrichCoveragePaymentFleetAssetLabels,
} from './notifications-coverage-subject.util';
import {
  allowedNotificationEntityTypes,
  canSeeNotificationItem,
} from './notification-access.util';
import { normalizePaymentReminderDays } from './payment-reminder.util';
import type AuthUser from 'src/types/auth-user.type';
import { UserPreferences } from 'src/users/entities/user-preferences.entity';
import {
  feedItemVisibleForNotificationModules,
  intersectRbacAndNotificationEntityTypes,
  resolveAllowedModulesForAuthUser,
  resolveEffectiveNotificationFeedModules,
} from './notification-feed-preferences.util';

export interface NotificationsFeedResult {
  period: 'day' | 'week' | 'month';
  from: string;
  to: string;
  total: number;
  items: NotificationFeedItemDto[];
}

@Injectable()
export class NotificationsService {
  constructor(
    private readonly activityEvents: ActivityEventsService,
    private readonly expensesService: ExpensesService,
    @InjectRepository(Trip)
    private readonly tripsRepo: Repository<Trip>,
    @InjectRepository(Company)
    private readonly companies: Repository<Company>,
    @InjectRepository(Unit)
    private readonly unitsRepo: Repository<Unit>,
    @InjectRepository(Equipment)
    private readonly equipmentRepo: Repository<Equipment>,
    @InjectRepository(UserPreferences)
    private readonly userPreferencesRepo: Repository<UserPreferences>,
  ) {}

  private async resolveFeedModuleFilter(user: AuthUser): Promise<Set<string>> {
    const allowed = resolveAllowedModulesForAuthUser(user);
    const prefs = await this.userPreferencesRepo.findOne({
      where: { userId: Number(user.id) },
      select: ['notificationFeedModules'],
    });
    return resolveEffectiveNotificationFeedModules(
      prefs?.notificationFeedModules,
      allowed,
    );
  }

  async getFeed(
    companyId: number,
    query: NotificationsQueryDto,
    user: AuthUser,
  ): Promise<NotificationsFeedResult> {
    const period = query.period ?? 'day';
    const limit = Math.min(Math.max(query.limit ?? 50, 1), 100);
    const range = resolveNotificationPeriodRange(period);
    const rbacEntityTypes = allowedNotificationEntityTypes(user);
    const enabledModules = await this.resolveFeedModuleFilter(user);
    const entityTypes = intersectRbacAndNotificationEntityTypes(
      rbacEntityTypes,
      enabledModules,
    );

    const [eventRows, computedRows] = await Promise.all([
      this.activityEvents.listForCompany(
        companyId,
        range.fromAt,
        range.toAt,
        limit,
        entityTypes,
      ),
      this.loadComputedNotifications(
        companyId,
        range,
        user,
        enabledModules,
        entityTypes,
      ),
    ]);

    const events = eventRows.map(serializeActivityEventRow);
    const merged = mergeNotificationFeedItems(events, computedRows, limit);
    const expenseIds = coveragePaymentExpenseIdsToEnrich(merged);
    const unitIds = coveragePaymentUnitIdsToPrefix(merged);
    const equipmentIds = coveragePaymentEquipmentIdsToPrefix(merged);
    const [coverageExpenses, units, equipment] = await Promise.all([
      expenseIds.length > 0
        ? this.expensesService.findByIdsWithFleetRelations(companyId, expenseIds)
        : Promise.resolve([]),
      unitIds.length > 0
        ? this.unitsRepo.find({
            where: { companyId, id: In(unitIds) },
            select: ['id', 'trailerBrandAbbr', 'trailerYear', 'plate'],
          })
        : Promise.resolve([]),
      equipmentIds.length > 0
        ? this.equipmentRepo.find({
            where: { companyId, id: In(equipmentIds) },
            select: ['id', 'trailerBrandAbbr', 'trailerYear', 'plate'],
          })
        : Promise.resolve([]),
    ]);
  let items = enrichCoveragePaymentFleetAssetLabels(
      enrichCoveragePaymentFeedItems(merged, coverageExpenses),
      units,
      equipment,
    );
    items = items.filter((item) =>
      feedItemVisibleForNotificationModules(item, enabledModules),
    );

    if (query.countOnly) {
      return {
        period: range.period,
        from: range.from,
        to: range.to,
        total: items.length,
        items: [],
      };
    }

    return {
      period: range.period,
      from: range.from,
      to: range.to,
      total: items.length,
      items,
    };
  }

  /**
   * Badge ligero: eventos de actividad posteriores a `since` (ISO).
   * Incluye avisos de pago que el cron persistió. El drawer calcula
   * vencimientos pendientes en vivo; el badge espera al job horario.
   * Staff: solo entityTypes de módulos con lectura.
   */
  async getSummary(
    companyId: number,
    sinceIso: string,
    user: AuthUser,
  ): Promise<{
    hasNew: boolean;
    count: number;
    latestOccurredAt: string | null;
    since: string;
  }> {
    const since = new Date(sinceIso);
    if (Number.isNaN(since.getTime())) {
      const fallback = new Date();
      return {
        hasNew: false,
        count: 0,
        latestOccurredAt: null,
        since: fallback.toISOString(),
      };
    }
    const rbacEntityTypes = allowedNotificationEntityTypes(user);
    const enabledModules = await this.resolveFeedModuleFilter(user);
    const entityTypes = intersectRbacAndNotificationEntityTypes(
      rbacEntityTypes,
      enabledModules,
    );
    const summary = await this.activityEvents.summarySince(
      companyId,
      since,
      entityTypes,
    );
    return { ...summary, since: since.toISOString() };
  }

  private async loadComputedNotifications(
    companyId: number,
    range: ReturnType<typeof resolveNotificationPeriodRange>,
    user: AuthUser,
    enabledModules: Set<string>,
    entityTypes: string[] | null,
  ): Promise<NotificationFeedItemDto[]> {
    const canSeeTrips =
      entityTypes == null || entityTypes.includes('trip');
    const canSeePayments =
      entityTypes == null ||
      entityTypes.some((t) =>
        ['unit', 'equipment', 'operator', 'expenses', 'expense'].includes(t),
      );

    const paymentFetchFrom = notificationOverdueFetchFrom(range.today);
    const company = canSeePayments
      ? await this.companies.findOne({
          where: { id: companyId },
          select: ['id', 'paymentReminderDaysBefore'],
        })
      : null;
    const daysBefore = normalizePaymentReminderDays(
      company?.paymentReminderDaysBefore,
    );
    const soonUntil = ymdAddDays(range.today, daysBefore);
    const paymentFetchTo =
      soonUntil > range.to ? soonUntil : range.to;
    const [dueItems, receivableRows] = await Promise.all([
      canSeePayments
        ? this.expensesService.getPaymentDueItemsForNotifications(
            companyId,
            paymentFetchFrom,
            paymentFetchTo,
          )
        : Promise.resolve({ items: [] }),
      canSeeTrips
        ? this.queryReceivablesDue(companyId, range.from, range.to)
        : Promise.resolve([]),
    ]);

    const payments = buildComputedPaymentNotifications(dueItems.items, {
      today: range.today,
      soonUntil,
    })
      .filter((item) => canSeeNotificationItem(user, item))
      .filter((item) =>
        feedItemVisibleForNotificationModules(item, enabledModules),
      );
    const receivables = buildReceivableDueNotifications(
      receivableRows,
      range.today,
    )
      .filter((item) => canSeeNotificationItem(user, item))
      .filter((item) =>
        feedItemVisibleForNotificationModules(item, enabledModules),
      );
    return [...payments, ...receivables];
  }

  private async queryReceivablesDue(
    companyId: number,
    from: string,
    to: string,
  ): Promise<
    Array<{
      trip_id: number;
      maneuver_code: string;
      client_name: string;
      due_date: string;
    }>
  > {
    const schema = resolveTripSchema(this.tripsRepo.metadata.schema);
    const receivableExpr = sqlTripClientReceivableFromJoin('trip', 'tp');
    return this.tripsRepo.query(
      `
      WITH ${sqlTripPaidByTripCte(schema, '$1')}
      SELECT
        trip.id AS trip_id,
        COALESCE(NULLIF(TRIM(trip.maneuver_code), ''), CONCAT('M-', trip.id)) AS maneuver_code,
        COALESCE(NULLIF(TRIM(trip.client_name), ''), 'Sin cliente') AS client_name,
        ((trip.completed_at AT TIME ZONE '${OPERATIONAL_TZ}')::date + trip.credit_days)::text AS due_date
      FROM ${schema}.trips trip
      LEFT JOIN trip_paid tp ON tp.trip_id = trip.id
      WHERE trip.company_id = $1
        AND trip.deleted_at IS NULL
        AND (${receivableExpr}) > 0.004
        AND ${sqlBillableTripCondition('trip')}
        AND trip.completed_at IS NOT NULL
        AND ((trip.completed_at AT TIME ZONE '${OPERATIONAL_TZ}')::date + trip.credit_days)
          BETWEEN $2::date AND $3::date
      ORDER BY due_date DESC, trip.id DESC
      LIMIT 100
      `,
      [companyId, from, to],
    );
  }
}
