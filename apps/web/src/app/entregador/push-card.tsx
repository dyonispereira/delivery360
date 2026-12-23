'use client';

import { useCallback, useEffect, useState } from 'react';
import { inAppBrowser, platformOf, type Platform } from '@delivery360/shared';
import type { ApiError } from '@/lib/api';
import { ErrorBox } from '@/components/ui';
import { Icon } from '@/components/icons';
import type { CourierClient } from './courier-screen';

/** O motoboy desligou os avisos neste celular: não liga de novo sozinho. */
const OFF_KEY = 'r360.motoboy.avisos';
const turnedOff = () => { try { return localStorage.getItem(OFF_KEY) === 'off'; } catch { return false; } };
const setTurnedOff = (off: boolean) => { try { if (off) localStorage.setItem(OFF_KEY, 'off'); else localStorage.removeItem(OFF_KEY); } catch { /* sem storage */ } };

function keyBytes(key: string) {
  const raw = atob(key.replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
}
const sameKey = (a: ArrayBuffer | null | undefined, b: Uint8Array) => !!a && a.byteLength === b.length && new Uint8Array(a).every((v, i) => v === b[i]);

async function currentSubscription() {
  const reg = await navigator.serviceWorker.getRegistration('/entregador/');
  return (await reg?.pushManager.getSubscription()) ?? null;
}

/** Liga (ou confere) os avisos neste celular e conta ao servidor. */
async function subscribe(client: CourierClient, key: string) {
  const reg = await navigator.serviceWorker.register('/entregador/sw.js');
  await navigator.serviceWorker.ready;
  const bytes = keyBytes(key);
  let sub = await reg.pushManager.getSubscription();
  // A chave do servidor mudou: a ligação antiga não funciona mais.
  if (sub && !sameKey(sub.options.applicationServerKey, bytes)) {
    await sub.unsubscribe();
    sub = null;
  }
  sub ??= await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: bytes });
  const { endpoint, keys } = sub.toJSON();
  await client.call('/celular', { method: 'POST', body: { endpoint, p256dh: keys?.p256dh, auth: keys?.auth } });
}

/** "Sair" do app: este celular para de receber avisos (o servidor também corta pela sessão encerrada). */
export async function forgetPush() {
  try {
    await (await currentSubscription())?.unsubscribe();
  } catch { /* sem avisos neste navegador */ }
}

/** Abriu o app: tira da tela do celular o aviso de corrida, que já está (ou não está mais) no app. */
async function clearCallNotifications() {
  try {
    const reg = await navigator.serviceWorker?.getRegistration('/entregador/');
    (await reg?.getNotifications({ tag: 'motoboy-CALL' }))?.forEach((n) => n.close());
  } catch { /* sem avisos neste navegador */ }
}

export type PushState = 'loading' | 'install' | 'unsupported' | 'off' | 'on' | 'denied';

/** Avisos com o app fechado: situação neste celular e as ações de ligar, desligar e testar. */
export function usePush(client: CourierClient, key: string | undefined) {
  const [state, setState] = useState<PushState>('loading');
  const [platform, setPlatform] = useState<Platform>('other');

  useEffect(() => {
    if (!key) return;
    let alive = true;
    const set = (s: PushState) => { if (alive) setState(s); };
    const p = platformOf(navigator.userAgent, navigator.maxTouchPoints);
    setPlatform(p);
    if (!window.isSecureContext || !('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) {
      // No iPhone os avisos só existem com o app instalado na Tela de Início.
      set(p === 'ios' && !inAppBrowser(navigator.userAgent) ? 'install' : 'unsupported');
      return;
    }
    if (Notification.permission === 'denied') set('denied');
    else if (Notification.permission === 'granted' && !turnedOff()) subscribe(client, key).then(() => set('on'), () => set('off'));
    else set('off');
    void clearCallNotifications();
    const back = () => { if (!document.hidden) void clearCallNotifications(); };
    document.addEventListener('visibilitychange', back);
    return () => { alive = false; document.removeEventListener('visibilitychange', back); };
  }, [client, key]);

  const enable = useCallback(async () => {
    if (!key) return;
    const permission = await Notification.requestPermission();
    if (permission !== 'granted') { setState(permission === 'denied' ? 'denied' : 'off'); return; }
    await subscribe(client, key);
    setTurnedOff(false);
    setState('on');
  }, [client, key]);

  const disable = useCallback(async () => {
    const sub = await currentSubscription();
    if (sub) {
      await client.call('/celular/desligar', { method: 'POST', body: { endpoint: sub.endpoint } });
      await sub.unsubscribe();
    }
    setTurnedOff(true);
    setState('off');
  }, [client]);

  const test = useCallback(async () => {
    const sub = await currentSubscription();
    if (!sub) { setState('off'); return; }
    await client.call('/celular/testar', { method: 'POST', body: { endpoint: sub.endpoint } });
  }, [client]);

  return { state, platform, enable, disable, test };
}

/** Cartão "Avisos com o app fechado". Some quando o navegador não tem avisos. */
export function PushCard({ push }: { push: ReturnType<typeof usePush> }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [tested, setTested] = useState(false);
  const { state, platform } = push;
  if (state === 'loading' || state === 'unsupported') return null;

  async function run(action: () => Promise<void>, after?: () => void) {
    setBusy(true);
    setError(null);
    setTested(false);
    try {
      await action();
      after?.();
    } catch (e) {
      setError((e as ApiError).status ? (e as Error).message : 'Não deu para ligar os avisos agora. Confira a internet e tente de novo.');
    } finally {
      setBusy(false);
    }
  }

  if (state === 'on') {
    return (
      <div className="rounded-2xl bg-white px-4 py-2 ring-1 ring-zinc-200">
        <div className="flex items-center justify-between gap-2">
          <p className="flex items-center gap-2 text-sm font-semibold"><Icon name="bell" className="h-4 w-4 shrink-0" /> Avisos ligados neste celular</p>
          <div className="flex shrink-0">
            <button type="button" className="min-h-11 px-2 text-sm font-bold text-orange-700" disabled={busy} onClick={() => run(push.test, () => setTested(true))}>Testar</button>
            <button type="button" className="min-h-11 px-2 text-sm font-semibold text-zinc-600" disabled={busy} onClick={() => run(push.disable)}>Desligar</button>
          </div>
        </div>
        {tested && <p role="status" className="pb-1 text-xs text-zinc-600">Aviso enviado. Não apareceu? Confira se as notificações deste app estão liberadas nos ajustes do celular.</p>}
        <ErrorBox message={error} />
      </div>
    );
  }

  return (
    <section className="space-y-3 rounded-2xl bg-white p-4 ring-1 ring-zinc-200">
      <div>
        <h2 className="flex items-center gap-2 text-base font-bold"><Icon name="bell" className="h-5 w-5 shrink-0" /> Receba corridas com o app fechado</h2>
        <p className="mt-1 text-sm text-zinc-600">
          {state === 'install' && 'No iPhone, primeiro instale o app: no Safari, toque em Compartilhar e em Adicionar à Tela de Início. Depois abra pelo ícone e ligue os avisos.'}
          {state === 'off' && 'O celular avisa quando chegar uma corrida, um pedido ou um aviso da loja.'}
          {state === 'denied' && (platform === 'ios'
            ? 'Os avisos estão bloqueados. No iPhone, abra Ajustes, Notificações, Restora360 Motoboy e ligue Permitir Notificações.'
            : 'Os avisos estão bloqueados. No Chrome, toque no ícone ao lado do endereço, em Permissões, e libere as Notificações. Com o app instalado, segure o ícone do app, toque em Informações do app e libere as Notificações.')}
        </p>
      </div>
      {state === 'off' && (
        <button type="button" className="btn-primary w-full rounded-2xl py-3.5 text-base" disabled={busy} onClick={() => run(push.enable)}>
          {busy ? 'Ligando...' : 'Ligar avisos'}
        </button>
      )}
      <ErrorBox message={error} />
    </section>
  );
}
