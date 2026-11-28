import { geocodeAddress } from './address-geocoding';

const endpoint = new URL('https://geocoder.example.test/search');
const input = { street: 'Av. dos Ingás', number: '123', city: 'Sinop - MT', neighborhood: 'Centro', postalCode: '78550001' };
const result = {
  lat: '-11.86', lon: '-55.50',
  address: {
    country_code: 'br', city: 'Sinop', 'ISO3166-2-lvl4': 'BR-MT', road: 'Avenida dos Ingás',
    house_number: '123', suburb: 'Centro', postcode: '78550-001',
  },
};

afterEach(() => jest.restoreAllMocks());

it('localiza a rua, número, CEP e cidade, sem enviar outros dados do pedido', async () => {
  const fetch = jest.spyOn(global, 'fetch').mockResolvedValue(Response.json([result]));
  await expect(geocodeAddress(endpoint, input)).resolves.toEqual({ kind: 'FOUND', point: { lat: -11.86, lng: -55.50 } });
  const url = new URL(String(fetch.mock.calls[0][0]));
  expect(url.searchParams.get('countrycodes')).toBe('br');
  expect(url.searchParams.get('q')).toBe('Av. dos Ingás, 123, Sinop, Mato Grosso, 78550-001');
});

it('deixa uma rua sem número, de outra cidade ou com CEP diferente para conferência', async () => {
  jest.spyOn(global, 'fetch').mockResolvedValue(Response.json([
    { ...result, address: { ...result.address, house_number: undefined } },
    { ...result, address: { ...result.address, city: 'Sorriso' } },
    { ...result, address: { ...result.address, postcode: '78550-999' } },
  ]));
  await expect(geocodeAddress(endpoint, input)).resolves.toEqual({ kind: 'REVIEW' });
});

it('não escolhe automaticamente entre endereços iguais em pontos diferentes', async () => {
  jest.spyOn(global, 'fetch').mockResolvedValue(Response.json([result, { ...result, lat: '-11.88' }]));
  await expect(geocodeAddress(endpoint, input)).resolves.toEqual({ kind: 'REVIEW' });
});

it('permite tentar novamente quando o provedor está indisponível', async () => {
  jest.spyOn(global, 'fetch').mockResolvedValue(new Response(null, { status: 503 }));
  await expect(geocodeAddress(endpoint, input)).resolves.toEqual({ kind: 'RETRY' });
});
