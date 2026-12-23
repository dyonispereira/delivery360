'use client';

import { Icon } from '@/components/icons';
import 'leaflet/dist/leaflet.css';
import type { LatLngBounds, Map as LeafletMap, LayerGroup } from 'leaflet';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ErrorBox } from '@/components/ui';
import { api } from '@/lib/api';
import { sharedPointLabel, WhatsappLocationInput } from '@/components/whatsapp-location';

type Point = { lat: number; lng: number };
type Courier = { id: string; name: string; active: boolean; point: Point | null; simulated: boolean };
type Stop = {
  id: string; number: number; customerName: string; address: string; status: string;
  courierId: string | null; point: Point | null; simulated: boolean;
  destinationState?: 'LOCATED' | 'PENDING' | 'REVIEW';
};
type Snapshot = { demo: boolean; couriers: Courier[]; stops: Stop[] };
type Route = { kind: 'ROAD' | 'DIRECT' | 'DEMO' | 'NONE'; points: Point[] };

const colors = ['#1d4ed8', '#c2410c', '#7e22ce', '#be185d', '#0e7490', '#92400e'];
const coords = (point: Point): [number, number] => [point.lat, point.lng];
const routeLabels = { ROAD: 'Rota por ruas', DIRECT: 'Linha direta', DEMO: 'Trajeto simulado', NONE: 'Sem rota' };

export function DeliveryMap({ tenantId, canManage }: { tenantId: string; canManage: boolean }) {
  const container = useRef<HTMLDivElement>(null);
  const map = useRef<LeafletMap | null>(null);
  const layers = useRef<LayerGroup | null>(null);
  const bounds = useRef<LatLngBounds | null>(null);
  const fitted = useRef(false);
  const [leaflet, setLeaflet] = useState<typeof import('leaflet') | null>(null);
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [routes, setRoutes] = useState<Record<string, Route>>({});
  const [courierId, setCourierId] = useState('');
  const [selected, setSelected] = useState('');
  const [pin, setPin] = useState<Point | null>(null);
  const [pinInfo, setPinInfo] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [actionError, setActionError] = useState('');

  const refresh = useCallback(async () => {
    try {
      setSnapshot(await api<Snapshot>('/entregas/map', { tenant: tenantId }));
      setError('');
    } catch (e) {
      setError((e as Error).message);
    }
  }, [tenantId]);

  useEffect(() => {
    void refresh();
    const id = window.setInterval(refresh, 15_000);
    return () => window.clearInterval(id);
  }, [refresh]);

  useEffect(() => {
    let current = true;
    void import('leaflet').then((L) => {
      if (!current || !container.current) return;
      const view = L.map(container.current, { scrollWheelZoom: false }).setView([-15.6, -52], 4);
      L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
        maxZoom: 19, attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
      }).addTo(view);
      map.current = view;
      layers.current = L.layerGroup().addTo(view);
      setLeaflet(L);
    }).catch(() => { if (current) setActionError('Não foi possível iniciar o mapa.'); });
    return () => {
      current = false;
      map.current?.remove();
      map.current = null;
      layers.current = null;
      fitted.current = false;
    };
  }, []);

  const stop = snapshot?.stops.find((item) => item.id === selected);
  const visibleStops = snapshot?.stops.filter((item) => !courierId || item.courierId === courierId) ?? [];
  const visibleCouriers = snapshot?.couriers.filter((item) => !courierId || item.id === courierId) ?? [];
  const colorOf = (id: string) => colors[Math.max(0, snapshot?.couriers.findIndex((item) => item.id === id) ?? 0) % colors.length];
  const targets = visibleCouriers.flatMap((courier) => {
    if (!courier.point) return [];
    const next = stop?.courierId === courier.id ? stop : visibleStops.find((item) => item.courierId === courier.id);
    if (!next?.point) return [];
    const key = [next.id, ...coords(courier.point), ...coords(next.point)].map((n) => typeof n === 'number' ? n.toFixed(4) : n).join('/');
    return [key];
  }).join('|');

  useEffect(() => {
    let current = true;
    setRoutes({});
    if (targets) {
      const ids = targets.split('|').map((entry) => entry.split('/')[0]);
      void Promise.all(ids.map(async (id) => {
        const route = await api<Route>(`/entregas/map/route/${id}`, { tenant: tenantId }).catch(() => null);
        return [id, route] as const;
      })).then((results) => {
        if (current) setRoutes(Object.fromEntries(results.filter((entry): entry is readonly [string, Route] => !!entry[1])));
      });
    }
    return () => { current = false; };
  }, [targets, tenantId]);

  useEffect(() => {
    const view = map.current;
    if (!view || !editing) return;
    const onClick = (event: { latlng: Point }) => { setPin({ lat: event.latlng.lat, lng: event.latlng.lng }); setPinInfo(null); };
    view.on('click', onClick);
    return () => { view.off('click', onClick); };
  }, [editing, leaflet]);

  useEffect(() => {
    if (!leaflet || !snapshot || !layers.current || !map.current) return;
    const group = layers.current;
    group.clearLayers();
    const area = leaflet.latLngBounds([]);
    const label = (value: string) => {
      const element = document.createElement('span');
      element.textContent = value;
      return element;
    };

    for (const item of visibleStops) {
      if (!item.point) continue;
      const location = coords(item.point);
      area.extend(location);
      leaflet.circle(location, { radius: 80, color: '#15803d', weight: 1.5, fillOpacity: 0.16, interactive: false }).addTo(group);
      leaflet.circleMarker(location, {
        radius: item.id === selected ? 8 : 5, color: '#fff', weight: 2, fillColor: '#15803d', fillOpacity: 1,
      }).addTo(group).bindTooltip(label(`#${item.number} · ${item.customerName}`))
        .on('click', () => { if (!editing) selectStop(item); });
      const route = routes[item.id];
      if (item.courierId && route?.points.length > 1) {
        leaflet.polyline(route.points.map(coords), {
          color: colorOf(item.courierId), weight: 4, dashArray: route.kind === 'ROAD' ? undefined : '7 8', interactive: false,
        }).addTo(group);
      }
    }
    for (const courier of visibleCouriers) {
      if (!courier.point) continue;
      const location = coords(courier.point);
      area.extend(location);
      const icon = document.createElement('span');
      icon.textContent = '🛵';
      icon.style.backgroundColor = colorOf(courier.id);
      icon.className = 'flex h-9 w-9 items-center justify-center rounded-full border-2 border-white text-lg shadow-md';
      leaflet.marker(location, { icon: leaflet.divIcon({ html: icon, className: '', iconSize: [36, 36], iconAnchor: [18, 18] }) })
        .addTo(group).bindTooltip(label(courier.name + (courier.simulated ? ' · simulado' : ' · GPS')));
    }
    if (pin) leaflet.circleMarker(coords(pin), { radius: 10, color: '#1d4ed8', fillOpacity: 0.4 }).addTo(group);
    bounds.current = area;
    if (!fitted.current && area.isValid()) {
      map.current.fitBounds(area, { padding: [28, 28], maxZoom: 16 });
      fitted.current = true;
    }
  });

  async function savePin() {
    if (!stop || !pin || saving) return;
    setSaving(true);
    setActionError('');
    try {
      await api(`/entregas/orders/${stop.id}/destination`, { method: 'PATCH', body: pin, tenant: tenantId });
      setEditing(false);
      setPin(null);
      await refresh();
    } catch (e) {
      setActionError((e as Error).message);
    } finally {
      setSaving(false);
    }
  }

  function selectStop(item: Stop) {
    setSelected(item.id);
    setPin(null);
    setEditing(false);
    if (item.point) map.current?.panTo(coords(item.point));
  }

  const gpsCount = visibleCouriers.filter((item) => item.point && !item.simulated).length;
  const missingCount = visibleStops.filter((item) => !item.point).length;

  return (
    <section className="space-y-3" aria-label="Mapa de entregas">
      <ErrorBox message={error || actionError} />
      <header className="card flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-bold">Acompanhamento das entregas</h2>
          <p className="text-sm text-zinc-600">{visibleCouriers.length} motoboys · {gpsCount} com GPS recente · {visibleStops.length} entregas pendentes</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <select className="input w-auto" aria-label="Filtrar motoboy" value={courierId} onChange={(e) => {
            setCourierId(e.target.value);
            setSelected('');
            setEditing(false);
            setPin(null);
            fitted.current = false;
          }}>
            <option value="">Todos os motoboys</option>
            {snapshot?.couriers.map((courier) => <option key={courier.id} value={courier.id}>{courier.name}</option>)}
          </select>
          <button type="button" className="btn-ghost" onClick={() => {
            const area = bounds.current;
            if (area?.isValid()) map.current?.fitBounds(area, { padding: [28, 28], maxZoom: 16 });
          }}>Enquadrar mapa</button>
        </div>
      </header>
      <div className="grid gap-3 xl:grid-cols-[minmax(0,1fr)_21rem]">
        <div className="card overflow-hidden p-0">
          <div ref={container} className={`isolate h-[min(65vh,42rem)] min-h-80 bg-zinc-100 ${editing ? 'cursor-crosshair' : ''}`} aria-label="Posições e trajetos das entregas" />
          <div className="flex flex-wrap gap-x-4 gap-y-1 px-4 py-3 text-xs text-zinc-600">
            <span className="font-semibold text-emerald-800">● Cliente · raio visual de 80 m</span>
            <span className="inline-flex items-center gap-1"><Icon name="bike" className="h-4 w-4" /> Motoboy</span>
            <span>Linha contínua: rota por ruas</span>
            <span>Tracejada: linha direta ou simulação</span>
            {snapshot?.demo && <span className="font-semibold text-amber-800">A Fornalha contém posições simuladas.</span>}
          </div>
        </div>
        <aside className="card space-y-4">
          {stop && (
            <div className="space-y-2 rounded-xl bg-zinc-50 p-3 text-sm">
              <h3 className="font-bold">#{stop.number} · {stop.customerName}</h3>
              <p className="text-zinc-600">{stop.address || 'Endereço não informado'}</p>
              {!stop.point && (
                <p className="text-zinc-600">{stop.destinationState === 'PENDING'
                  ? 'Buscando o endereço. Você também pode marcar o ponto no mapa.'
                  : 'Confirme o ponto no mapa para calcular o trajeto.'}</p>
              )}
              {routes[stop.id] && <p>{routeLabels[routes[stop.id].kind]}</p>}
              {stop.address && (
                <a className="btn-ghost" href={`https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(stop.point ? coords(stop.point).join(',') : stop.address)}`} target="_blank" rel="noreferrer">Abrir no Google Maps</a>
              )}
              {canManage && (editing ? (
                <div className="space-y-2">
                  <p>{pin ? 'Confirme para gravar este ponto.' : 'Toque no local da entrega no mapa ou cole a localização do WhatsApp.'}</p>
                  <WhatsappLocationInput tenant={tenantId} onResolved={(p) => { setPin({ lat: p.lat, lng: p.lng }); setPinInfo(sharedPointLabel(p)); map.current?.panTo([p.lat, p.lng]); }} />
                  {pin && pinInfo && <p className="text-xs text-zinc-600">{pinInfo}</p>}
                  <button type="button" className="btn-primary" disabled={!pin || saving} onClick={savePin}>Salvar ponto</button>
                  <button type="button" className="btn-ghost" onClick={() => { setEditing(false); setPin(null); }}>Cancelar</button>
                </div>
              ) : (
                <button type="button" className="btn-ghost" onClick={() => setEditing(true)}>{stop.point ? 'Ajustar ponto' : 'Marcar no mapa'}</button>
              ))}
            </div>
          )}
          <div>
            <h3 className="text-sm font-bold">Motoboys</h3>
            <ul className="divide-y divide-zinc-100 text-sm">
              {visibleCouriers.map((courier) => (
                <li key={courier.id} className="flex items-center justify-between gap-2 py-2">
                  <span className="font-medium" style={{ color: `color-mix(in oklab, ${colorOf(courier.id)} 55%, var(--color-zinc-900))` }}>{courier.name}</span>
                  <span className="text-xs text-zinc-600">{!courier.active ? 'Inativo' : courier.simulated ? 'Simulado' : courier.point ? 'GPS recente' : 'Sem posição'}</span>
                </li>
              ))}
            </ul>
          </div>
          <div>
            <h3 className="text-sm font-bold">Entregas pendentes</h3>
            {missingCount > 0 && <p className="text-xs text-zinc-600">{missingCount} sem ponto no mapa</p>}
            <ul className="max-h-64 divide-y divide-zinc-100 overflow-auto text-sm">
              {visibleStops.map((item) => (
                <li key={item.id}>
                  <button type="button" className="w-full rounded-md px-1 py-2 text-left hover:bg-zinc-50" aria-pressed={selected === item.id} onClick={() => selectStop(item)}>
                    <span className="block font-medium">#{item.number} · {item.customerName}</span>
                    <span className="text-xs text-zinc-600">{routes[item.id] ? routeLabels[routes[item.id].kind] : item.point ? item.address : item.destinationState === 'PENDING' ? 'Buscando endereço' : 'Conferir ponto no mapa'}</span>
                  </button>
                </li>
              ))}
            </ul>
            {snapshot && !visibleStops.length && <p className="mt-2 text-sm text-zinc-600">Nenhuma entrega pendente.</p>}
          </div>
        </aside>
      </div>
    </section>
  );
}
