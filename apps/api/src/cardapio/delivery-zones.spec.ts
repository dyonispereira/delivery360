import { cityKey, sameCity, usesDistance, usesZones, zoneCities, zonesForCity } from '@delivery360/shared';

const zonas = [
  { id: 'a', name: 'Centro', city: '' },
  { id: 'b', name: 'Jardim Paraíso', city: 'Sinop - MT' },
  { id: 'c', name: 'Cristo Rei', city: 'Várzea Grande - MT' },
  { id: 'd', name: 'Irajá', city: 'Rio de Janeiro - RJ' },
];

describe('bairros por cidade', () => {
  it('lê a cidade de vários jeitos', () => {
    expect(cityKey('sinop/MT')).toEqual({ name: 'sinop', uf: 'mt' });
    expect(cityKey('Várzea Grande, MT')).toEqual({ name: 'varzea grande', uf: 'mt' });
    expect(cityKey('Cuiabá')).toEqual({ name: 'cuiaba', uf: null });
    expect(cityKey('  ')).toBeNull();
  });

  it('compara a cidade sem acento e com ou sem UF', () => {
    expect(sameCity('sinop/MT', 'Sinop - MT')).toBe(true);
    expect(sameCity('Sinop', 'Sinop - MT')).toBe(true);
    expect(sameCity('Varzea Grande', 'Várzea Grande - MT')).toBe(true);
    expect(sameCity('Sinop - MT', 'Sinop - PR')).toBe(false);
    expect(sameCity('Sinop', 'Cuiabá')).toBe(false);
  });

  it('mostra só os bairros da cidade do endereço', () => {
    expect(zonesForCity(zonas, 'sinop/MT', 'Cuiabá - MT').map((z) => z.id)).toEqual(['b']);
    expect(zonesForCity(zonas, 'Rio de Janeiro', 'Cuiabá - MT').map((z) => z.id)).toEqual(['d']);
    expect(zonesForCity(zonas, 'Sorriso - MT', 'Cuiabá - MT')).toEqual([]);
  });

  it('bairro sem cidade é da cidade da loja; sem cidade digitada vale a da loja', () => {
    expect(zonesForCity(zonas, '', 'Cuiabá - MT').map((z) => z.id)).toEqual(['a']);
    expect(zonesForCity(zonas, 'cuiaba', 'Cuiabá - MT').map((z) => z.id)).toEqual(['a']);
    expect(zonesForCity(zonas, null, 'Sinop - MT').map((z) => z.id)).toEqual(['a', 'b']);
  });

  it('loja sem cidade cadastrada: sem cidade digitada mostra os bairros sem cidade', () => {
    expect(zonesForCity(zonas, '', null).map((z) => z.id)).toEqual(['a']);
    expect(zonesForCity(zonas, 'Sinop', null).map((z) => z.id)).toEqual(['a', 'b']);
  });

  it('lista as cidades atendidas, a da loja primeiro', () => {
    expect(zoneCities(zonas, 'Sinop - MT')).toEqual(['Sinop - MT', 'Várzea Grande - MT', 'Rio de Janeiro - RJ']);
  });

  it('modo de cobrança', () => {
    expect([usesZones('ZONE'), usesZones('DISTANCE'), usesZones('BOTH')]).toEqual([true, false, true]);
    expect([usesDistance('ZONE'), usesDistance('DISTANCE'), usesDistance('BOTH')]).toEqual([false, true, true]);
  });
});
