'use client';

import { Icon } from '@/components/icons';
import { useEffect, useState } from 'react';

type InstallPrompt = Event & { prompt: () => Promise<{ outcome: 'accepted' | 'dismissed' }> };

/**
 * "Instalar app" (Android/Chrome, quando o navegador oferece) ou a instrução "Adicionar à Tela de
 * Início" (iPhone/Safari, que não tem botão de instalar). Some quando já está aberto como app.
 */
export function InstallCourier({ sw = '/entregador/sw.js' }: { sw?: string } = {}) {
  const [prompt, setPrompt] = useState<InstallPrompt | null>(null);
  const [installed, setInstalled] = useState(false);
  const [help, setHelp] = useState(false);
  const [ios, setIos] = useState(false);

  useEffect(() => {
    const mode = window.matchMedia('(display-mode: standalone)');
    const standalone = () => setInstalled(mode.matches || !!(navigator as Navigator & { standalone?: boolean }).standalone);
    const offer = (event: Event) => {
      event.preventDefault();
      setPrompt(event as InstallPrompt);
    };
    const complete = () => { setPrompt(null); setInstalled(true); setHelp(false); };
    standalone();
    setIos(/iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1));
    mode.addEventListener('change', standalone);
    window.addEventListener('beforeinstallprompt', offer);
    window.addEventListener('appinstalled', complete);

    if ('serviceWorker' in navigator && window.isSecureContext) {
      void navigator.serviceWorker.register(sw).catch(() => undefined);
    }

    return () => {
      mode.removeEventListener('change', standalone);
      window.removeEventListener('beforeinstallprompt', offer);
      window.removeEventListener('appinstalled', complete);
    };
  }, [sw]);

  if (installed) return null;

  if (ios) {
    return (
      <section className="flex items-start gap-3 rounded-2xl border border-zinc-200 bg-white px-4 py-3 text-sm text-zinc-700">
        <Icon name="phone" />
        <p>
          <b>Instale no iPhone:</b> no Safari, toque em <b>Compartilhar</b> <span aria-hidden>(⬆︎)</span> e depois em <b>Adicionar à Tela de Início</b>.
        </p>
      </section>
    );
  }

  async function install() {
    if (!prompt) { setHelp((show) => !show); return; }
    try {
      const result = await prompt.prompt();
      if (result.outcome === 'accepted') setInstalled(true);
    } catch {
      setHelp(true);
    } finally {
      setPrompt(null);
    }
  }

  return (
    <section className="rounded-2xl border border-zinc-200 bg-white px-4 py-2.5">
      <button type="button" className="btn-ghost w-full py-3 text-base font-bold" onClick={install} aria-expanded={help}>
        <Icon name="phone" className="h-4 w-4" /> Instalar app
      </button>
      {help && (
        <p className="px-2 pb-2 text-xs leading-relaxed text-zinc-600">
          No menu do navegador (⋮), escolha <b>Instalar app</b> ou <b>Adicionar à tela inicial</b>.
        </p>
      )}
    </section>
  );
}
