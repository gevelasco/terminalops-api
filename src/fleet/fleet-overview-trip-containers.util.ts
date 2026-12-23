import type { Trip } from 'src/trips/entities/trip.entity';

/** Números de contenedor por slot (1, 2, …), vacío si no hay dato. */
export function fleetOverviewContainerNumbers(trip: Trip): string[] {
  const slots = trip.tripContainers?.length
    ? [...trip.tripContainers].sort((a, b) => a.slot - b.slot)
    : [];
  if (slots.length > 0) {
    return slots.map((row) => row.containerNumber?.trim() ?? '');
  }
  const legacy = trip.containerNumber?.trim();
  return legacy ? [legacy] : [];
}