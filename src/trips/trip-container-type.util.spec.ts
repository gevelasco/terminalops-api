import {
  containerTypeLabelMx,
  normalizeTripContainerType,
} from './trip-container-type.util';

describe('normalizeTripContainerType', () => {
  it('maps pedimento / naviera aliases to dry standard', () => {
    expect(normalizeTripContainerType('20ST')).toBe('20dc');
    expect(normalizeTripContainerType('40gp')).toBe('40dc');
  });

  it('keeps specialized ISO sizes', () => {
    expect(normalizeTripContainerType('40OT')).toBe('40ot');
    expect(normalizeTripContainerType('20rf')).toBe('20rf');
    expect(normalizeTripContainerType('40fr')).toBe('40fr');
  });
});

describe('containerTypeLabelMx', () => {
  it('labels open top and reefer', () => {
    expect(containerTypeLabelMx('40ot')).toContain('Open Top');
    expect(containerTypeLabelMx('40rf')).toContain('reefer');
  });
});