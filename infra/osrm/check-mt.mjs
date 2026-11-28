// Pontos públicos de teste. O OSRM recebe longitude antes da latitude.
const cities = [
  ['Cuiabá', '-56.0979,-15.5989;-56.1052,-15.6012'],
  ['Várzea Grande', '-56.1338,-15.6469;-56.1275,-15.6514'],
  ['Nova Mutum', '-56.084266,-13.832355;-56.087841,-13.830884'],
  ['Lucas do Rio Verde', '-55.9148,-13.0552;-55.9080,-13.0572'],
  ['Sorriso', '-55.7112,-12.5442;-55.7060,-12.5500'],
  ['Sinop', '-55.5032,-11.8641;-55.4978,-11.8702'],
];

const origin = (process.argv[2] ?? process.env.DELIVERY_ROUTING_URL ?? 'http://127.0.0.1:5000').replace(/\/$/, '');
const delay = Number(process.env.OSRM_CHECK_INTERVAL_MS ?? 0);
const results = [];

for (const [city, coordinates] of cities) {
  if (results.length && delay > 0) await new Promise((resolve) => setTimeout(resolve, delay));
  try {
    const url = new URL(`${origin}/route/v1/driving/${coordinates}`);
    url.searchParams.set('overview', 'simplified');
    url.searchParams.set('geometries', 'geojson');
    url.searchParams.set('radiuses', '100;100');
    url.searchParams.set('generate_hints', 'false');
    const response = await fetch(url, {
      signal: AbortSignal.timeout(10_000),
      headers: { 'user-agent': 'Delivery360-route-check/1.0 (+https://github.com/dyonispereira/delivery360)' },
    });
    const result = await response.json();
    const route = result.routes?.[0];
    const geometry = route?.geometry?.coordinates;
    if (!response.ok || result.code !== 'Ok') throw new Error(result.code ?? `HTTP ${response.status}`);
    if (!Number.isFinite(route?.distance) || route.distance < 100 || route.distance > 20_000) throw new Error('Distância fora do esperado');
    if (!Number.isFinite(route.duration) || route.duration <= 0) throw new Error('Duração inválida');
    if (route.geometry?.type !== 'LineString' || !Array.isArray(geometry) || geometry.length < 2) {
      throw new Error('Geometria ausente ou inválida');
    }
    if (result.waypoints?.length !== 2 || result.waypoints.some((point) => !Number.isFinite(point.distance) || point.distance > 100)) {
      throw new Error('Ponto fora da malha de ruas do teste');
    }
    results.push({ cidade: city, status: 'OK', metros: Math.round(route.distance), segundos: Math.round(route.duration) });
  } catch (err) {
    results.push({ cidade: city, status: err.cause?.code ?? err.message, metros: '-', segundos: '-' });
    process.exitCode = 1;
  }
}

console.table(results);
