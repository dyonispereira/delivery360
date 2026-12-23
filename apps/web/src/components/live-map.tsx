'use client';

import { useEffect, useRef, useState } from 'react';
import type { Map as LeafletMap, Marker, Polyline } from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { distanceMeters, formatDistance } from '@delivery360/shared';

type Point = { lat: number; lng: number };

const pin = (emoji: string, bg: string) =>
  `<div style="display:flex;align-items:center;justify-content:center;width:40px;height:40px;border-radius:9999px;background:${bg};border:3px solid #fff;box-shadow:0 2px 6px rgba(0,0,0,.35);font-size:20px">${emoji}</div>`;

/** Tempo para o motoboy "andar" de uma posição até a próxima no mapa (fica fluido entre as atualizações). */
const GLIDE_MS = 2_500;

/**
 * Mapa do acompanhamento: a loja, a casa do cliente e o motoboy se movendo ao vivo.
 * Se o endereço não foi localizado, o cliente pode mostrar a própria posição (fica só no navegador dele).
 * Mapa: OpenStreetMap via Leaflet (sem chave de API).
 */
export function LiveMap({
  courier,
  courierName,
  store,
  destination,
  storeName,
}: {
  courier: Point | null;
  courierName: string | null;
  store: Point | null;
  destination: Point | null;
  storeName?: string | null;
}) {
  const box = useRef<HTMLDivElement>(null);
  const map = useRef<LeafletMap | null>(null);
  const L = useRef<typeof import('leaflet') | null>(null);
  const courierMarker = useRef<Marker | null>(null);
  const storeMarker = useRef<Marker | null>(null);
  const homeMarker = useRef<Marker | null>(null);
  const meMarker = useRef<Marker | null>(null);
  const line = useRef<Polyline | null>(null);
  const shown = useRef<Point | null>(null);
  const glide = useRef<number | null>(null);
  const [ready, setReady] = useState(false);
  const [me, setMe] = useState<Point | null>(null);
  const [meState, setMeState] = useState<'idle' | 'asking' | 'denied'>('idle');
  const [follow, setFollow] = useState(true);
  const fittedCourier = useRef(false);
  const watchId = useRef<number | null>(null);

  const home = destination ?? me;

  // Cria o mapa uma vez.
  useEffect(() => {
    let cancelled = false;
    void import('leaflet').then((leaflet) => {
      if (cancelled || !box.current || map.current) return;
      L.current = leaflet;
      const start = courier ?? destination ?? store ?? { lat: -15.6, lng: -56.1 };
      map.current = leaflet.map(box.current, { zoomControl: true, attributionControl: true }).setView([start.lat, start.lng], 15);
      leaflet
        .tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '&copy; OpenStreetMap' })
        .addTo(map.current);
      // Quando o cliente mexe no mapa, para de seguir o motoboy até ele tocar em "Centralizar".
      map.current.on('dragstart', () => setFollow(false));
      setReady(true);
    });
    return () => {
      cancelled = true;
      if (glide.current) cancelAnimationFrame(glide.current);
      if (watchId.current !== null) navigator.geolocation?.clearWatch(watchId.current);
      map.current?.remove();
      map.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Loja e casa: marcadores fixos.
  useEffect(() => {
    const m = map.current;
    const leaflet = L.current;
    if (!ready || !m || !leaflet) return;
    const place = (ref: typeof storeMarker, p: Point | null, emoji: string, bg: string, label: string) => {
      if (!p) { ref.current?.remove(); ref.current = null; return; }
      if (ref.current) ref.current.setLatLng([p.lat, p.lng]);
      else ref.current = leaflet.marker([p.lat, p.lng], { icon: leaflet.divIcon({ html: pin(emoji, bg), className: '', iconSize: [40, 40], iconAnchor: [20, 20] }) }).addTo(m).bindTooltip(label);
    };
    place(storeMarker, store, '🏪', '#1b1411', storeName ?? 'Restaurante');
    place(homeMarker, destination, '🏠', '#3d7053', 'Sua casa');
    place(meMarker, destination ? null : me, '📍', '#3d7053', 'Você');
  }, [ready, store?.lat, store?.lng, destination?.lat, destination?.lng, me?.lat, me?.lng, storeName]); // eslint-disable-line react-hooks/exhaustive-deps

  // Motoboy: anda suavemente da posição anterior até a nova.
  useEffect(() => {
    const m = map.current;
    const leaflet = L.current;
    if (!ready || !m || !leaflet) return;
    if (!courier) {
      courierMarker.current?.remove();
      courierMarker.current = null;
      shown.current = null;
      return;
    }
    if (!courierMarker.current) {
      courierMarker.current = leaflet
        .marker([courier.lat, courier.lng], { icon: leaflet.divIcon({ html: pin('🛵', '#cc4007'), className: '', iconSize: [40, 40], iconAnchor: [20, 20] }), zIndexOffset: 1000 })
        .addTo(m)
        .bindTooltip(courierName ?? 'Entregador');
      shown.current = courier;
      return;
    }
    const from = shown.current ?? courier;
    const to = courier;
    if (glide.current) cancelAnimationFrame(glide.current);
    const t0 = performance.now();
    const step = (now: number) => {
      const k = Math.min(1, (now - t0) / GLIDE_MS);
      const p = { lat: from.lat + (to.lat - from.lat) * k, lng: from.lng + (to.lng - from.lng) * k };
      shown.current = p;
      courierMarker.current?.setLatLng([p.lat, p.lng]);
      line.current?.setLatLngs(home ? [[p.lat, p.lng], [home.lat, home.lng]] : []);
      if (k < 1) glide.current = requestAnimationFrame(step);
    };
    glide.current = requestAnimationFrame(step);
  }, [ready, courier?.lat, courier?.lng, courierName]); // eslint-disable-line react-hooks/exhaustive-deps

  // Linha tracejada do motoboy até a casa.
  useEffect(() => {
    const m = map.current;
    const leaflet = L.current;
    if (!ready || !m || !leaflet) return;
    const from = shown.current ?? courier;
    if (!from || !home) { line.current?.remove(); line.current = null; return; }
    const latlngs: [number, number][] = [[from.lat, from.lng], [home.lat, home.lng]];
    if (line.current) line.current.setLatLngs(latlngs);
    else line.current = leaflet.polyline(latlngs, { color: '#cc4007', weight: 3, opacity: 0.7, dashArray: '6 8' }).addTo(m);
  }, [ready, !!courier, home?.lat, home?.lng]); // eslint-disable-line react-hooks/exhaustive-deps

  // Enquadra loja, motoboy e casa; se o cliente mexeu no mapa, só volta a enquadrar quando tocar em "Centralizar".
  useEffect(() => {
    const m = map.current;
    const leaflet = L.current;
    if (!ready || !m || !leaflet) return;
    const points = [store, courier, home].filter((p): p is Point => !!p);
    if (!courier && !points.length) return;
    if (courier && !fittedCourier.current) fittedCourier.current = true;
    else if (courier && !follow) return;
    if (points.length === 1) m.setView([points[0].lat, points[0].lng], Math.max(m.getZoom(), 15), { animate: true });
    else m.fitBounds(leaflet.latLngBounds(points.map((p) => [p.lat, p.lng] as [number, number])), { padding: [48, 48], maxZoom: 16, animate: true });
  }, [ready, follow, courier?.lat, courier?.lng, home?.lat, home?.lng, store?.lat, store?.lng]); // eslint-disable-line react-hooks/exhaustive-deps

  function showMe() {
    if (!navigator.geolocation) return setMeState('denied');
    setMeState('asking');
    watchId.current = navigator.geolocation.watchPosition(
      (p) => {
        setMe({ lat: p.coords.latitude, lng: p.coords.longitude });
        setMeState('idle');
      },
      () => setMeState('denied'),
      { enableHighAccuracy: true, maximumAge: 30_000 },
    );
  }

  const away = courier && home ? distanceMeters(courier, home) : null;

  return (
    <div className="space-y-2">
      <div className="relative">
        <div ref={box} className="h-80 w-full overflow-hidden rounded-xl border border-zinc-200" aria-label="Mapa da entrega" />
        {courier && !follow && (
          <button
            className="absolute bottom-3 right-3 z-[1000] rounded-full bg-white px-3 py-1.5 text-xs font-semibold shadow"
            onClick={() => setFollow(true)}
          >
            Centralizar
          </button>
        )}
      </div>
      <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-zinc-600">
        {store && <span>🏪 Restaurante</span>}
        {courier && <span>🛵 {courierName ?? 'Entregador'}</span>}
        {home && <span>{destination ? '🏠 Sua casa' : '📍 Você'}</span>}
      </div>
      {away !== null && (
        <p className="text-sm font-medium">{away < 150 ? 'O entregador está chegando!' : `O entregador está a ${formatDistance(away)} de você (em linha reta).`}</p>
      )}
      {!destination && !me && (
        <button className="text-sm text-zinc-900 underline underline-offset-4" onClick={showMe} disabled={meState === 'asking'}>
          {meState === 'asking' ? 'Localizando você...' : meState === 'denied' ? 'Não foi possível pegar sua localização' : 'Mostrar minha localização no mapa'}
        </button>
      )}
    </div>
  );
}
