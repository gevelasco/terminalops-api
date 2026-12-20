import type { IncidentAuthorLookup } from 'src/common/utils/incident-author.util';
import { formatIncidentAuthorLabel } from 'src/common/utils/incident-author.util';
import { Operator } from 'src/operators/entities/operator.entity';
import { Unit } from 'src/units/entities/unit.entity';
import { Equipment } from 'src/equipment/entities/equipment.entity';
import { Trip } from 'src/trips/entities/trip.entity';
import { TripIncident } from 'src/trips/entities/trip-incident.entity';
import { exposeTripActualSchedule } from 'src/trips/actual-schedule/resolve-exposed-actual-schedule';
import {
  buildUnitOperationalId,
  buildEquipmentOperationalId,
} from 'src/common/utils/unit-operational-id.util';
import { resolveOperatorTableLabel } from 'src/common/utils/operator-display-name.util';

export type TripResponse = Record<string, unknown>;

export type TripOperationConfigDisplay = {
  name: string;
  maxEquipmentCount: number;
};

export type TripDrawerDisplayExtras = {
  destinationRateSummary?: string | null;
  originOperationalCenterId?: number | null;
  originOperationalCenterLabel?: string | null;
};

export type TripContainerResponseSlot = {
  slot: number;
  containerType: string;
  containerNumber: string | null;
};

export type MapTripToResponseOptions = {
  /**
   * Listado: sin `incidents[]` / `tripDocuments` (usar `hasIncident` denormalizado).
   * Detalle: hidrata bitácora y documentos.
   */
  list?: boolean;
  operationConfig?: TripOperationConfigDisplay | null;
  drawerDisplay?: TripDrawerDisplayExtras;
  /** Solo detalle; evita JOIN en listados (query aparte por trip_id). */
  containers?: TripContainerResponseSlot[];
};

function resolveOperatorLegalName(trip: Trip): string | undefined {
  const joined = trip.operator?.name?.trim();
  return joined || undefined;
}

function resolveOperatorTableDisplayName(trip: Trip): string | undefined {
  if (!trip.operator) {
    return undefined;
  }
  return resolveOperatorTableLabel(trip.operator);
}

function resolveUnitDisplayCode(trip: Trip): string | undefined {
  if (trip.unit) {
    return buildUnitOperationalId(trip.unit);
  }
  return undefined;
}

function tripHasMarkedIncidents(incidents: TripIncident[] | undefined): boolean {
  return (incidents ?? []).some((row) => row.isIncident === true);
}

export function mapTripToResponse(
  trip: Trip,
  equipmentCatalog: Equipment[] = [],
  authorLookup?: IncidentAuthorLookup,
  options?: MapTripToResponseOptions,
): TripResponse {
  const list = options?.list === true;
  const equipmentIds =
    trip.tripEquipment?.map((te) => te.equipmentId) ?? [];
  const equipmentLabels = equipmentIds.map((id) => {
    const row = equipmentCatalog.find((e) => e.id === id);
    if (!row) {
      return String(id);
    }
    return buildEquipmentOperationalId(row);
  });
  const equipmentPublicIds = equipmentIds.map((id) => {
    const row = equipmentCatalog.find((e) => e.id === id);
    return row?.id ?? id;
  });
  const equipmentPlates = equipmentIds.map((id) => {
    const row = equipmentCatalog.find((e) => e.id === id);
    return row?.plate?.trim() || '';
  });
  const exposedActual = exposeTripActualSchedule(trip);
  const mappedIncidents = list
    ? []
    : (trip.incidents ?? []).map((i) => mapIncident(i, authorLookup));

  return {
    id: trip.id,
    companyId: trip.companyId,
    maneuverCode: trip.maneuverCode,
    clientName: trip.clientName,
    clientId: trip.client?.id ?? trip.clientId ?? '',
    unitId: trip.unitId ?? trip.unit?.id ?? '',
    operatorId: trip.operator?.id ?? trip.operatorId ?? '',
    operatorName: list
      ? resolveOperatorTableDisplayName(trip)
      : resolveOperatorLegalName(trip),
    unitOperationalCode: resolveUnitDisplayCode(trip),
    unitPlate: list ? undefined : trip.unit?.plate?.trim() || null,
    equipmentPlates: list ? undefined : equipmentPlates,
    operatorLicenseNumber: list
      ? undefined
      : trip.operator?.licenseNumber?.trim() || null,
    operatorLicenseExpiresOn: list
      ? undefined
      : trip.operator?.licenseExpiresOn?.trim() || null,
    operationConfigurationName: options?.operationConfig?.name ?? null,
    operationConfigurationMaxEquipmentCount:
      options?.operationConfig?.maxEquipmentCount ?? null,
    status: trip.status,
    createdAt: trip.createdAt.toISOString(),
    createdByName: trip.createdBy?.trim() || null,
    plannedDepartureAt: trip.plannedDepartureAt.toISOString(),
    plannedArrivalAt: trip.plannedArrivalAt.toISOString(),
    plannedCompletionAt: trip.plannedCompletionAt.toISOString(),
    statusChangedAt: trip.statusChangedAt?.toISOString() ?? null,
    statusChangedBy: trip.statusChangedBy ?? null,
    completedAt: trip.completedAt?.toISOString() ?? null,
    operationType: trip.operationType,
    operationConfigurationId: trip.operationConfigurationId ?? null,
    operationConfigurationCode: trip.operationType,
    loadType: trip.loadType,
    cargoCategory: trip.cargoCategory,
    containerType: trip.containerType,
    containerNumber: trip.containerNumber?.trim() || null,
    ...(list
      ? {}
      : {
          containers:
            options?.containers?.map((row) => ({
              slot: row.slot,
              containerType: row.containerType,
              containerNumber: row.containerNumber?.trim() || null,
            })) ?? [],
        }),
    cargoDescription: list ? undefined : trip.cargoDescription,
    loadDate: list ? undefined : trip.loadDate?.toISOString() ?? null,
    loadPlace: list ? undefined : trip.loadPlace ?? null,
    emptyDeliveryAt: list ? undefined : trip.emptyDeliveryAt?.toISOString() ?? null,
    emptyDeliveryPlace: list ? undefined : trip.emptyDeliveryPlace ?? null,
    approximateWeightTons: list ? undefined : trip.approximateWeightTons,
    equipment: equipmentLabels,
    equipmentIds: equipmentPublicIds,
    departureAt: exposedActual.departureAt?.toISOString() ?? null,
    arrivedAt: exposedActual.arrivedAt?.toISOString() ?? null,
    returnAt: exposedActual.returnAt?.toISOString() ?? null,
    creditDays: trip.creditDays,
    hasIncident: list
      ? trip.hasIncident === true
      : tripHasMarkedIncidents(trip.incidents),
    incidents: mappedIncidents,
    routeDistanceKm: list
      ? undefined
      : trip.routeDistanceKm
        ? Number(trip.routeDistanceKm)
        : null,
    maneuverKind: list ? undefined : trip.maneuverKind,
    originPostalCode: list ? undefined : trip.originPostalCode,
    originCityMunicipality: list ? undefined : trip.originCityMunicipality,
    originLocality: list ? undefined : trip.originLocality,
    destinationPostalCode: trip.destinationPostalCode,
    destinationCityMunicipality: trip.destinationCityMunicipality,
    destinationLocality: trip.destinationLocality,
    destinationRateId: list ? undefined : trip.destinationRateId ?? null,
    destinationRateSummary: list
      ? undefined
      : options?.drawerDisplay?.destinationRateSummary ?? null,
    originOperationalCenterId: list
      ? undefined
      : options?.drawerDisplay?.originOperationalCenterId ?? null,
    originOperationalCenterLabel: list
      ? undefined
      : options?.drawerDisplay?.originOperationalCenterLabel ?? null,
    dieselLiters: list ? undefined : trip.dieselLiters?.toString(),
    dieselAmount: list ? undefined : trip.dieselAmount?.toString(),
    casetasAmount: list ? undefined : trip.casetasAmount?.toString(),
    operatorQuota: list ? undefined : trip.operatorQuota?.toString(),
    perDiemAmount: list ? undefined : trip.perDiemAmount?.toString(),
    clientCharge: list ? undefined : trip.clientCharge?.toString(),
    paymentMethod: list ? undefined : trip.paymentMethod,
    requiresInvoice: list ? undefined : trip.requiresInvoice,
    hasClientBilling: trip.hasClientBilling,
    falseManeuver: trip.falseManeuver,
    cancellationNote: list ? undefined : trip.cancellationNote,
    clientCollectedAt: list ? undefined : trip.clientCollectedAt?.toISOString() ?? null,
    tripDocuments: list
      ? []
      : (trip.documents ?? [])
          .slice()
          .sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0) || a.id - b.id)
          .map((d) => ({
            id: d.id,
            fileName: d.fileName,
            documentKind: d.documentKind,
          })),
  };
}

function mapIncident(i: TripIncident, authorLookup?: IncidentAuthorLookup) {
  const images = (i.images ?? [])
    .slice()
    .sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0) || a.id - b.id)
    .map((img) => ({
      id: img.id,
      fileName: img.fileName,
      contentType: img.contentType ?? null,
    }));
  return {
    id: i.id,
    description: i.description,
    createdAt: i.createdAt.toISOString(),
    postedBy: i.postedBy,
    postedByLabel: authorLookup
      ? formatIncidentAuthorLabel(i.postedBy, authorLookup)
      : i.postedBy,
    isIncident: i.isIncident === true,
    images,
  };
}

/** Respuesta mínima para vincular gastos a una maniobra (sin drawer / bitácora). */
export type TripExpenseRelationsResponse = {
  id: number;
  maneuverCode: string;
  unitId: number | null;
  operatorId: number | null;
  equipmentIds: number[];
  operatorName: string | null;
  unitOperationalCode: string | null;
  equipment: string[];
};

export function mapTripExpenseRelationsResponse(input: {
  trip: Pick<Trip, 'id' | 'maneuverCode' | 'unitId' | 'operatorId' | 'tripEquipment'>;
  unit: Pick<Unit, 'id' | 'plate' | 'trailerBrandAbbr' | 'trailerYear'> | null;
  operator: Pick<Operator, 'id' | 'name' | 'alias'> | null;
  equipment: Array<
    Pick<Equipment, 'id' | 'plate' | 'trailerBrandAbbr' | 'trailerYear'>
  >;
}): TripExpenseRelationsResponse {
  const equipmentIds = [
    ...new Set((input.trip.tripEquipment ?? []).map((te) => te.equipmentId)),
  ];
  const equipmentLabels = equipmentIds.map((id) => {
    const row = input.equipment.find((e) => e.id === id);
    if (!row) {
      return String(id);
    }
    return buildEquipmentOperationalId(row);
  });
  return {
    id: input.trip.id,
    maneuverCode: input.trip.maneuverCode?.trim() || String(input.trip.id),
    unitId: input.unit?.id ?? input.trip.unitId ?? null,
    operatorId: input.operator?.id ?? input.trip.operatorId ?? null,
    equipmentIds,
    operatorName: input.operator
      ? resolveOperatorTableLabel(input.operator) ?? null
      : null,
    unitOperationalCode: input.unit
      ? buildUnitOperationalId(input.unit)
      : null,
    equipment: equipmentLabels,
  };
}
