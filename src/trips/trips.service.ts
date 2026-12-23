import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  InternalServerErrorException,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, IsNull, In, type EntityManager } from 'typeorm';
import { isAdminRole } from 'src/common/constants/app-modules';
import { FileService } from 'src/common/file/file.service';
import { assertTripBitacoraAccess } from 'src/common/utils/module-permission.util';
import type AuthUser from 'src/types/auth-user.type';
import {
  buildIncidentAuthorLookup,
  type IncidentAuthorLookup,
} from 'src/common/utils/incident-author.util';
import { parseOptionalNumericId } from 'src/common/utils/tenant.util';
import { AppUser } from 'src/users/entities/app-user.entity';
import { Client } from 'src/clients/entities/client.entity';
import { ClientDelivery } from 'src/clients/entities/client-delivery.entity';
import { pickClientDelivery } from 'src/clients/utils/pick-client-delivery';
import { Company } from 'src/companies/entities/company.entity';
import { Equipment } from 'src/equipment/entities/equipment.entity';
import { assertFleetResourceActive } from 'src/fleet/fleet-resource-active.util';
import { assertFleetResourceAssignableForTrip } from 'src/fleet/fleet-resource-assignable.util';
import { ExpensesService } from 'src/expenses/expenses.service';
import { Operator } from 'src/operators/entities/operator.entity';
import { Trip } from 'src/trips/entities/trip.entity';
import { TripContainer } from 'src/trips/entities/trip-container.entity';
import { TripDocument } from 'src/trips/entities/trip-document.entity';
import { TripEquipment } from 'src/trips/entities/trip-equipment.entity';
import { TripIncident } from 'src/trips/entities/trip-incident.entity';
import { TripIncidentImage } from 'src/trips/entities/trip-incident-image.entity';
import { Unit } from 'src/units/entities/unit.entity';
import {
  TRIP_DOCUMENT_KINDS,
  TRIP_DOCUMENT_STORAGE_FOLDER,
  type TripDocumentKind,
} from './trip-document.constants';
import {
  TRIP_INCIDENT_IMAGE_MIME_TYPES,
  TRIP_INCIDENT_IMAGE_STORAGE_FOLDER,
} from './trip-incident-image.constants';
import { isTripFollowUpLocked } from './trip-post-completion-lock.util';
import { AddIncidentDto } from './dto/add-incident.dto';
import { CancelTripDto } from './dto/cancel-trip.dto';
import { CreateTripDto } from './dto/create-trip.dto';
import { resolveTripCargoFields } from './trip-cargo-category.util';
import {
  primaryContainerFromSlots,
  resolveTripContainersForCreate,
  type NormalizedTripContainerSlot,
} from './trip-containers.util';
import { UpdateActualScheduleDto } from './dto/update-actual-schedule.dto';
import type { ListTripLinkOptionsQueryDto } from './dto/list-trip-link-options-query.dto';
import { isFleetLinkOptionsSearchAllowed } from 'src/fleet/fleet-link-options-search.util';
import type { ListTripsQueryDto } from './dto/list-trips-query.dto';
import {
  applyTripListFilters,
  applyTripListOrdering,
  normalizeTripListLimit,
} from './trips-list.util';
import { tripNotDeletedSql } from './trip-visibility.util';
import { mapTripLinkOption } from './trip-link-option.mapper';
import { UpdateTripDto } from './dto/update-trip.dto';
import type { ClientCargoHistoryResponseDto } from './dto/client-cargo-history.dto';
import {
  mapTripExpenseRelationsResponse,
  mapTripToResponse,
} from './trips.mapper';
import { DestinationRatesService } from 'src/destination-rates/destination-rates.service';
import { OperationalCentersService } from 'src/operational-centers/operational-centers.service';
import { OperationConfigurationsService } from 'src/operation-configurations/operation-configurations.service';
import { normalizeOperationConfigCode } from 'src/common/utils/operation-config-code.util';
import { resolveTripOperationalDistance } from './trip-operational-distance.util';
import {
  formatManeuverCode,
  maneuverCodePrefixFromClientName,
} from './maneuver-code.util';
import {
  MISSING_PLANNED_FIELDS_REASON,
  assertLoadDateAgainstDeparture,
  parseRequiredPlannedScheduleFromCreateDto,
  REQUIRED_PLANNED_SCHEDULE_MESSAGE,
  validatePlannedScheduleUpdate,
} from './lifecycle/resolve-planned-schedule';
import { TripFleetStatusSyncService } from './lifecycle/trip-fleet-status-sync.service';
import { TripLifecycleService } from './lifecycle/trip-lifecycle.service';
import { TripClientPaymentsService } from './trip-client-payments.service';
import {
  mapTripEntityToBalanceRow,
  isTripBillableForReporting,
} from 'src/clients/utils/client-balance-trip.util';
import {
  tripCollectedAmountFromPayments,
  tripCreditReceivableWithPayments,
} from 'src/clients/utils/client-balance-payments.util';
import { UnitTripOdometerService } from 'src/units/unit-trip-odometer.service';
import { rejectLegacyScheduleFields } from './reject-legacy-trip-schedule-fields';
import { rejectClientTripStatusMutation } from './trip-status-lock.util';
import {
  assertResourceNotOnActiveTrip,
  isCompletedHistoricalSchedule,
} from './trip-fleet-assignment-guard.util';
import {
  findScheduleOverlapsAmongTrips,
  tripScheduleWindowFromCandidate,
  tripScheduleWindowFromEntity,
} from './trip-schedule-overlap.util';
import { recordTripScheduleOverlapWarnings } from './trip-schedule-overlap-notify.util';
import {
  assertNoSnapshotMutation,
  assertNoSnapshotMutationDto,
} from './trip-snapshot-immutability.util';
import type { ActualScheduleFieldKey } from './actual-schedule/actual-schedule.constants';
import { buildConsolidatedScheduleUpdateIncidentDescription } from './actual-schedule/actual-schedule-incident.util';
import { syncTripIncidentMarkers } from './trip-incident-markers.util';
import { ActivityEventsService } from 'src/activity-events/activity-events.service';
import { TripLoadPlacesService } from 'src/trips/trip-load-places.service';
import { COMPANY_ACTIVITY_KIND } from 'src/activity-events/company-activity-event.kinds';
import {
  TRIP_DOCUMENT_ADDED_ACTIVITY,
  TRIP_TRACKING_UPDATED_ACTIVITY,
  tripActivitySubjectLabel,
  tripPatchActivity,
} from 'src/activity-events/activity-events.trip.util';
import {
  applyActualScheduleDeltas,
  assertActualScheduleChronology,
  detectActualScheduleDeltas,
  parseOptionalIsoDate,
  rejectDisallowedActualScheduleBodyKeys,
} from './actual-schedule/actual-schedule-update.util';
import type { TripsMapResponseDto } from './dto/trip-map-item.dto';
import {
  buildTripsMapMeta,
  mapTripToMapItem,
  type TripGeoResolverContext,
} from './trip-geo-resolver.util';

export interface TripsListResult {
  items: ReturnType<typeof mapTripToResponse>[];
  total: number;
  page: number;
  limit: number;
}

@Injectable()
export class TripsService {
  private readonly logger = new Logger(TripsService.name);

  constructor(
    @InjectRepository(Trip)
    private readonly tripsRepo: Repository<Trip>,
    @InjectRepository(TripContainer)
    private readonly tripContainersRepo: Repository<TripContainer>,
    @InjectRepository(TripDocument)
    private readonly documentsRepo: Repository<TripDocument>,
    @InjectRepository(TripEquipment)
    private readonly tripEquipmentRepo: Repository<TripEquipment>,
    @InjectRepository(TripIncident)
    private readonly incidentsRepo: Repository<TripIncident>,
    @InjectRepository(TripIncidentImage)
    private readonly incidentImagesRepo: Repository<TripIncidentImage>,
    @InjectRepository(Equipment)
    private readonly equipmentRepo: Repository<Equipment>,
    @InjectRepository(Client)
    private readonly clientsRepo: Repository<Client>,
    @InjectRepository(Company)
    private readonly companiesRepo: Repository<Company>,
    @InjectRepository(Unit)
    private readonly unitsRepo: Repository<Unit>,
    @InjectRepository(Operator)
    private readonly operatorsRepo: Repository<Operator>,
    @InjectRepository(AppUser)
    private readonly usersRepo: Repository<AppUser>,
    private readonly operationConfigurations: OperationConfigurationsService,
    private readonly destinationRates: DestinationRatesService,
    private readonly operationalCenters: OperationalCentersService,
    private readonly tripLifecycle: TripLifecycleService,
    private readonly fleetStatusSync: TripFleetStatusSyncService,
    private readonly unitTripOdometer: UnitTripOdometerService,
    private readonly expensesService: ExpensesService,
    private readonly activityEvents: ActivityEventsService,
    private readonly tripLoadPlaces: TripLoadPlacesService,
    private readonly fileService: FileService,
    private readonly tripClientPayments: TripClientPaymentsService,
  ) {}

  private tripRelations = [
    'client',
    'unit',
    'operator',
    'tripEquipment',
    'incidents',
    'incidents.images',
    'documents',
  ] as const;

  async findAll(
    companyId: number,
    query?: ListTripsQueryDto,
  ): Promise<TripsListResult> {
    this.tripLifecycle.kickCompanyLifecycleFresh(companyId);

    const limit = normalizeTripListLimit(query?.limit);
    const page = Math.max(1, query?.page ?? 1);

    const baseQb = this.tripsRepo.createQueryBuilder('trip');
    applyTripListFilters(baseQb, companyId, query);
    const total = await baseQb.clone().getCount();

    const rowsQb = this.tripsRepo
      .createQueryBuilder('trip')
      // client_id / client_name viven en trip; no hace falta join completo.
      // Join completo de unidad: un addSelect parcial a veces no hidrata la
      // relación y TypeORM deja unitId vacío en memoria aunque el FK exista.
      .leftJoinAndSelect('trip.unit', 'unit')
      .leftJoin('trip.operator', 'operator')
      .addSelect(['operator.id', 'operator.name'])
      .leftJoinAndSelect('trip.tripEquipment', 'tripEquipment');
    applyTripListFilters(rowsQb, companyId, query);
    applyTripListOrdering(rowsQb);

    if (limit > 0) {
      rowsQb.skip((page - 1) * limit).take(limit);
    }

    const trips = await rowsQb.getMany();
    const equipmentIds = [
      ...new Set(
        trips.flatMap((t) =>
          (t.tripEquipment ?? []).map((te) => te.equipmentId),
        ),
      ),
    ];
    const configIds = [
      ...new Set(
        trips
          .map((t) => t.operationConfigurationId)
          .filter((id): id is number => id != null && id > 0),
      ),
    ];
    const [equipment, configs] = await Promise.all([
      equipmentIds.length > 0
        ? this.equipmentRepo.find({
            where: { companyId, id: In(equipmentIds) },
            select: ['id', 'trailerBrandAbbr', 'trailerYear', 'plate'],
          })
        : Promise.resolve([]),
      this.operationConfigurations.findDisplayByIds(companyId, configIds),
    ]);
    const configById = new Map(configs.map((c) => [c.id, c]));

    return {
      items: trips.map((t) =>
        mapTripToResponse(t, equipment, undefined, {
          list: true,
          operationConfig:
            t.operationConfigurationId != null
              ? configById.get(t.operationConfigurationId) ?? null
              : null,
        }),
      ),
      total,
      page: limit > 0 ? page : 1,
      limit: limit > 0 ? limit : total,
    };
  }

  /** Opciones ligeras para vincular gastos u otros formularios (sin joins pesados). */
  async findLinkOptions(
    companyId: number,
    query: ListTripLinkOptionsQueryDto = {},
  ) {
    const limit = Math.min(Math.max(query.limit ?? 50, 1), 100);
    const idRaw = query.id?.trim();
    if (idRaw) {
      const id = Number(idRaw);
      if (Number.isFinite(id) && id > 0) {
        const row = await this.tripsRepo.findOne({
          where: { companyId, id, deletedAt: IsNull() },
          select: [
            'id',
            'maneuverCode',
            'status',
            'falseManeuver',
            'plannedDepartureAt',
          ],
        });
        return { items: row ? [mapTripLinkOption(row)] : [] };
      }
      return { items: [] };
    }

    const search = query.search?.trim();
    if (!isFleetLinkOptionsSearchAllowed(search)) {
      return { items: [] };
    }

    const qb = this.tripsRepo
      .createQueryBuilder('trip')
      .select([
        'trip.id',
        'trip.maneuverCode',
        'trip.status',
        'trip.falseManeuver',
        'trip.plannedDepartureAt',
      ])
      .where('trip.companyId = :companyId', { companyId })
      .andWhere(tripNotDeletedSql('trip'))
      .orderBy('trip.plannedDepartureAt', 'DESC')
      .take(limit);

    qb.andWhere(
      '(trip.maneuver_code ILIKE :q OR CAST(trip.id AS TEXT) ILIKE :q)',
      { q: `%${search}%` },
    );

    const rows = await qb.getMany();
    return { items: rows.map(mapTripLinkOption) };
  }

  /**
   * Solo COUNT index-friendly (company + status). Sin joins ni serialización de filas.
   * Usado al entrar a Maniobras para elegir tab inicial sin GET /trips/map ni listado.
   */
  async countOperational(companyId: number): Promise<{ total: number }> {
    this.tripLifecycle.kickCompanyLifecycleFresh(companyId);
    const qb = this.tripsRepo.createQueryBuilder('trip');
    applyTripListFilters(qb, companyId, {
      status: 'scheduled,in_transit',
    });
    const total = await qb.getCount();
    return { total };
  }

  private async attachClientDeliveriesForMapTrips(trips: Trip[]): Promise<Trip[]> {
    const clientIds = [
      ...new Set(
        trips
          .map((trip) => trip.client?.id)
          .filter((id): id is number => typeof id === 'number'),
      ),
    ];
    if (clientIds.length === 0) {
      return trips;
    }
    const deliveryRepo = this.clientsRepo.manager.getRepository(ClientDelivery);
    const deliveries = await deliveryRepo.find({
      where: { clientId: In(clientIds) },
      order: { sortOrder: 'ASC', id: 'ASC' },
    });
    const byClient = new Map<number, ClientDelivery[]>();
    for (const row of deliveries) {
      const list = byClient.get(row.clientId) ?? [];
      list.push(row);
      byClient.set(row.clientId, list);
    }
    for (const trip of trips) {
      const client = trip.client;
      if (!client) {
        continue;
      }
      client.deliveries = byClient.get(client.id) ?? [];
    }
    return trips;
  }

  async findForMap(companyId: number): Promise<TripsMapResponseDto> {
    this.tripLifecycle.kickCompanyLifecycleFresh(companyId);

    // Lectura pura de centros (sin ensure/writes de getDefaultEntity).
    const [trips, centers] = await Promise.all([
      this.tripsRepo
        .createQueryBuilder('trip')
        .leftJoinAndSelect('trip.destinationRate', 'rate')
        .leftJoinAndSelect('trip.client', 'client')
        .where('trip.companyId = :companyId', { companyId })
        .andWhere(tripNotDeletedSql('trip'))
        .andWhere('trip.status IN (:...statuses)', {
          statuses: ['scheduled', 'in_transit'],
        })
        .orderBy('trip.plannedDepartureAt', 'ASC')
        .getMany()
        .then((rows) => this.attachClientDeliveriesForMapTrips(rows)),
      this.operationalCenters.findAllEntities(companyId),
    ]);

    let operationalCenters = centers;
    let defaultCenter =
      operationalCenters.find((c) => c.isDefault) ?? operationalCenters[0];
    if (!defaultCenter) {
      defaultCenter =
        await this.operationalCenters.ensureDefaultCenterForCompany(companyId);
      operationalCenters = [defaultCenter];
    }

    const destinationsNeedingMatch = trips
      .filter((trip) => {
        const rate = trip.destinationRate;
        if (
          this.hasGeoCoords(rate?.destinationLatitude, rate?.destinationLongitude)
        ) {
          return false;
        }
        const delivery = pickClientDelivery(trip.client, {
          postalCode: trip.destinationPostalCode,
          locality: trip.destinationLocality,
        });
        if (this.hasGeoCoords(delivery?.latitude, delivery?.longitude)) {
          return false;
        }
        return !!(
          trip.destinationPostalCode?.trim() &&
          trip.destinationLocality?.trim()
        );
      })
      .map((trip) => ({
        destinationPostalCode: trip.destinationPostalCode!.trim(),
        destinationLocality: trip.destinationLocality!.trim(),
      }));

    const matchedByKey =
      destinationsNeedingMatch.length > 0
        ? await this.destinationRates.findMatchingRatesForMapDestinations(
            companyId,
            defaultCenter.id,
            destinationsNeedingMatch,
          )
        : new Map();

    const items = trips.map((trip) => {
      const matchedRateDestination = this.resolveMatchedRateDestinationFromBatch(
        trip,
        matchedByKey,
      );
      const ctx: TripGeoResolverContext = {
        defaultCenter,
        operationalCenters,
        matchedRateDestination,
      };
      return mapTripToMapItem(trip, ctx);
    });

    return {
      items,
      meta: buildTripsMapMeta(items),
    };
  }

  private resolveMatchedRateDestinationFromBatch(
    trip: Trip,
    matchedByKey: Map<
      string,
      {
        destinationLatitude: string | number | null;
        destinationLongitude: string | number | null;
        postalCode: string;
        locality: string;
      }
    >,
  ): TripGeoResolverContext['matchedRateDestination'] {
    const rate = trip.destinationRate;
    if (
      this.hasGeoCoords(rate?.destinationLatitude, rate?.destinationLongitude)
    ) {
      return null;
    }

    const delivery = pickClientDelivery(trip.client, {
      postalCode: trip.destinationPostalCode,
      locality: trip.destinationLocality,
    });
    if (this.hasGeoCoords(delivery?.latitude, delivery?.longitude)) {
      return null;
    }

    const destinationPostalCode = trip.destinationPostalCode?.trim();
    const destinationLocality = trip.destinationLocality?.trim();
    if (!destinationPostalCode || !destinationLocality) {
      return null;
    }

    const key = `${destinationPostalCode.trim()}|${destinationLocality.trim().toLowerCase()}`;
    const matched =
      matchedByKey.get(key) ??
      matchedByKey.get(
        `${destinationPostalCode}|${destinationLocality.toLowerCase()}`,
      );
    if (
      !matched ||
      !this.hasGeoCoords(
        matched.destinationLatitude,
        matched.destinationLongitude,
      )
    ) {
      return null;
    }

    return {
      destinationLatitude:
        matched.destinationLatitude == null
          ? null
          : String(matched.destinationLatitude),
      destinationLongitude:
        matched.destinationLongitude == null
          ? null
          : String(matched.destinationLongitude),
      postalCode: matched.postalCode,
      locality: matched.locality,
    };
  }

  private hasGeoCoords(
    latitude: string | number | null | undefined,
    longitude: string | number | null | undefined,
  ): boolean {
    const lat =
      latitude == null || latitude === ''
        ? NaN
        : typeof latitude === 'number'
          ? latitude
          : Number(latitude);
    const lng =
      longitude == null || longitude === ''
        ? NaN
        : typeof longitude === 'number'
          ? longitude
          : Number(longitude);
    return Number.isFinite(lat) && Number.isFinite(lng);
  }

  /**
   * Detalle de drawer: trip + placas/licencia/tarifa/centro de esa maniobra.
   * No descarga catálogos; los listados de equipo/tarifas/unidades siguen
   * en sus propios endpoints de mantenimiento.
   */
  async findOne(companyId: number, tripId: number) {
    await this.tripLifecycle.ensureTripLifecycleFresh(companyId, tripId);

    const trip = await this.getTripEntityForDrawer(companyId, tripId);
    const equipmentIds = [
      ...new Set((trip.tripEquipment ?? []).map((te) => te.equipmentId)),
    ];
    const incidentPosters = [
      ...new Set(
        (trip.incidents ?? [])
          .map((i) => i.postedBy?.trim())
          .filter((name): name is string => Boolean(name)),
      ),
    ];
    const [equipment, authorLookup, drawerDisplay, operationConfig] =
      await Promise.all([
        equipmentIds.length > 0
          ? this.equipmentRepo.find({
              where: { companyId, id: In(equipmentIds) },
              select: ['id', 'trailerBrandAbbr', 'trailerYear', 'plate'],
            })
          : Promise.resolve([]),
        this.loadAuthorLookupForUsernames(companyId, incidentPosters),
        this.destinationRates.findTripDrawerDisplay(
          companyId,
          trip.destinationRateId,
        ),
        trip.operationConfigurationId != null
          ? this.operationConfigurations
              .findDisplayByIds(companyId, [trip.operationConfigurationId])
              .then((rows) => rows[0] ?? null)
          : Promise.resolve(null),
      ]);
    const containerRows = await this.tripContainersRepo.find({
      where: { tripId },
      order: { slot: 'ASC' },
    });

    const paymentRows = await this.tripClientPayments.listPaymentsForTripIds(
      companyId,
      [tripId],
    );
    const collectedAmount = tripCollectedAmountFromPayments(
      mapTripEntityToBalanceRow(trip),
      paymentRows,
    );

    return {
      ...mapTripToResponse(trip, equipment, authorLookup, {
      operationConfig,
      drawerDisplay,
      containers: containerRows.map((row) => ({
        slot: row.slot,
        containerType: row.containerType,
        containerNumber: row.containerNumber?.trim() || null,
      })),
    }),
      clientCollectedAmount: collectedAmount,
    };
  }

  /** GET /trips/:id?view=expense-relations — sin lifecycle, bitácora ni tarifa. */
  async findOneForExpenseRelations(companyId: number, tripId: number) {
    const trip = await this.tripsRepo.findOne({
      where: { companyId, id: tripId, deletedAt: IsNull() },
      select: ['id', 'maneuverCode', 'unitId', 'operatorId'],
      relations: ['tripEquipment'],
    });
    if (!trip) {
      throw new NotFoundException(`Trip ${tripId} not found`);
    }
    const equipmentIds = [
      ...new Set((trip.tripEquipment ?? []).map((te) => te.equipmentId)),
    ];
    const [unit, operator, equipment] = await Promise.all([
      trip.unitId
        ? this.unitsRepo.findOne({
            where: { companyId, id: trip.unitId },
            select: ['id', 'plate', 'trailerBrandAbbr', 'trailerYear'],
          })
        : Promise.resolve(null),
      trip.operatorId
        ? this.operatorsRepo.findOne({
            where: { companyId, id: trip.operatorId },
            select: ['id', 'name'],
          })
        : Promise.resolve(null),
      equipmentIds.length > 0
        ? this.equipmentRepo.find({
            where: { companyId, id: In(equipmentIds) },
            select: ['id', 'plate', 'trailerBrandAbbr', 'trailerYear'],
          })
        : Promise.resolve([]),
    ]);
    return mapTripExpenseRelationsResponse({ trip, unit, operator, equipment });
  }

  async uploadDocument(
    companyId: number,
    tripId: number,
    documentKind: TripDocumentKind,
    file: Express.Multer.File,
    actor?: AuthUser,
  ) {
    if (!file?.buffer?.length) {
      throw new BadRequestException('file is required');
    }
    if (!(TRIP_DOCUMENT_KINDS as readonly string[]).includes(documentKind)) {
      throw new BadRequestException('Invalid documentKind');
    }
    const trip = await this.tripsRepo.findOne({
      where: { companyId, id: tripId, deletedAt: IsNull() },
      select: ['id', 'maneuverCode'],
    });
    if (!trip) {
      throw new NotFoundException(`Trip ${tripId} not found`);
    }

    const uploaded = await this.fileService.upload(
      TRIP_DOCUMENT_STORAGE_FOLDER,
      file,
    );
    const maxSort = await this.documentsRepo
      .createQueryBuilder('d')
      .select('MAX(d.sort_order)', 'max')
      .where('d.trip_id = :tripId', { tripId })
      .getRawOne<{ max: string | null }>();
    const sortOrder = Number(maxSort?.max ?? -1) + 1;

    const saved = await this.documentsRepo.save(
      this.documentsRepo.create({
        tripId,
        documentKind,
        fileName: uploaded.originalName,
        storageKey: uploaded.url,
        contentType: file.mimetype || null,
        sizeBytes: String(file.size),
        sortOrder: Number.isFinite(sortOrder) ? sortOrder : 0,
      }),
    );

    await this.activityEvents.record({
      companyId,
      kind: TRIP_DOCUMENT_ADDED_ACTIVITY.kind,
      entityType: 'trip',
      entityId: tripId,
      subjectLabel: tripActivitySubjectLabel(
        trip.maneuverCode,
        tripId,
        trip.clientName,
      ),
      title: TRIP_DOCUMENT_ADDED_ACTIVITY.title,
      actor,
    });

    return {
      id: saved.id,
      tripId: saved.tripId,
      documentKind: saved.documentKind,
      fileName: saved.fileName,
      sortOrder: saved.sortOrder,
    };
  }

  async downloadDocument(
    companyId: number,
    tripId: number,
    documentId: number,
  ) {
    const document = await this.findDocumentForTrip(
      companyId,
      tripId,
      documentId,
    );
    if (!document.storageKey) {
      throw new NotFoundException(`Document ${documentId} has no stored file`);
    }
    return this.fileService.presignedUrl(document.storageKey);
  }

  async removeDocument(
    companyId: number,
    tripId: number,
    documentId: number,
  ) {
    const document = await this.findDocumentForTrip(
      companyId,
      tripId,
      documentId,
    );
    if (document.storageKey) {
      await this.fileService.remove(document.storageKey);
    }
    await this.documentsRepo.delete({ id: documentId, tripId });
    return { id: documentId, deleted: true };
  }

  private async findDocumentForTrip(
    companyId: number,
    tripId: number,
    documentId: number,
  ): Promise<TripDocument> {
    await this.assertTripExists(companyId, tripId);
    const document = await this.documentsRepo.findOne({
      where: { id: documentId, tripId },
    });
    if (!document) {
      throw new NotFoundException(`Document ${documentId} not found`);
    }
    return document;
  }

  private async findIncidentForTrip(
    companyId: number,
    tripId: number,
    incidentId: number,
  ): Promise<TripIncident> {
    await this.assertTripExists(companyId, tripId);
    const incident = await this.incidentsRepo.findOne({
      where: { id: incidentId, tripId },
    });
    if (!incident) {
      throw new NotFoundException(`Incident ${incidentId} not found`);
    }
    return incident;
  }

  private async findIncidentImageForTrip(
    companyId: number,
    tripId: number,
    incidentId: number,
    imageId: number,
  ): Promise<TripIncidentImage> {
    await this.findIncidentForTrip(companyId, tripId, incidentId);
    const image = await this.incidentImagesRepo.findOne({
      where: { id: imageId, tripIncidentId: incidentId },
    });
    if (!image) {
      throw new NotFoundException(`Image ${imageId} not found`);
    }
    return image;
  }

  private async assertTripExists(
    companyId: number,
    tripId: number,
  ): Promise<void> {
    const row = await this.tripsRepo.findOne({
      where: { companyId, id: tripId, deletedAt: IsNull() },
      select: ['id'],
    });
    if (!row) {
      throw new NotFoundException(`Trip ${tripId} not found`);
    }
  }

  async findClientCargoHistory(
    companyId: number,
    clientIdRef: string,
  ): Promise<ClientCargoHistoryResponseDto> {
    const clientId = await this.resolveClientId(companyId, clientIdRef);
    if (!clientId) {
      return { items: [] };
    }

    const rows = await this.tripsRepo.find({
      where: { companyId, clientId, deletedAt: IsNull() },
      select: {
        cargoDescription: true,
        operationType: true,
        containerType: true,
        cargoCategory: true,
        loadType: true,
        approximateWeightTons: true,
        createdAt: true,
      },
      order: { createdAt: 'DESC' },
    });

    const seen = new Set<string>();
    const items: ClientCargoHistoryResponseDto['items'] = [];

    for (const row of rows) {
      const raw = row.cargoDescription?.trim() ?? '';
      if (!raw) {
        continue;
      }
      const key = this.normalizeCargoDescription(raw);
      if (seen.has(key)) {
        continue;
      }
      seen.add(key);
      items.push({
        description: raw,
        operationType: row.operationType,
        containerType: row.containerType,
        cargoCategory: row.cargoCategory,
        loadType: row.loadType,
        approximateWeightTons: row.approximateWeightTons?.trim() ?? '',
      });
    }

    return { items };
  }

  async create(
    companyId: number,
    dto: CreateTripDto,
    rawBody: Record<string, unknown> = {},
    actor?: AuthUser,
  ) {
    rejectLegacyScheduleFields(rawBody);
    rejectClientTripStatusMutation(rawBody);
    rejectClientTripStatusMutation(dto as unknown as Record<string, unknown>);
    let planned;
    try {
      planned = parseRequiredPlannedScheduleFromCreateDto(dto);
    } catch (err) {
      if (
        err instanceof BadRequestException &&
        err.message === REQUIRED_PLANNED_SCHEDULE_MESSAGE
      ) {
        this.logInvalidCreateAttempt(companyId, dto);
      }
      throw err;
    }
    assertLoadDateAgainstDeparture(
      dto.loadDate ? new Date(dto.loadDate) : undefined,
      planned.plannedDepartureAt,
    );

    const seq = await this.nextManeuverSequence(companyId);
    const prefix = maneuverCodePrefixFromClientName(dto.clientName ?? '');
    const maneuverCode =
      dto.maneuverCode?.trim() || formatManeuverCode(prefix, seq);

    let clientId = dto.clientId
      ? await this.resolveClientId(companyId, dto.clientId)
      : undefined;
    if (!clientId && dto.clientName) {
      const client = await this.clientsRepo.findOne({
        where: { companyId, name: dto.clientName.trim() },
      });
      clientId = client?.id;
    }

    const defaultOriginCenter =
      await this.operationalCenters.getDefaultEntity(companyId);
    const originCenterId =
      parseOptionalNumericId(dto.originOperationalCenterId) ??
      defaultOriginCenter.id;
    const destinationRateId = await this.destinationRates.resolveRateIdForTrip(
      companyId,
      dto.destinationRateId,
      {
        originOperationalCenterId: originCenterId,
        destinationPostalCode: dto.destinationPostalCode,
        destinationLocality: dto.destinationLocality,
      },
    );
    let routeDistanceKm = dto.routeDistanceKm;
    if (destinationRateId != null && routeDistanceKm == null) {
      const matchedRate = await this.destinationRates.getRateEntity(
        companyId,
        destinationRateId,
      );
      if (matchedRate?.routeDistanceKm) {
        routeDistanceKm = Number(matchedRate.routeDistanceKm);
      }
    }
    const distanceFields = this.resolveDistanceFieldsForPersist(routeDistanceKm);

    const operationConfig = await this.resolveOperationConfig(
      companyId,
      dto.operationType,
    );

    if (!dto.unitId?.trim()) {
      throw new BadRequestException('unitId is required');
    }
    const ignoreCurrentAvailability = isCompletedHistoricalSchedule(
      planned.plannedCompletionAt,
    );
    const assignmentSchedule = ignoreCurrentAvailability
      ? undefined
      : {
          plannedDepartureAt: planned.plannedDepartureAt,
          plannedCompletionAt: planned.plannedCompletionAt,
        };
    const resolvedUnitId = await this.resolveUnitId(companyId, dto.unitId, {
      ignoreCurrentAvailability,
      ...assignmentSchedule,
    });
    if (resolvedUnitId == null) {
      throw new BadRequestException('unitId is required');
    }
    const resolvedOperatorId = dto.operatorId
      ? await this.resolveOperatorId(companyId, dto.operatorId, {
          ignoreCurrentAvailability,
          ...assignmentSchedule,
        })
      : undefined;

    await this.tripLoadPlaces.findOrCreate(companyId, dto.loadPlace);

    const { cargoFields, containerSlots } =
      this.resolveCreateTripCargoAndContainers(dto, operationConfig.code);

    const initialStatus = 'scheduled';
    const createdAt = new Date();

    const entity = this.tripsRepo.create({
      companyId,
      maneuverCode,
      clientId,
      clientName: dto.clientName,
      unitId: resolvedUnitId,
      operatorId: resolvedOperatorId,
      status: initialStatus,
      plannedDepartureAt: planned.plannedDepartureAt,
      plannedArrivalAt: planned.plannedArrivalAt,
      plannedCompletionAt: planned.plannedCompletionAt,
      statusChangedAt: createdAt,
      statusChangedBy: 'system',
      createdBy:
        actor?.name?.trim() || actor?.username?.trim() || undefined,
      operationType: operationConfig.code,
      operationConfigurationId: operationConfig.id,
      loadType: dto.loadType,
      ...cargoFields,
      cargoDescription: dto.cargoDescription,
      approximateWeightTons: dto.approximateWeightTons,
      loadDate: dto.loadDate ? new Date(dto.loadDate) : undefined,
      loadPlace: dto.loadPlace?.trim() || undefined,
      creditDays: dto.creditDays ?? 0,
      routeDistanceKm: distanceFields?.routeDistanceKm,
      maneuverKind: dto.maneuverKind,
      dieselLiters: dto.dieselLiters,
      dieselAmount: dto.dieselAmount,
      casetasAmount: dto.casetasAmount,
      operatorQuota: dto.operatorQuota,
      perDiemAmount: dto.perDiemAmount,
      clientCharge: dto.clientCharge,
      paymentMethod: dto.paymentMethod,
      requiresInvoice: dto.requiresInvoice,
      originPostalCode: dto.originPostalCode,
      originCityMunicipality: dto.originCityMunicipality,
      originLocality: dto.originLocality,
      destinationPostalCode: dto.destinationPostalCode,
      destinationCityMunicipality: dto.destinationCityMunicipality,
      destinationLocality: dto.destinationLocality,
      destinationRateId,
      hasClientBilling: dto.hasClientBilling ?? !!dto.clientName?.trim(),
    });
    const equipmentIds = dto.equipmentIds?.length
      ? await this.resolveEquipmentIds(companyId, dto.equipmentIds, {
          ignoreCurrentAvailability,
          ...assignmentSchedule,
        })
      : [];

    const company = await this.companiesRepo.findOne({
      where: { id: companyId },
      select: [
        'id',
        'operationalAnalysisEnabled',
        'tripAutoMaintenanceProvisionPercent',
        'tripAutoFuelPaymentMethod',
        'tripAutoTollsPaymentMethod',
        'tripAutoPerDiemPaymentMethod',
        'tripAutoControlPaymentMethod',
        'tripAutoOperationalControlLabel',
      ],
    });

    // Maniobra + equipos enganchados + gastos automáticos en una sola
    // transacción: o queda todo registrado o no queda nada (antes se
    // compensaba a mano con un rollback manual que podía quedar a medias).
    const trip = await this.tripsRepo.manager.transaction(async (em) => {
      const saved = await em.getRepository(Trip).save(entity);

      await this.replaceTripContainers(saved.id, containerSlots, em);

      if (equipmentIds.length) {
        await this.syncEquipment(saved.id, equipmentIds, em);
      }

      if (company?.operationalAnalysisEnabled !== false) {
        const rawPercent = company?.tripAutoMaintenanceProvisionPercent;
        const provisionPercent =
          rawPercent != null && rawPercent !== '' ? Number(rawPercent) : 5;
        const safePercent =
          Number.isFinite(provisionPercent) && provisionPercent >= 0
            ? provisionPercent
            : 5;
        try {
          await this.expensesService.createAutoExpensesForTrip(
            companyId,
            saved,
            {
              maintenanceProvisionPercent: safePercent,
              fuelPaymentMethod: company?.tripAutoFuelPaymentMethod,
              tollsPaymentMethod: company?.tripAutoTollsPaymentMethod,
              perDiemPaymentMethod: company?.tripAutoPerDiemPaymentMethod,
              controlPaymentMethod: company?.tripAutoControlPaymentMethod,
              operationalControlLabel: company?.tripAutoOperationalControlLabel,
            },
            em,
          );
        } catch (err) {
          this.logger.error(
            `Auto expenses failed for trip ${saved.id} (company ${companyId})`,
            err instanceof Error ? err.stack : String(err),
          );
          throw new InternalServerErrorException(
            'No se pudo crear la maniobra: falló el registro de gastos automáticos.',
          );
        }
      }

      return saved;
    });

    await this.tripLifecycle.applyLifecycleChainForTrip(
      trip,
      new Date(),
      'system',
    );

    const tripForFleetSync = await this.getTripEntity(companyId, trip.id);
    await this.fleetStatusSync.syncForTrip(tripForFleetSync);

    return this.findOne(companyId, trip.id);
  }

  async update(
    companyId: number,
    tripId: number,
    dto: UpdateTripDto,
    rawBody: Record<string, unknown> = {},
    actor?: AuthUser,
  ) {
    rejectLegacyScheduleFields(rawBody);
    rejectClientTripStatusMutation(rawBody);
    rejectClientTripStatusMutation(dto as unknown as Record<string, unknown>);
    assertNoSnapshotMutation(rawBody);
    assertNoSnapshotMutationDto(dto);
    const trip = await this.getTripEntity(companyId, tripId);
    const previousUnitId = trip.unitId ?? null;
    const previousOperatorId = trip.operatorId ?? null;
    const previousEquipmentIds = (trip.tripEquipment ?? []).map(
      (row) => row.equipmentId,
    );
    const {
      equipmentIds,
      plannedDepartureAt,
      plannedArrivalAt,
      plannedCompletionAt,
      clientId,
      unitId,
      operatorId,
      operationType,
      loadDate,
      loadPlace,
      emptyDeliveryAt,
      emptyDeliveryPlace,
      emptyDeliveryJustification,
      plannedDatesJustification,
      ...rest
    } = dto;
    const hasPlannedDatesPatch = [
      plannedDepartureAt,
      plannedArrivalAt,
      plannedCompletionAt,
      loadDate,
      loadPlace,
    ].some((value) => value !== undefined);
    this.assertScheduledDatesAreEditable(
      trip,
      {
        plannedDepartureAt,
        plannedArrivalAt,
        plannedCompletionAt,
        loadDate,
        loadPlace,
      },
      plannedDatesJustification,
    );
    this.assertEmptyDeliveryAllowed(
      trip,
      emptyDeliveryAt,
      emptyDeliveryPlace,
      emptyDeliveryJustification,
    );
    const plannedPatch = validatePlannedScheduleUpdate(trip, {
      plannedDepartureAt,
      plannedArrivalAt,
      plannedCompletionAt,
    });
    const resultingDeparture =
      plannedPatch.plannedDepartureAt ?? trip.plannedDepartureAt;
    const resultingLoadDate =
      loadDate !== undefined
        ? loadDate
          ? new Date(loadDate)
          : undefined
        : trip.loadDate;
    assertLoadDateAgainstDeparture(resultingLoadDate, resultingDeparture);
    const ignoreCurrentAvailability =
      trip.status === 'completed' ||
      isCompletedHistoricalSchedule(
        plannedPatch.plannedCompletionAt ?? trip.plannedCompletionAt,
      );
    const resultingPlannedDeparture =
      plannedPatch.plannedDepartureAt ?? trip.plannedDepartureAt;
    const resultingPlannedCompletion =
      plannedPatch.plannedCompletionAt ?? trip.plannedCompletionAt;
    const assignmentSchedule = ignoreCurrentAvailability
      ? undefined
      : {
          plannedDepartureAt: resultingPlannedDeparture,
          plannedCompletionAt: resultingPlannedCompletion,
        };
    const operationPatch =
      operationType !== undefined
        ? await this.resolveOperationConfig(companyId, operationType)
        : null;

    let resolvedUnitIdForPatch: number | undefined | null = undefined;
    let resolvedOperatorIdForPatch: number | undefined | null = undefined;

    if (unitId !== undefined) {
      if (!String(unitId).trim()) {
        throw new BadRequestException('unitId cannot be cleared');
      }
      resolvedUnitIdForPatch = await this.resolveUnitId(companyId, unitId, {
        excludeTripId: tripId,
        ignoreCurrentAvailability,
        ...assignmentSchedule,
      });
    }

    if (operatorId !== undefined) {
      resolvedOperatorIdForPatch = operatorId
        ? await this.resolveOperatorId(companyId, operatorId, {
            excludeTripId: tripId,
            ignoreCurrentAvailability,
            ...assignmentSchedule,
          })
        : undefined;
    }

    if (
      !ignoreCurrentAvailability &&
      trip.status === 'scheduled' &&
      (hasPlannedDatesPatch || unitId !== undefined || operatorId !== undefined)
    ) {
      const previewTrip = {
        id: trip.id,
        unitId:
          resolvedUnitIdForPatch !== undefined
            ? resolvedUnitIdForPatch ?? undefined
            : trip.unitId ?? undefined,
        operatorId:
          resolvedOperatorIdForPatch !== undefined
            ? resolvedOperatorIdForPatch ?? undefined
            : trip.operatorId ?? undefined,
        plannedDepartureAt: resultingPlannedDeparture,
        plannedCompletionAt: resultingPlannedCompletion,
        returnAt: trip.returnAt ?? null,
        status: trip.status,
      };
      await this.assertScheduledTripDoesNotOverlapPeers(
        companyId,
        previewTrip,
        equipmentIds
          ? await this.resolveEquipmentIds(companyId, equipmentIds, {
              excludeTripId: tripId,
              ignoreCurrentAvailability,
              ...assignmentSchedule,
            })
          : (trip.tripEquipment ?? []).map((row) => row.equipmentId),
      );
    }

    const emptyDeliveryAtDate = this.validateEmptyDeliveryAt(
      trip,
      plannedPatch.plannedCompletionAt,
      emptyDeliveryAt,
    );

    await this.tripLoadPlaces.findOrCreate(companyId, loadPlace);
    await this.tripLoadPlaces.findOrCreate(companyId, emptyDeliveryPlace);

    await this.tripsRepo.update(
      { id: tripId, companyId },
      {
        ...rest,
        ...(loadDate !== undefined
          ? { loadDate: loadDate ? new Date(loadDate) : undefined }
          : {}),
        ...(loadPlace !== undefined
          ? { loadPlace: loadPlace?.trim() || undefined }
          : {}),
        ...(emptyDeliveryAt !== undefined
          ? { emptyDeliveryAt: emptyDeliveryAtDate }
          : {}),
        ...(emptyDeliveryPlace !== undefined
          ? { emptyDeliveryPlace: emptyDeliveryPlace?.trim() || undefined }
          : {}),
        ...(operationPatch && {
          operationType: operationPatch.code,
          operationConfigurationId: operationPatch.id,
        }),
        ...(plannedPatch.plannedDepartureAt && {
          plannedDepartureAt: plannedPatch.plannedDepartureAt,
        }),
        ...(plannedPatch.plannedArrivalAt && {
          plannedArrivalAt: plannedPatch.plannedArrivalAt,
        }),
        ...(plannedPatch.plannedCompletionAt && {
          plannedCompletionAt: plannedPatch.plannedCompletionAt,
        }),
        ...(clientId !== undefined && {
          clientId: clientId
            ? await this.resolveClientId(companyId, clientId)
            : undefined,
        }),
        ...(unitId !== undefined && { unitId: resolvedUnitIdForPatch }),
        ...(operatorId !== undefined && {
          operatorId: resolvedOperatorIdForPatch,
        }),
      },
    );
    if (equipmentIds) {
      const resolvedEquipmentIds = await this.resolveEquipmentIds(
        companyId,
        equipmentIds,
        {
          excludeTripId: tripId,
          ignoreCurrentAvailability,
          ...assignmentSchedule,
        },
      );
      await this.syncEquipment(tripId, resolvedEquipmentIds);
    }

    const resourceAssignmentChanged =
      unitId !== undefined ||
      operatorId !== undefined ||
      equipmentIds !== undefined;

    const updatedTrip = await this.getTripEntity(companyId, tripId);
    if (resourceAssignmentChanged) {
      const releasedUnitIds: number[] = [];
      const releasedOperatorIds: number[] = [];
      const releasedEquipmentIds: number[] = [];

      if (
        unitId !== undefined &&
        previousUnitId != null &&
        previousUnitId !== updatedTrip.unitId
      ) {
        releasedUnitIds.push(previousUnitId);
      }
      if (
        operatorId !== undefined &&
        previousOperatorId != null &&
        previousOperatorId !== updatedTrip.operatorId
      ) {
        releasedOperatorIds.push(previousOperatorId);
      }
      if (equipmentIds !== undefined) {
        const currentEquipmentIdSet = new Set(
          (updatedTrip.tripEquipment ?? []).map((row) => row.equipmentId),
        );
        for (const equipmentId of previousEquipmentIds) {
          if (!currentEquipmentIdSet.has(equipmentId)) {
            releasedEquipmentIds.push(equipmentId);
          }
        }
      }

      await this.fleetStatusSync.syncForTripAfterUpdate(
        {
          id: updatedTrip.id,
          companyId: updatedTrip.companyId,
          status: updatedTrip.status,
          unitId: updatedTrip.unitId,
          operatorId: updatedTrip.operatorId,
        },
        {
          unitIds: releasedUnitIds,
          operatorIds: releasedOperatorIds,
          equipmentIds: releasedEquipmentIds,
        },
      );
    } else {
      await this.fleetStatusSync.syncForTrip({
        id: updatedTrip.id,
        companyId: updatedTrip.companyId,
        status: updatedTrip.status,
        unitId: updatedTrip.unitId,
        operatorId: updatedTrip.operatorId,
      });
    }

    const updatedTripEntity = await this.getTripEntity(companyId, tripId);
    if (hasPlannedDatesPatch) {
      const authorDisplayName =
        actor?.name?.trim() || actor?.username?.trim() || 'Usuario';
      await this.incidentsRepo.save(
        this.incidentsRepo.create({
          tripId: trip.id,
          description:
            `Fechas programadas actualizadas por ${authorDisplayName}. ` +
            `Salida: ${updatedTripEntity.plannedDepartureAt.toLocaleString('es-MX')}. ` +
            `Llegada cliente: ${updatedTripEntity.plannedArrivalAt.toLocaleString('es-MX')}. ` +
            `Fin: ${updatedTripEntity.plannedCompletionAt.toLocaleString('es-MX')}. ` +
            `Fecha de carga: ${updatedTripEntity.loadDate?.toLocaleString('es-MX') ?? '—'}. ` +
            `Lugar de carga: ${updatedTripEntity.loadPlace?.trim() || '—'}. ` +
            `Justificación: ${plannedDatesJustification!.trim()}`,
          postedBy: actor?.username?.trim() || 'system',
          isIncident: false,
        }),
      );
    }
    if (
      trip.emptyDeliveryAt &&
      (emptyDeliveryAt !== undefined || emptyDeliveryPlace !== undefined)
    ) {
      const authorDisplayName =
        actor?.name?.trim() || actor?.username?.trim() || 'Usuario';
      const nextDate = emptyDeliveryAt
        ? new Date(emptyDeliveryAt).toLocaleString('es-MX')
        : trip.emptyDeliveryAt.toLocaleString('es-MX');
      const nextPlace =
        emptyDeliveryPlace?.trim() || trip.emptyDeliveryPlace?.trim() || '—';
      await this.incidentsRepo.save(
        this.incidentsRepo.create({
          tripId: trip.id,
          description:
            `Entrega de vacío actualizada por ${authorDisplayName}. ` +
            `Nueva fecha: ${nextDate}. Lugar: ${nextPlace}. ` +
            `Justificación: ${emptyDeliveryJustification!.trim()}`,
          postedBy: actor?.username?.trim() || 'system',
          isIncident: false,
        }),
      );
    }
    const patchActivity = tripPatchActivity(dto);
    await this.activityEvents.record({
      companyId,
      kind: patchActivity.kind,
      entityType: 'trip',
      entityId: tripId,
      subjectLabel: tripActivitySubjectLabel(
        updatedTripEntity.maneuverCode,
        tripId,
        updatedTripEntity.clientName,
      ),
      title: patchActivity.title,
      actor,
    });

    if (
      hasPlannedDatesPatch &&
      (updatedTripEntity.status === 'in_transit' ||
        updatedTripEntity.status === 'scheduled')
    ) {
      await this.warnPeersIfScheduleOverlap(
        companyId,
        updatedTripEntity,
        actor,
      );
    }

    return this.findOne(companyId, tripId);
  }

  async cancel(companyId: number, tripId: number, dto: CancelTripDto) {
    const trip = await this.getTripEntity(companyId, tripId);
    const note = dto.note?.trim() ?? '';
    if (dto.falseManeuver && !note) {
      throw new BadRequestException(
        'La maniobra en falso requiere un detalle o explicación breve.',
      );
    }
    if (trip.status === 'completed') {
      throw new BadRequestException(
        'No se puede cancelar una maniobra ya completada.',
      );
    }
    await this.tripsRepo.update(
      { id: trip.id, companyId },
      {
        status: 'cancelled',
        falseManeuver: dto.falseManeuver || undefined,
        cancellationNote: note || undefined,
      },
    );
    await this.fleetStatusSync.syncForTrip({
      id: trip.id,
      companyId: trip.companyId,
      status: 'cancelled',
      unitId: trip.unitId,
      operatorId: trip.operatorId,
    });
    return this.findOne(companyId, tripId);
  }

  async addIncident(
    companyId: number,
    tripId: number,
    dto: AddIncidentDto,
    actor?: AuthUser,
  ) {
    if (actor) {
      assertTripBitacoraAccess(actor, dto.isIncident === true);
    }
    const trip = await this.getTripEntity(companyId, tripId);
    this.assertTripFollowUpStillOpen(trip);
    const isIncident = dto.isIncident === true;
    const description = (dto.description ?? '').trim();
    const postedBy = dto.postedBy.trim();
    if (!postedBy) {
      throw new BadRequestException('postedBy is required');
    }
    const savedIncident = await this.incidentsRepo.save(
      this.incidentsRepo.create({
        tripId: trip.id,
        description,
        postedBy,
        isIncident,
      }),
    );
    await syncTripIncidentMarkers(
      this.tripsRepo,
      this.incidentsRepo,
      trip.id,
      companyId,
    );
    await this.activityEvents.record({
      companyId,
      kind: isIncident
        ? COMPANY_ACTIVITY_KIND.INCIDENT_REPORTED
        : COMPANY_ACTIVITY_KIND.BITACORA_MESSAGE,
      entityType: 'trip',
      entityId: trip.id,
      subjectLabel: trip.maneuverCode?.trim() || `M-${trip.id}`,
      title: isIncident ? 'Incidente reportado' : 'Nuevo mensaje en bitácora',
      actor,
      metadata: { incidentId: savedIncident.id },
    });
    const tripResponse = await this.findOne(companyId, tripId);
    return {
      ...tripResponse,
      lastBitacoraEntryId: savedIncident.id,
    };
  }

  async uploadIncidentImage(
    companyId: number,
    tripId: number,
    incidentId: number,
    file: Express.Multer.File,
    actor?: AuthUser,
  ) {
    if (!file?.buffer?.length) {
      throw new BadRequestException('file is required');
    }
    const mime = (file.mimetype || '').toLowerCase();
    if (
      !(TRIP_INCIDENT_IMAGE_MIME_TYPES as readonly string[]).includes(mime)
    ) {
      throw new BadRequestException(
        'Solo se permiten imágenes JPG, PNG, WEBP o GIF.',
      );
    }
    const trip = await this.getTripEntity(companyId, tripId);
    this.assertTripFollowUpStillOpen(trip);
    const incident = await this.findIncidentForTrip(
      companyId,
      tripId,
      incidentId,
    );
    if (actor) {
      assertTripBitacoraAccess(actor, incident.isIncident === true);
    }

    const uploaded = await this.fileService.upload(
      TRIP_INCIDENT_IMAGE_STORAGE_FOLDER,
      file,
    );
    const maxSort = await this.incidentImagesRepo
      .createQueryBuilder('img')
      .select('MAX(img.sort_order)', 'max')
      .where('img.trip_incident_id = :incidentId', { incidentId })
      .getRawOne<{ max: string | null }>();
    const sortOrder = Number(maxSort?.max ?? -1) + 1;

    const saved = await this.incidentImagesRepo.save(
      this.incidentImagesRepo.create({
        tripIncidentId: incident.id,
        fileName: uploaded.originalName,
        storageKey: uploaded.url,
        contentType: file.mimetype || null,
        sizeBytes: String(file.size),
        sortOrder: Number.isFinite(sortOrder) ? sortOrder : 0,
      }),
    );

    return {
      id: saved.id,
      tripIncidentId: saved.tripIncidentId,
      fileName: saved.fileName,
      contentType: saved.contentType,
      sortOrder: saved.sortOrder,
    };
  }

  async downloadIncidentImage(
    companyId: number,
    tripId: number,
    incidentId: number,
    imageId: number,
  ) {
    const image = await this.findIncidentImageForTrip(
      companyId,
      tripId,
      incidentId,
      imageId,
    );
    if (!image.storageKey) {
      throw new NotFoundException(`Image ${imageId} has no stored file`);
    }
    return this.fileService.presignedUrl(image.storageKey);
  }

  async updateActualSchedule(
    companyId: number,
    tripId: number,
    dto: UpdateActualScheduleDto,
    rawBody: Record<string, unknown>,
    user: AuthUser,
  ) {
    rejectDisallowedActualScheduleBodyKeys(rawBody);
    const trip = await this.getTripEntity(companyId, tripId);

    if (trip.status !== 'in_transit') {
      throw new BadRequestException(
        'Solo maniobras en curso pueden actualizar fechas reales.',
      );
    }

    const hasAnyDateField =
      dto.departureAt !== undefined ||
      dto.arrivedAt !== undefined ||
      dto.returnAt !== undefined;

    if (!hasAnyDateField) {
      throw new BadRequestException(
        'Indica al menos una fecha real para actualizar.',
      );
    }

    const incoming: Partial<Record<ActualScheduleFieldKey, Date>> = {};
    if (dto.departureAt !== undefined) {
      incoming.departureAt = parseOptionalIsoDate(
        dto.departureAt,
        'departureAt',
      )!;
    }
    if (dto.arrivedAt !== undefined) {
      incoming.arrivedAt = parseOptionalIsoDate(dto.arrivedAt, 'arrivedAt')!;
    }
    if (dto.returnAt !== undefined) {
      incoming.returnAt = parseOptionalIsoDate(dto.returnAt, 'returnAt')!;
    }

    const current = {
      departureAt: trip.departureAt ?? null,
      arrivedAt: trip.arrivedAt ?? null,
      returnAt: trip.returnAt ?? null,
    };

    const deltas = detectActualScheduleDeltas(current, incoming);
    if (deltas.length === 0) {
      throw new BadRequestException('No hay cambios en fechas reales.');
    }

    if (
      trip.status === 'in_transit' &&
      deltas.some((delta) => delta.field === 'departureAt')
    ) {
      throw new BadRequestException(
        'No se puede modificar la salida real en maniobras en curso.',
      );
    }

    const justification = dto.justification?.trim() ?? '';
    if (!justification) {
      throw new BadRequestException(
        'La justificación es obligatoria cuando se modifican fechas reales.',
      );
    }

    const nextValues = applyActualScheduleDeltas(current, deltas);
    assertActualScheduleChronology(nextValues, {
      plannedDepartureAt: trip.plannedDepartureAt,
      plannedArrivalAt: trip.plannedArrivalAt,
      plannedCompletionAt: trip.plannedCompletionAt,
    });

    const patch: Partial<
      Pick<typeof trip, 'departureAt' | 'arrivedAt' | 'returnAt'>
    > = {};
    for (const delta of deltas) {
      patch[delta.field] = delta.next;
    }

    await this.tripsRepo.update({ id: trip.id, companyId }, patch);

    const updatedAt = new Date();
    const authorDisplayName =
      user.name?.trim() || user.username?.trim() || 'Usuario';
    await this.incidentsRepo.save(
      this.incidentsRepo.create({
        tripId: trip.id,
        description: buildConsolidatedScheduleUpdateIncidentDescription({
          deltas,
          planned: {
            plannedDepartureAt: trip.plannedDepartureAt,
            plannedArrivalAt: trip.plannedArrivalAt,
            plannedCompletionAt: trip.plannedCompletionAt,
          },
          justification,
          authorDisplayName,
        }),
        postedBy: user.username.trim(),
        isIncident: false,
      }),
    );

    const reloaded = await this.getTripEntity(companyId, tripId);
    await this.tripLifecycle.applyLifecycleChainForTrip(
      reloaded,
      updatedAt,
      'system',
    );
    if (deltas.some((delta) => delta.field === 'returnAt')) {
      await this.warnPeersIfScheduleOverlap(companyId, reloaded, user);
    }

    await this.activityEvents.record({
      companyId,
      kind: TRIP_TRACKING_UPDATED_ACTIVITY.kind,
      entityType: 'trip',
      entityId: tripId,
      subjectLabel: tripActivitySubjectLabel(
        reloaded.maneuverCode,
        tripId,
        reloaded.clientName,
      ),
      title: TRIP_TRACKING_UPDATED_ACTIVITY.title,
      actor: user,
    });

    return this.findOne(companyId, tripId);
  }

  async setClientCollected(
    companyId: number,
    tripId: number,
    collected: boolean,
    actor?: AuthUser,
    collectedAtRaw?: string,
  ) {
    const trip = await this.getTripEntity(companyId, tripId);
    if (trip.hasClientBilling === false) {
      throw new BadRequestException(
        'Esta maniobra no tiene cobro a cliente registrado.',
      );
    }
    if (trip.status !== 'completed' && trip.status !== 'cancelled') {
      throw new BadRequestException(
        'Solo maniobras completadas o canceladas pueden marcarse como cobradas.',
      );
    }
    const balanceRow = mapTripEntityToBalanceRow(trip);
    const existingPayments = await this.tripClientPayments.listPaymentsForTripIds(
      companyId,
      [tripId],
    );
    const receivable = tripCreditReceivableWithPayments(balanceRow, existingPayments);
    const trimmedCollectedAt = collectedAtRaw?.trim();
    const paidAt = collected
      ? trimmedCollectedAt
        ? parseOptionalIsoDate(trimmedCollectedAt, 'collectedAt')!
        : new Date()
      : null;

    if (collected && receivable <= 0.004) {
      return this.findOne(companyId, tripId);
    }
    if (
      !collected &&
      receivable > 0 &&
      existingPayments.length === 0 &&
      trip.clientCollectedAt == null
    ) {
      return this.findOne(companyId, tripId);
    }

    if (collected && paidAt) {
      await this.tripClientPayments.applyRemainingAsPayment({
        companyId,
        tripId,
        paidAt,
      });
    } else if (!collected) {
      await this.tripClientPayments.revertAllPaymentsForTrip(companyId, tripId);
    }
    const maneuverRef = trip.maneuverCode?.trim() || `#${trip.id}`;
    const clientLabel = trip.clientName?.trim() || 'Cliente';
    await this.activityEvents.record({
      companyId,
      kind: collected
        ? COMPANY_ACTIVITY_KIND.PAYMENT_CONFIRMED
        : COMPANY_ACTIVITY_KIND.PAYMENT_REVERTED,
      entityType: 'trip',
      entityId: trip.id,
      subjectLabel: `${clientLabel} · maniobra ${maneuverRef}`,
      title: collected
        ? 'Cobro a cliente confirmado'
        : 'Confirmación de cobro a cliente removida',
      actor,
      metadata: {
        tripId: trip.id,
        clientId: trip.clientId,
        amount: Number(trip.clientCharge ?? 0),
        collected,
      },
    });
    return this.findOne(companyId, tripId);
  }

  async softDelete(companyId: number, tripId: number, actor: AuthUser) {
    this.assertAdmin(actor);
    const trip = await this.getTripEntity(companyId, tripId, {
      includeDeleted: true,
    });
    if (trip.deletedAt) {
      throw new BadRequestException('La maniobra ya fue eliminada.');
    }

    const equipmentIds = (trip.tripEquipment ?? []).map(
      (row) => row.equipmentId,
    );
    const activeFleetStatuses = new Set(['scheduled', 'in_transit']);
    const releasesFleet = activeFleetStatuses.has(trip.status);
    const wasCompleted = trip.status === 'completed';

    const deletedAt = new Date();
    const deletedBy =
      actor.name?.trim() ||
      actor.username?.trim() ||
      actor.role?.trim() ||
      'admin';

    // Descartar gastos, revertir odómetro y marcar la eliminación son un
    // todo-o-nada: sin transacción un fallo intermedio dejaría cabos sueltos.
    const discardedExpenses = await this.tripsRepo.manager.transaction(
      async (em) => {
        const discarded = await this.expensesService.discardByTripId(
          companyId,
          trip.id,
          em,
        );

        if (wasCompleted) {
          await this.unitTripOdometer.reverseCreditForTrip(trip, em);
        }

        // Sin rastro en el feed de notificaciones/actividad.
        await this.activityEvents.purgeForTrip(companyId, trip.id, em);

        await em.getRepository(Trip).update(
          { id: trip.id, companyId },
          {
            deletedAt,
            deletedBy,
            ...(releasesFleet ? { status: 'cancelled' } : {}),
          },
        );
        return discarded;
      },
    );

    await this.fleetStatusSync.reconcileReleasedFleetResources(companyId, {
      unitIds: trip.unitId != null ? [trip.unitId] : [],
      operatorIds: trip.operatorId != null ? [trip.operatorId] : [],
      equipmentIds,
    });

    this.logger.warn({
      event_type: 'trip.soft_deleted',
      companyId,
      tripId: trip.id,
      maneuverCode: trip.maneuverCode,
      previousStatus: trip.status,
      discardedExpenses,
      deletedBy,
    });

    return {
      id: tripId,
      deleted: true,
      deletedAt: deletedAt.toISOString(),
      discardedExpenses,
    };
  }

  private resolveCreateTripCargoAndContainers(
    dto: CreateTripDto,
    operationCode: string,
  ): {
    cargoFields: {
      cargoCategory: string;
      containerType: string;
      containerNumber?: string;
    };
    containerSlots: NormalizedTripContainerSlot[];
  } {
    try {
      const containerSlots = resolveTripContainersForCreate({
        cargoCategory: dto.cargoCategory,
        operationType: operationCode,
        containerType: dto.containerType,
        containerNumber: dto.containerNumber,
        containers: dto.containers,
      });
      const primary = primaryContainerFromSlots(containerSlots);
      const cargoFields = resolveTripCargoFields({
        cargoCategory: dto.cargoCategory,
        containerType: primary.containerType,
        containerNumber: primary.containerNumber,
      });
      return { cargoFields, containerSlots };
    } catch (err) {
      const code = err instanceof Error ? err.message : '';
      if (code === 'INVALID_CONTAINER_SLOT') {
        throw new BadRequestException(
          'Solo se permiten los slots de contenedor válidos para esta configuración.',
        );
      }
      throw new BadRequestException(
        'El número de contenedor debe tener 4 letras y 7 dígitos (formato ISO).',
      );
    }
  }

  private async replaceTripContainers(
    tripId: number,
    slots: readonly NormalizedTripContainerSlot[],
    em?: EntityManager,
  ): Promise<void> {
    const repo = em ? em.getRepository(TripContainer) : this.tripContainersRepo;
    await repo.delete({ tripId });
    if (slots.length === 0) {
      return;
    }
    await repo.save(
      slots.map((slot) =>
        repo.create({
          tripId,
          slot: slot.slot,
          containerType: slot.containerType,
          containerNumber: slot.containerNumber,
        }),
      ),
    );
  }

  private logInvalidCreateAttempt(companyId: number, dto: CreateTripDto): void {
    this.logger.warn({
      event_type: 'trip.invalid_create_attempt',
      reason: MISSING_PLANNED_FIELDS_REASON,
      companyId,
      clientName: dto.clientName,
      originLocality: dto.originLocality,
      destinationLocality: dto.destinationLocality,
      hasPlannedDepartureAt: Boolean(dto.plannedDepartureAt?.trim()),
      hasPlannedArrivalAt: Boolean(dto.plannedArrivalAt?.trim()),
      hasPlannedCompletionAt: Boolean(dto.plannedCompletionAt?.trim()),
    });
  }

  private assertAdmin(actor: AuthUser): void {
    if (!isAdminRole(actor.role)) {
      throw new ForbiddenException(
        'Solo administradores pueden eliminar maniobras.',
      );
    }
  }

  /** Fechas planeadas y datos de carga se congelan al comenzar la maniobra. */
  private assertScheduledDatesAreEditable(
    trip: Trip,
    patch: {
      plannedDepartureAt?: string;
      plannedArrivalAt?: string;
      plannedCompletionAt?: string;
      loadDate?: string;
      loadPlace?: string;
    },
    justification: string | undefined,
  ): void {
    const hasDatePatch = Object.values(patch).some(
      (value) => value !== undefined,
    );
    if (hasDatePatch && trip.status !== 'scheduled') {
      throw new BadRequestException(
        'Las fechas planeadas y los datos de carga solo pueden editarse mientras la maniobra está programada.',
      );
    }
    if (hasDatePatch && !justification?.trim()) {
      throw new BadRequestException(
        'La justificación es obligatoria al actualizar las fechas programadas.',
      );
    }
  }

  /** Entrega de vacío: opcional; solo en curso o completada. */
  private assertEmptyDeliveryAllowed(
    trip: Trip,
    emptyDeliveryAt: string | undefined,
    emptyDeliveryPlace: string | undefined,
    justification: string | undefined,
  ): void {
    if (emptyDeliveryAt === undefined && emptyDeliveryPlace === undefined) {
      return;
    }
    if (trip.status !== 'in_transit' && trip.status !== 'completed') {
      throw new BadRequestException(
        'La entrega de vacío solo puede registrarse cuando la maniobra está en curso o completada.',
      );
    }
    if (!emptyDeliveryAt?.trim() || !emptyDeliveryPlace?.trim()) {
      throw new BadRequestException(
        'La fecha y el lugar de entrega de vacío son obligatorios.',
      );
    }
    if (trip.emptyDeliveryAt && !justification?.trim()) {
      throw new BadRequestException(
        'La justificación es obligatoria al actualizar una entrega de vacío.',
      );
    }
    this.assertTripFollowUpStillOpen(trip);
  }

  /**
   * Tras 7 días de completada, la maniobra queda cerrada a entrega de vacío
   * y bitácora (notas / fotos).
   */
  private assertTripFollowUpStillOpen(trip: Trip): void {
    if (!isTripFollowUpLocked(trip)) {
      return;
    }
    throw new BadRequestException(
      'La maniobra quedó cerrada: pasaron más de 7 días desde su completado. Ya no se puede modificar la entrega de vacío ni la bitácora.',
    );
  }

  /**
   * Entrega de vacío: la fecha nunca puede ser menor al fin planeado ni al
   * fin real de la maniobra. Devuelve la fecha lista para persistir.
   */
  private validateEmptyDeliveryAt(
    trip: Trip,
    patchedPlannedCompletionAt: Date | undefined,
    emptyDeliveryAt: string | undefined,
  ): Date | undefined {
    if (!emptyDeliveryAt) {
      return undefined;
    }
    const value = new Date(emptyDeliveryAt);
    if (Number.isNaN(value.getTime())) {
      throw new BadRequestException(
        'La fecha de entrega de vacío no es válida.',
      );
    }
    const plannedCompletion =
      patchedPlannedCompletionAt ?? trip.plannedCompletionAt;
    if (
      plannedCompletion &&
      value.getTime() < new Date(plannedCompletion).getTime()
    ) {
      throw new BadRequestException(
        'La entrega de vacío no puede ser anterior al fin planeado de la maniobra.',
      );
    }
    if (trip.returnAt && value.getTime() < new Date(trip.returnAt).getTime()) {
      throw new BadRequestException(
        'La entrega de vacío no puede ser anterior al fin real de la maniobra.',
      );
    }
    return value;
  }

  private async getTripEntity(
    companyId: number,
    tripId: number,
    opts?: { includeDeleted?: boolean },
  ) {
    const trip = await this.tripsRepo.findOne({
      where: { companyId, id: tripId },
      relations: [...this.tripRelations],
    });
    if (!trip) {
      throw new NotFoundException(`Trip ${tripId} not found`);
    }
    if (!opts?.includeDeleted && trip.deletedAt) {
      throw new NotFoundException(`Trip ${tripId} not found`);
    }
    return trip;
  }

  /**
   * Drawer: sin foto de operador ni unidad completa. Mutaciones siguen
   * usando `getTripEntity` con relaciones enteras.
   */
  private async getTripEntityForDrawer(companyId: number, tripId: number) {
    const trip = await this.tripsRepo.findOne({
      where: { companyId, id: tripId },
      relations: [
        'client',
        'tripEquipment',
        'incidents',
        'incidents.images',
        'documents',
      ],
    });
    if (!trip || trip.deletedAt) {
      throw new NotFoundException(`Trip ${tripId} not found`);
    }
    const [unit, operator] = await Promise.all([
      trip.unitId
        ? this.unitsRepo.findOne({
            where: { companyId, id: trip.unitId },
            select: ['id', 'plate', 'trailerBrandAbbr', 'trailerYear'],
          })
        : Promise.resolve(null),
      trip.operatorId
        ? this.operatorsRepo.findOne({
            where: { companyId, id: trip.operatorId },
            select: ['id', 'name', 'licenseNumber', 'licenseExpiresOn'],
          })
        : Promise.resolve(null),
    ]);
    trip.unit = unit ?? undefined;
    trip.operator = operator ?? undefined;
    return trip;
  }

  private async loadAuthorLookupForUsernames(
    companyId: number,
    usernames: readonly string[],
  ): Promise<IncidentAuthorLookup> {
    if (usernames.length === 0) {
      return buildIncidentAuthorLookup([]);
    }
    const users = await this.usersRepo.find({
      where: { companyId, username: In([...usernames]) },
      select: ['username', 'displayName', 'jobTitle', 'role'],
    });
    return buildIncidentAuthorLookup(users);
  }

  private async nextManeuverSequence(companyId: number): Promise<number> {
    // Solo maniobras vivas: el folio de una eliminada queda liberado.
    const rows = await this.tripsRepo.find({
      where: { companyId, deletedAt: IsNull() },
      select: ['maneuverCode'],
    });
    let max = 0;
    for (const row of rows) {
      const match = /-(\d+)$/.exec(row.maneuverCode);
      if (match) {
        max = Math.max(max, Number(match[1]));
      }
    }
    return max + 1;
  }

  private async syncEquipment(
    tripId: number,
    equipmentIds: number[],
    manager?: EntityManager,
  ) {
    const repo = manager
      ? manager.getRepository(TripEquipment)
      : this.tripEquipmentRepo;
    await repo.delete({ tripId });
    const rows = equipmentIds.slice(0, 2).map((equipmentId, index) =>
      repo.create({
        tripId,
        equipmentId,
        position: index + 1,
      }),
    );
    if (rows.length) {
      await repo.save(rows);
    }
  }

  private normalizeCargoDescription(value: string): string {
    return value.trim().replace(/\s+/g, ' ');
  }

  private async resolveClientId(
    companyId: number,
    ref: string,
  ): Promise<number | undefined> {
    const clientId = parseOptionalNumericId(ref, 'Client');
    if (!clientId) {
      return undefined;
    }
    const row = await this.clientsRepo.findOne({
      where: { companyId, id: clientId },
      select: ['id'],
    });
    if (!row) {
      throw new NotFoundException(`Client ${clientId} not found`);
    }
    return row.id;
  }

  private async resolveUnitId(
    companyId: number,
    ref: string,
    options?: {
      excludeTripId?: number;
      ignoreCurrentAvailability?: boolean;
      plannedDepartureAt?: Date;
      plannedCompletionAt?: Date;
    },
  ): Promise<number | undefined> {
    const unitId = parseOptionalNumericId(ref, 'Unit');
    if (!unitId) {
      return undefined;
    }
    const row = await this.unitsRepo.findOne({
      where: { companyId, id: unitId },
      select: ['id', 'isActive', 'status'],
    });
    if (!row) {
      throw new NotFoundException(`Unit ${unitId} not found`);
    }
    assertFleetResourceAssignableForTrip(row, 'Unit');
    if (!options?.ignoreCurrentAvailability) {
      const candidateWindow = this.assignmentScheduleWindow(options);
      await assertResourceNotOnActiveTrip(
        this.tripsRepo,
        this.tripEquipmentRepo,
        companyId,
        'unit',
        row.id,
        'Unit',
        options?.excludeTripId,
        candidateWindow,
      );
    }
    return row.id;
  }

  private async resolveOperatorId(
    companyId: number,
    ref: string,
    options?: {
      excludeTripId?: number;
      ignoreCurrentAvailability?: boolean;
      plannedDepartureAt?: Date;
      plannedCompletionAt?: Date;
    },
  ): Promise<number | undefined> {
    const operatorId = parseOptionalNumericId(ref, 'Operator');
    if (!operatorId) {
      return undefined;
    }
    const row = await this.operatorsRepo.findOne({
      where: { companyId, id: operatorId },
      select: ['id', 'isActive', 'status'],
    });
    if (!row) {
      throw new NotFoundException(`Operator ${operatorId} not found`);
    }
    assertFleetResourceAssignableForTrip(row, 'Operator');
    if (!options?.ignoreCurrentAvailability) {
      const candidateWindow = this.assignmentScheduleWindow(options);
      await assertResourceNotOnActiveTrip(
        this.tripsRepo,
        this.tripEquipmentRepo,
        companyId,
        'operator',
        row.id,
        'Operator',
        options?.excludeTripId,
        candidateWindow,
      );
    }
    return row.id;
  }

  private async resolveOperationConfig(
    companyId: number,
    rawCode: string,
  ): Promise<{
    code: string;
    id?: number;
  }> {
    const lowered = rawCode.trim().toLowerCase();
    const code =
      normalizeOperationConfigCode(
        lowered === 'full' ? 'doble-articulado' : rawCode,
      ) || lowered;
    if (!code) {
      return { code: '' };
    }
    const config = await this.operationConfigurations.findByCode(
      companyId,
      code,
    );
    if (config) {
      return {
        code: config.code,
        id: config.id,
      };
    }
    return { code };
  }

  private resolveDistanceFieldsForPersist(
    routeDistanceKm: number | undefined,
  ): { routeDistanceKm: string } | undefined {
    if (routeDistanceKm === undefined || routeDistanceKm === null) {
      return undefined;
    }
    const breakdown = resolveTripOperationalDistance(routeDistanceKm);
    return {
      routeDistanceKm: String(breakdown.routeDistanceKm),
    };
  }

  private async resolveEquipmentIds(
    companyId: number,
    refs: string[],
    options?: {
      excludeTripId?: number;
      ignoreCurrentAvailability?: boolean;
      plannedDepartureAt?: Date;
      plannedCompletionAt?: Date;
    },
  ): Promise<number[]> {
    const out: number[] = [];
    for (const ref of refs) {
      const equipmentId = parseOptionalNumericId(ref, 'Equipment');
      if (!equipmentId) {
        continue;
      }
      const row = await this.equipmentRepo.findOne({
        where: { companyId, id: equipmentId },
        select: ['id', 'isActive', 'status'],
      });
      if (row) {
        assertFleetResourceAssignableForTrip(row, 'Equipment');
        if (!options?.ignoreCurrentAvailability) {
          const candidateWindow = this.assignmentScheduleWindow(options);
          await assertResourceNotOnActiveTrip(
            this.tripsRepo,
            this.tripEquipmentRepo,
            companyId,
            'equipment',
            row.id,
            'Equipment',
            options?.excludeTripId,
            candidateWindow,
          );
        }
        out.push(row.id);
      }
    }
    return out;
  }

  private assignmentScheduleWindow(options?: {
    plannedDepartureAt?: Date;
    plannedCompletionAt?: Date;
  }) {
    if (!options?.plannedDepartureAt || !options?.plannedCompletionAt) {
      return undefined;
    }
    return tripScheduleWindowFromCandidate(
      options.plannedDepartureAt,
      options.plannedCompletionAt,
    );
  }

  private async loadActiveTripsWithEquipment(
    companyId: number,
  ): Promise<Trip[]> {
    return this.tripsRepo.find({
      where: {
        companyId,
        status: In(['scheduled', 'in_transit']),
        deletedAt: IsNull(),
      },
      relations: ['tripEquipment'],
    });
  }

  private async assertScheduledTripDoesNotOverlapPeers(
    companyId: number,
    trip: {
      id: number;
      unitId?: number | null;
      operatorId?: number | null;
      plannedDepartureAt: Date;
      plannedCompletionAt: Date;
      returnAt?: Date | null;
      status: string;
    },
    equipmentIds: readonly number[],
  ): Promise<void> {
    if (trip.status !== 'scheduled') {
      return;
    }
    const window = tripScheduleWindowFromEntity(trip);
    const peers = await this.loadActiveTripsWithEquipment(companyId);
    const overlaps = findScheduleOverlapsAmongTrips(
      window,
      peers,
      trip as Trip,
      [...equipmentIds],
      trip.id,
    );
    if (overlaps.length === 0) {
      return;
    }
    const other = overlaps[0]!;
    const otherCode = other.maneuverCode?.trim() || String(other.id);
    throw new BadRequestException(
      `Las fechas se solapan con la maniobra activa ${otherCode}. Ajusta el horario o la asignación.`,
    );
  }

  private async warnPeersIfScheduleOverlap(
    companyId: number,
    trip: Trip,
    actor?: AuthUser | null,
  ): Promise<void> {
    const equipmentIds = (trip.tripEquipment ?? []).map((row) => row.equipmentId);
    const peers = await this.loadActiveTripsWithEquipment(companyId);
    await recordTripScheduleOverlapWarnings(this.activityEvents, {
      companyId,
      sourceTrip: trip,
      sourceEquipmentIds: equipmentIds,
      peerTrips: peers,
      actor,
    });
  }
}
