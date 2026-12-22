import { FOOD_SEGMENTS, mergeSegments, normalizeSegment, SEGMENT_MAX, segmentKey } from '@delivery360/shared';

describe('ramo do restaurante', () => {
  it('lista padrão sem repetidos e dentro do limite', () => {
    expect(new Set(FOOD_SEGMENTS.map(segmentKey)).size).toBe(FOOD_SEGMENTS.length);
    expect(FOOD_SEGMENTS.every((s) => s.length <= SEGMENT_MAX)).toBe(true);
  });

  it('junta os já cadastrados sem repetir e em ordem', () => {
    const all = mergeSegments(['Fondue', 'pizzaria', null, 'fondue']);
    expect(all).toHaveLength(FOOD_SEGMENTS.length + 1);
    expect(all).toContain('Fondue');
    expect(all[0]).toBe('Açaiteria');
  });

  it('usa o nome da lista mesmo sem acento, em maiúsculas ou sem hífen', () => {
    const all = mergeSegments([]);
    expect(normalizeSegment('ACAITERIA', all)).toBe('Açaiteria');
    expect(normalizeSegment(' self service ', all)).toBe('Self-service');
  });

  it('ramo novo entra arrumado; vazio fica sem ramo', () => {
    expect(normalizeSegment('  CASA  DE FONDUE ', [])).toBe('Casa de fondue');
    expect(normalizeSegment('Casa do BBQ', [])).toBe('Casa do BBQ');
    expect(normalizeSegment(' - ', [])).toBeNull();
  });
});
