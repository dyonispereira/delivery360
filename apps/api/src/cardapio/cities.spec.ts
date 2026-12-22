import { readFileSync } from 'fs';
import { join } from 'path';
import { buildCities, cityKey, resolveCity, searchCities, timezoneForCity, ufOfCity } from '@delivery360/shared';

const root = join(__dirname, '../../../..');
const file = readFileSync(join(root, 'apps/web/public/cidades-br.json'), 'utf8');
const cities = buildCities(JSON.parse(file));
const labels = (text: string, uf?: string) => searchCities(cities, text, uf).map((c) => c.label);

describe('cidades do Brasil', () => {
  it('tem os 5.571 municípios dos 27 estados, sem repetir', () => {
    expect(cities).toHaveLength(5571);
    expect(new Set(cities.map((c) => c.label)).size).toBe(5571);
    expect(new Set(cities.map((c) => c.uf)).size).toBe(27);
  });

  it('o site institucional usa a mesma lista', () => {
    expect(readFileSync(join(root, 'site/js/cidades-br.json'), 'utf8')).toBe(file);
  });

  it('o texto gravado é entendido pelo fuso da loja e pelos bairros por cidade', () => {
    for (const c of cities) {
      expect(ufOfCity(c.label)).toBe(c.uf);
      expect(cityKey(c.label)?.uf).toBe(c.uf.toLowerCase());
      expect(c.label.length).toBeLessThanOrEqual(80);
    }
    expect(timezoneForCity('Várzea Grande - MT')).toBe('America/Cuiaba');
  });

  it('sem texto lista todas; digitando filtra sem ligar para acento', () => {
    expect(searchCities(cities, '')).toHaveLength(5571);
    expect(labels('varzea gr')).toEqual(['Várzea Grande - MT', 'Várzea Grande - PI']);
    expect(labels('cuiab')[0]).toBe('Cuiabá - MT');
    expect(labels('olho dagua').length).toBeGreaterThan(0);
    expect(labels('xyzxyz')).toEqual([]);
  });

  it('nome igual vem antes de nome que só começa com o texto', () => {
    expect(labels('Santos')[0]).toBe('Santos - SP');
    expect(labels('sao paulo')[0]).toBe('São Paulo - SP');
  });

  it('aceita a UF no fim e põe o estado da loja primeiro', () => {
    expect(labels('varzea mt')[0]).toBe('Várzea Grande - MT');
    expect(labels('Sinop - MT')).toEqual(['Sinop - MT']);
    expect(labels('varzea grande', 'PI')[0]).toBe('Várzea Grande - PI');
    expect(labels('', 'MT')[0]).toMatch(/ - MT$/);
  });

  it('completa a UF só quando não há dúvida', () => {
    expect(resolveCity(cities, 'cuiaba')?.label).toBe('Cuiabá - MT');
    expect(resolveCity(cities, 'sinop/mt')?.label).toBe('Sinop - MT');
    expect(resolveCity(cities, 'varzea grande')).toBeNull();
    expect(resolveCity(cities, 'varzea grande', 'MT')?.label).toBe('Várzea Grande - MT');
    expect(resolveCity(cities, 'Distrito da Guia')).toBeNull();
    expect(resolveCity(cities, '')).toBeNull();
  });
});
