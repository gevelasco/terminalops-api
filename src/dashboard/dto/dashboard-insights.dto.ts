export type DashboardOperationalFlowPointDto = {
  date: string;
  trips: number;
  expenses: number;
  revenue: number;
};

export type DashboardTripActivityPointDto = {
  date: string;
  completed: number;
  inTransit: number;
  scheduled: number;
};

/** Días del mes calendario (MX) con maniobras activas (salida → regreso / hoy si en curso). */
export type DashboardFleetMonthActivityPointDto = {
  date: string;
  activeTrips: number;
};

export type DashboardTopDestinationDto = {
  destination: string;
  tripCount: number;
};

export type DashboardRecentTripDto = {
  id: number;
  status: string;
  falseManeuver: boolean;
  operatorName: string;
  destinationLocality: string | null;
  destinationCityMunicipality: string | null;
  destination: string;
  plannedDepartureAt: string | null;
  plannedCompletionAt: string | null;
  clientCharge: string | null;
};

export type DashboardOperationMixSliceDto = {
  operationType: string;
  label: string;
  count: number;
};

export type DashboardInsightsDto = {
  operationalFlow: DashboardOperationalFlowPointDto[];
  tripActivity: DashboardTripActivityPointDto[];
  fleetMonthActivity: DashboardFleetMonthActivityPointDto[];
  topDestinations: DashboardTopDestinationDto[];
  recentTrips: DashboardRecentTripDto[];
  operationMix: DashboardOperationMixSliceDto[];
  operationMixTotal: number;
};
