'use client';

import { Icon } from '@/components/icons';
import { useEffect, useRef, useState } from 'react';
import { ALERT_SOUNDS, DEFAULT_SOUND_PREFS, readSoundPrefs, writeSoundPrefs, type AlertSoundPrefs } from './alert-sounds';
import { playAlert, unlockSound } from './board';

/**
 * Botão "Som" com a escolha do aviso de pedido novo: som, volume, quantas vezes toca e "Testar".
 * Salvo neste aparelho (cada tela escolhe o seu).
 */
export function SoundSettings({ dark = false, onUnlocked }: { dark?: boolean; onUnlocked?: () => void }) {
  const [open, setOpen] = useState(false);
  const [prefs, setPrefs] = useState<AlertSoundPrefs>(DEFAULT_SOUND_PREFS);
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => setPrefs(readSoundPrefs()), []);
  // Fecha ao clicar fora.
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => {
      if (box.current && !box.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [open]);

  const save = (next: AlertSoundPrefs, test = false) => {
    setPrefs(next);
    writeSoundPrefs(next);
    if (test) void testSound(next);
  };
  const testSound = async (p: AlertSoundPrefs) => {
    await unlockSound();
    playAlert(p);
    onUnlocked?.();
  };

  const btn = dark ? 'btn bg-white/10 text-white hover:bg-white/20' : 'btn-ghost';
  const current = ALERT_SOUNDS.find((s) => s.id === prefs.sound);

  return (
    <div className="relative" ref={box}>
      <button type="button" className={btn} onClick={() => setOpen((v) => !v)} aria-expanded={open}>
        <Icon name="bell" className="h-4 w-4" /> Som: {current?.label}
      </button>
      {open && (
        <div className="z-40 mt-2 space-y-3 max-md:fixed max-md:inset-x-2.5 max-md:bottom-[calc(5.5rem+env(safe-area-inset-bottom))] max-md:max-h-[70dvh] max-md:overflow-y-auto md:absolute md:right-0 md:w-72 rounded-xl border border-zinc-200 bg-white p-4 text-left text-sm text-zinc-900 shadow-lg">
          <div>
            <p className="font-semibold">Som do pedido novo</p>
            <p className="text-xs text-zinc-500">Vale só para este aparelho. Cada tela pode ter o seu.</p>
          </div>
          <div className="space-y-1" role="radiogroup" aria-label="Som">
            {ALERT_SOUNDS.map((s) => (
              <label key={s.id} className={`flex cursor-pointer items-start gap-2 rounded-lg px-2 py-1.5 ${prefs.sound === s.id ? 'bg-amber-50 ring-1 ring-amber-300' : 'hover:bg-zinc-50'}`}>
                <input type="radio" name="alert-sound" className="mt-1" checked={prefs.sound === s.id} onChange={() => save({ ...prefs, sound: s.id }, true)} />
                <span>
                  <span className="font-medium">{s.label}</span>
                  <span className="block text-xs text-zinc-500">{s.hint}</span>
                </span>
              </label>
            ))}
          </div>
          <label className="block">
            <span className="flex justify-between text-xs font-medium text-zinc-600">
              Volume <span>{prefs.volume}%</span>
            </span>
            <input
              type="range"
              min={5}
              max={100}
              step={5}
              className="w-full accent-amber-500"
              value={prefs.volume}
              onChange={(e) => save({ ...prefs, volume: Number(e.target.value) })}
              onPointerUp={() => void testSound(readSoundPrefs())}
              onKeyUp={() => void testSound(readSoundPrefs())}
            />
          </label>
          <label className="block">
            <span className="text-xs font-medium text-zinc-600">Tocar</span>
            <select className="input mt-1" value={prefs.repeat} onChange={(e) => save({ ...prefs, repeat: Number(e.target.value) }, true)}>
              <option value={1}>1 vez</option>
              <option value={2}>2 vezes</option>
              <option value={3}>3 vezes</option>
            </select>
          </label>
          <p className="text-xs text-zinc-500">O volume final também depende do volume do aparelho.</p>
          <button type="button" className="btn-dark w-full" onClick={() => void testSound(prefs)}>
            Testar o som
          </button>
        </div>
      )}
    </div>
  );
}
