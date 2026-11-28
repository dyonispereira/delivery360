'use client';

import { useEffect, useState } from 'react';

type InstallPrompt = Event & { prompt: () => Promise<{ outcome: 'accepted' | 'dismissed' }> };

export function InstallCourier() {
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
    setIos(/iPhone|iPad|iPod/.test(navigator.userAgent));
    mode.addEventListener('change', standalone);
    window.addEventListener('beforeinstallprompt', offer);
    window.addEventListener('appinstalled', complete);

    if ('serviceWorker' in navigator && window.isSecureContext) {
      void navigator.serviceWorker.register('/entregador/sw.js').catch(() => undefined);
    }

    return () => {
      mode.removeEventListener('change', standalone);
      window.removeEventListener('beforeinstallprompt', offer);
      window.removeEventListener('appinstalled', complete);
    };
  }, []);

  if (installed) return null;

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
      <button type="button" className="btn-ghost w-full text-sm" onClick={install} aria-expanded={help}>
        Instalar app de entregas
      </button>
      {help && (
        <p className="px-2 pb-2 text-xs leading-relaxed text-zinc-600">
          {ios ? 'No Safari, toque em Compartilhar e depois em Adicionar à Tela de Início.'
            : 'No menu do navegador, escolha Instalar aplicativo ou Adicionar à tela inicial.'}
        </p>
      )}
    </section>
  );
}
