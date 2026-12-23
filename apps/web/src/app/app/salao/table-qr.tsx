'use client';

import { Icon } from '@/components/icons';
import { useCallback, useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { ErrorBox, Spinner } from '@/components/ui';
import { api } from '@/lib/api';

type QrInfo = { enabled: boolean; prepaid?: boolean; storeName: string; tables: { id: string; name: string; token: string }[] };

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

/**
 * Pedido pelo QR Code da mesa: o cliente lê o código, vê o cardápio, manda o pedido para a cozinha
 * e pode chamar o garçom ou pedir a conta. Aqui o dono liga, imprime e troca os códigos.
 */
export function TableQrSettings({ refreshKey }: { refreshKey: number }) {
  const [info, setInfo] = useState<QrInfo | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setInfo(await api<QrInfo>('/cardapio/salao/qr', { tenant: true }));
    } catch (e) {
      setError((e as Error).message);
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load, refreshKey]);

  const linkOf = (token: string) => `${window.location.origin}/mesa/${token}`;

  async function call(fn: () => Promise<QrInfo>, ok: string) {
    setSaving(true);
    setError(null);
    setMsg(null);
    try {
      setInfo(await fn());
      setMsg(ok);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSaving(false);
    }
  }

  /** Abre uma folha com um QR por mesa, pronta para imprimir e recortar. */
  async function printAll() {
    if (!info) return;
    const win = window.open('', '_blank');
    if (!win) return setError('O navegador bloqueou a janela de impressão. Libere pop-ups para este site.');
    const cards = await Promise.all(
      info.tables.map(async (t) => {
        const img = await QRCode.toDataURL(linkOf(t.token), { margin: 1, width: 360, errorCorrectionLevel: 'M' });
        return `<div class="c"><p class="s">${esc(info.storeName)}</p><img src="${img}" alt=""/><p class="m">${esc(t.name)}</p><p class="h">Aponte a câmera do celular para ver o cardápio, pedir e chamar o garçom</p></div>`;
      }),
    );
    win.document.write(
      `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><title>QR Code das mesas</title><style>
      body{font-family:system-ui,sans-serif;margin:0;padding:12px}
      .g{display:grid;grid-template-columns:repeat(2,1fr);gap:12px}
      .c{border:1px dashed #999;border-radius:12px;padding:14px;text-align:center;break-inside:avoid}
      .c img{width:200px;height:200px}.s{margin:0;font-weight:600;color:#555}.m{margin:6px 0 2px;font-size:28px;font-weight:800}.h{margin:0;font-size:12px;color:#555}
      @media print{body{padding:0}}</style></head><body><div class="g">${cards.join('')}</div>
      <script>window.onload=function(){setTimeout(function(){window.print()},300)}</script></body></html>`,
    );
    win.document.close();
  }

  return (
    <section className="card mt-4 space-y-3">
      <div className="flex items-start gap-3">
        <div className="flex-1">
          <h2 className="font-semibold">Pedido pelo QR Code da mesa</h2>
          <p className="text-sm text-zinc-500">O cliente lê o código na mesa, pede direto para a cozinha e pode chamar o garçom ou pedir a conta. O pedido entra na conta da mesa.</p>
        </div>
        {info && (
          <button
            role="switch"
            aria-checked={info.enabled}
            aria-label="Ligar pedido pelo QR Code"
            disabled={saving}
            className={`relative h-7 w-12 shrink-0 rounded-full transition ${info.enabled ? 'bg-emerald-600' : 'bg-zinc-300'}`}
            onClick={() => void call(() => api<QrInfo>('/cardapio/salao/qr', { method: 'PUT', tenant: true, body: { enabled: !info.enabled } }), info.enabled ? 'Pedido pelo QR desligado. O QR mostra só o aviso para chamar o garçom.' : 'Pedido pelo QR ligado.')}
          >
            <span className={`absolute top-1 h-5 w-5 rounded-full bg-[#fff] shadow transition ${info.enabled ? 'left-6' : 'left-1'}`} />
          </button>
        )}
      </div>
      {info?.enabled && (
        <div className="flex items-start gap-3 border-t border-zinc-100 pt-3">
          <div className="flex-1">
            <h3 className="text-sm font-semibold">Mesa fechada: cliente paga com Pix antes</h3>
            <p className="text-sm text-zinc-500">
              Com a mesa aberta pelo garçom, o cliente pede e paga no fim. Com a mesa fechada, o pedido só vai para a cozinha depois que o Pix cai, e o
              valor já entra como pago na conta da mesa. Desligado, a mesa fechada não recebe pedido pelo QR.
            </p>
          </div>
          <button
            role="switch"
            aria-checked={!!info.prepaid}
            aria-label="Mesa fechada paga com Pix antes"
            disabled={saving}
            className={`relative h-7 w-12 shrink-0 rounded-full transition ${info.prepaid ? 'bg-emerald-600' : 'bg-zinc-300'}`}
            onClick={() =>
              void call(
                () => api<QrInfo>('/cardapio/salao/qr/pix', { method: 'PUT', tenant: true, body: { prepaid: !info.prepaid } }),
                info.prepaid ? 'Pix antes desligado. Mesa fechada: o cliente pede ao garçom para abrir.' : 'Pix antes ligado. Mesa fechada: o cliente paga com Pix e o pedido vai para a cozinha.',
              )
            }
          >
            <span className={`absolute top-1 h-5 w-5 rounded-full bg-white shadow transition ${info.prepaid ? 'left-6' : 'left-1'}`} />
          </button>
        </div>
      )}
      <ErrorBox message={error} />
      {msg && <p className="rounded-xl bg-emerald-50 px-3 py-2 text-sm text-emerald-800">{msg}</p>}
      {!info ? (
        <Spinner />
      ) : info.tables.length === 0 ? (
        <p className="text-sm text-zinc-500">Crie as mesas acima para gerar os códigos.</p>
      ) : (
        <>
          <button className="btn-primary w-full" disabled={saving} onClick={() => void printAll()}>
            <Icon name="printer" className="h-4 w-4" /> Imprimir QR Code das {info.tables.length} mesas
          </button>
          <details className="text-sm">
            <summary className="cursor-pointer text-zinc-600">Ver links e trocar código de uma mesa</summary>
            <p className="mt-2 text-xs text-zinc-500">Trocar o código faz o QR antigo daquela mesa parar de funcionar. Use se alguém copiou o adesivo.</p>
            <ul className="mt-2 divide-y divide-zinc-100">
              {info.tables.map((t) => (
                <li key={t.id} className="flex items-center gap-2 py-2">
                  <span className="w-24 shrink-0 font-medium">{t.name}</span>
                  <a className="min-w-0 flex-1 truncate text-xs text-zinc-500 underline" href={linkOf(t.token)} target="_blank" rel="noreferrer">
                    {linkOf(t.token)}
                  </a>
                  <button className="btn-ghost py-1 text-xs" disabled={saving} onClick={() => void call(() => api<QrInfo>(`/cardapio/salao/tables/${t.id}/qr/reset`, { method: 'POST', tenant: true }), `Código da ${t.name} trocado. Imprima de novo.`)}>
                    Trocar código
                  </button>
                </li>
              ))}
            </ul>
          </details>
        </>
      )}
    </section>
  );
}
