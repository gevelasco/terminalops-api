/** Catálogo ISO usado en arrastre portuario / carretera (México). */
export const TRIP_CONTAINER_TYPES = [
  '20dc',
  '20hc',
  '20ot',
  '20rf',
  '20fr',
  '40dc',
  '40hc',
  '40ot',
  '40rf',
  '40fr',
  '45hc',
  'na',
] as const;

export type TripContainerTypeCode = (typeof TRIP_CONTAINER_TYPES)[number];

const LABELS: Record<string, string> = {
  '20dc': "20′ DC (seco estándar / GP·ST)",
  '20hc': "20′ HC (seco High Cube)",
  '20ot': "20′ OT (Open Top)",
  '20rf': "20′ RF (refrigerado / reefer)",
  '20fr': "20′ FR (flat rack)",
  '40dc': "40′ DC (seco estándar / GP·ST)",
  '40hc': "40′ HC (seco High Cube)",
  '40ot': "40′ OT (Open Top)",
  '40rf': "40′ RF (refrigerado / reefer)",
  '40fr': "40′ FR (flat rack)",
  '45hc': "45′ HC (seco High Cube)",
  na: 'No aplica',
  /** Valores históricos / pedimento. */
  '20ft': "20′ DC (seco estándar / GP·ST)",
  '40ft': "40′ DC (seco estándar / GP·ST)",
};

/** Nomenclatura de pedimento y navieras → código interno. */
export function normalizeTripContainerType(
  raw: string | null | undefined,
): TripContainerTypeCode {
  const key = String(raw ?? '')
    .trim()
    .toLowerCase();
  if (!key || key === 'na') {
    return 'na';
  }
  switch (key) {
    case '20st':
    case '20gp':
    case '20ft':
      return '20dc';
    case '40st':
    case '40gp':
    case '40ft':
      return '40dc';
    case '20dc':
    case '20hc':
    case '20ot':
    case '20rf':
    case '20fr':
    case '40dc':
    case '40hc':
    case '40ot':
    case '40rf':
    case '40fr':
    case '45hc':
      return key;
    default:
      return 'na';
  }
}

export function isTripContainerTypeCode(
  value: string,
): value is TripContainerTypeCode {
  return (TRIP_CONTAINER_TYPES as readonly string[]).includes(value);
}

export function containerTypeLabelMx(raw: string | null | undefined): string {
  const key = (raw ?? '').trim();
  if (!key) {
    return 'Sin tipo';
  }
  const normalized = normalizeTripContainerType(key);
  if (normalized !== 'na') {
    return LABELS[normalized] ?? normalized;
  }
  return LABELS[key] ?? key.toUpperCase();
}