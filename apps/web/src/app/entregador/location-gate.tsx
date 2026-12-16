'use client';

import { useEffect, useState } from 'react';
import { inAppBrowser, openOutsideSteps, platformOf, unblockLocationSteps, type InAppBrowser, type Platform } from '@delivery360/shared';
import { BrandMark, Icon } from '@/components/icons';

/** Marca que a localização já foi liberada neste celular: nas próximas aberturas o GPS liga sozinho. */
const GPS_KEY = 'r360.motoboy.gps';

export function rememberGps() {
  try { localStorage.setItem(GPS_KEY, 'ok'); } catch { /* sem storage */ }
}

/** Precisa mostrar a tela "Ative a localização"? Não, se já foi liberada antes ou o navegador diz que está permitida. */
export async function needsGpsGate(): Promise<boolean> {
  try {
    if (localStorage.getItem(GPS_KEY) === 'ok') return false;
  } catch { /* sem storage */ }
  try {
    const p = await navigator.permissions?.query({ name: 'geolocation' as PermissionName });
    if (p?.state === 'granted') { rememberGps(); return false; }
  } catch { /* navegador sem a consulta de permissão */ }
  return true;
}

function useDevice(): { app: InAppBrowser; platform: Platform } {
  const [d, setD] = useState<{ app: InAppBrowser; platform: Platform }>({ app: null, platform: 'other' });
  useEffect(() => setD({ app: inAppBrowser(navigator.userAgent), platform: platformOf(navigator.userAgent, navigator.maxTouchPoints) }), []);
  return d;
}

function Steps({ items }: { items: string[] }) {
  return (
    <ol className="list-decimal space-y-1.5 pl-5 text-sm leading-relaxed">
      {items.map((s) => <li key={s}>{s}</li>)}
    </ol>
  );
}

function CopyLink() {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      className="btn-ghost w-full rounded-2xl border border-zinc-200 bg-white py-3.5 text-base font-bold"
      onClick={() => void navigator.clipboard.writeText(window.location.href).then(() => setCopied(true), () => window.prompt('Copie o link:', window.location.href))}
    >
      {copied ? '✓ Link copiado' : '🔗 Copiar link'}
    </button>
  );
}

/** Dentro do WhatsApp/Instagram/Facebook: explica como abrir no Safari (iPhone) ou Chrome (Android). */
function OpenOutside({ app, platform }: { app: Exclude<InAppBrowser, null>; platform: Platform }) {
  const browser = platform === 'ios' ? 'Safari' : 'Chrome';
  return (
    <section className="space-y-3 rounded-2xl bg-amber-50 p-4 text-amber-950 ring-1 ring-amber-200">
      <h2 className="text-lg font-black">Abra no {browser}</h2>
      <p className="text-sm">O navegador de dentro do {app} bloqueia o GPS. Para o cliente acompanhar você no mapa, abra este link no {browser}:</p>
      <Steps items={openOutsideSteps(app, platform)} />
      <CopyLink />
    </section>
  );
}

/**
 * Primeiro acesso: pede a localização explicando por quê. Depois de liberada, não aparece mais
 * (o GPS liga sozinho quando houver pedido). "Agora não" deixa ver as entregas, mas a retirada
 * só é confirmada com o GPS ativo.
 */
export function LocationGate({ onDone }: { onDone: () => void }) {
  const { app, platform } = useDevice();
  const [state, setState] = useState<'idle' | 'asking' | 'denied' | 'nosignal' | 'unsupported'>('idle');

  function ask() {
    if (!window.isSecureContext || !navigator.geolocation) return setState('unsupported');
    setState('asking');
    navigator.geolocation.getCurrentPosition(
      () => { rememberGps(); onDone(); },
      (err) => setState(err.code === err.PERMISSION_DENIED ? 'denied' : 'nosignal'),
      { enableHighAccuracy: true, timeout: 15_000, maximumAge: 0 },
    );
  }

  return (
    <div className="min-h-dvh bg-[#f7f5f2]">
      <header className="rounded-b-[28px] bg-[image:var(--grad-night)] px-4 pb-6 pt-8 text-white">
        <div className="mx-auto flex max-w-md items-center gap-3">
          <BrandMark className="h-12 w-12" />
          <div>
            <p className="text-xs font-medium text-orange-200/80">Restora360</p>
            <h1 className="text-2xl font-black tracking-tight">Motoboy</h1>
          </div>
        </div>
      </header>
      <main className="mx-auto max-w-md space-y-4 px-4 pt-5 pb-[max(2rem,env(safe-area-inset-bottom))]">
        {app && <OpenOutside app={app} platform={platform} />}
        <section className="space-y-3">
          <span className="flex h-14 w-14 items-center justify-center rounded-2xl bg-orange-100 text-orange-600"><Icon name="pin" className="h-8 w-8" /></span>
          <h2 className="text-xl font-black">Ative a localização</h2>
          <ul className="space-y-1.5 text-sm text-zinc-700">
            <li>📍 O cliente acompanha você no mapa até a porta dele.</li>
            <li>✅ A retirada só é confirmada com o GPS ligado.</li>
            <li>🔒 A posição só é enviada enquanto você está com uma entrega na rua.</li>
          </ul>
          <p className="text-sm text-zinc-600">Quando o celular perguntar, toque em <b>Permitir</b>. Nas próximas vezes o GPS liga sozinho.</p>
        </section>

        {state === 'denied' && (
          <section className="space-y-2 rounded-2xl bg-red-50 p-4 text-red-900 ring-1 ring-red-200">
            <p className="font-bold">A localização está bloqueada. Para liberar:</p>
            <Steps items={unblockLocationSteps(platform)} />
          </section>
        )}
        {state === 'nosignal' && <p className="rounded-2xl bg-amber-50 px-4 py-3 text-sm text-amber-900">Não achamos o sinal do GPS. Confira se a Localização do celular está ligada, vá para perto de uma janela e tente de novo.</p>}
        {state === 'unsupported' && <p className="rounded-2xl bg-red-50 px-4 py-3 text-sm text-red-800">Este navegador não libera a localização. Abra o link no {platform === 'ios' ? 'Safari' : 'Chrome'}.</p>}

        <button className="btn-primary w-full rounded-2xl py-4 text-lg" disabled={state === 'asking'} onClick={ask}>
          {state === 'asking' ? 'Aguardando o celular...' : state === 'idle' ? '📍 Ativar localização' : 'Tentar de novo'}
        </button>
        <button className="btn-ghost w-full py-3 text-zinc-600" onClick={onDone}>Agora não</button>
      </main>
    </div>
  );
}

/** Aviso no cartão de retirada quando o GPS não está ativo: o que fazer para liberar. */
export function GpsHelp({ state, onRetry }: { state: string; onRetry: () => void }) {
  const { app, platform } = useDevice();
  if (app) return <OpenOutside app={app} platform={platform} />;
  if (state === 'asking' || state === 'paused') {
    return <p className="rounded-xl bg-zinc-100 px-3 py-2 text-sm text-zinc-700">📍 Ligando o GPS... Se o celular perguntar, toque em <b>Permitir</b>.</p>;
  }
  return (
    <section className="space-y-2 rounded-xl bg-red-50 p-3 text-red-900 ring-1 ring-red-200">
      <p className="text-sm font-bold">
        {state === 'unsupported' ? `Este navegador não libera o GPS. Abra o link no ${platform === 'ios' ? 'Safari' : 'Chrome'}.` : 'GPS desligado ou bloqueado. Para confirmar a retirada, libere a localização:'}
      </p>
      {state !== 'unsupported' && <Steps items={unblockLocationSteps(platform)} />}
      <button type="button" className="btn-ghost w-full rounded-xl border border-red-200 bg-white py-3 font-bold" onClick={onRetry}>Tentar de novo</button>
    </section>
  );
}
