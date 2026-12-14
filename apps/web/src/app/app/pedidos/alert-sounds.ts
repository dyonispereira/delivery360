/**
 * Sons do aviso de pedido novo. Gerados pelo próprio navegador (sem arquivo de áudio).
 * A escolha fica NO APARELHO (cada tela de balcão/cozinha/garçom tem a sua).
 */

type Note = { at: number; freq: number; dur: number; wave: OscillatorType; to?: number };

export type AlertSoundId = 'bipe' | 'campainha' | 'sino' | 'suave' | 'alarme';

export const ALERT_SOUNDS: { id: AlertSoundId; label: string; hint: string; notes: Note[] }[] = [
  {
    id: 'bipe',
    label: 'Bipe',
    hint: 'O som de sempre: três bipes curtos.',
    notes: [
      { at: 0, freq: 880, dur: 0.2, wave: 'square' },
      { at: 0.25, freq: 880, dur: 0.2, wave: 'square' },
      { at: 0.5, freq: 1320, dur: 0.2, wave: 'square' },
    ],
  },
  {
    id: 'campainha',
    label: 'Campainha',
    hint: 'Dim-dom de porta.',
    notes: [
      { at: 0, freq: 659, dur: 0.6, wave: 'sine' },
      { at: 0.45, freq: 523, dur: 0.9, wave: 'sine' },
    ],
  },
  {
    id: 'sino',
    label: 'Sino de balcão',
    hint: 'Toque agudo e longo.',
    notes: [
      { at: 0, freq: 1568, dur: 1.2, wave: 'triangle' },
      { at: 0, freq: 2093, dur: 0.8, wave: 'sine' },
    ],
  },
  {
    id: 'suave',
    label: 'Suave',
    hint: 'Três notas subindo, para ambiente calmo.',
    notes: [
      { at: 0, freq: 523, dur: 0.35, wave: 'sine' },
      { at: 0.18, freq: 659, dur: 0.35, wave: 'sine' },
      { at: 0.36, freq: 784, dur: 0.6, wave: 'sine' },
    ],
  },
  {
    id: 'alarme',
    label: 'Alarme forte',
    hint: 'Para cozinha barulhenta.',
    notes: [0, 0.18, 0.36, 0.54, 0.72, 0.9].map((at, i) => ({ at, freq: i % 2 ? 740 : 988, dur: 0.16, wave: 'sawtooth' as const })),
  },
];

export type AlertSoundPrefs = { sound: AlertSoundId; volume: number; repeat: number };
export const DEFAULT_SOUND_PREFS: AlertSoundPrefs = { sound: 'bipe', volume: 70, repeat: 1 };
const KEY = 'd360.board.alertSound';

export function readSoundPrefs(): AlertSoundPrefs {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Partial<AlertSoundPrefs> | null;
    if (!raw) return DEFAULT_SOUND_PREFS;
    return {
      sound: ALERT_SOUNDS.some((s) => s.id === raw.sound) ? (raw.sound as AlertSoundId) : DEFAULT_SOUND_PREFS.sound,
      volume: clamp(Number(raw.volume), 5, 100, DEFAULT_SOUND_PREFS.volume),
      repeat: clamp(Number(raw.repeat), 1, 3, DEFAULT_SOUND_PREFS.repeat),
    };
  } catch {
    return DEFAULT_SOUND_PREFS;
  }
}

export function writeSoundPrefs(p: AlertSoundPrefs) {
  try {
    localStorage.setItem(KEY, JSON.stringify(p));
  } catch {
    /* sem storage: vale só nesta aba */
  }
}

function clamp(n: number, min: number, max: number, fallback: number) {
  return Number.isFinite(n) ? Math.min(max, Math.max(min, Math.round(n))) : fallback;
}

/** Toca o som escolhido no contexto de áudio já liberado. */
export function playSound(ctx: AudioContext, prefs: AlertSoundPrefs) {
  const def = ALERT_SOUNDS.find((s) => s.id === prefs.sound) ?? ALERT_SOUNDS[0];
  const length = Math.max(...def.notes.map((n) => n.at + n.dur));
  // Volume da tela (5–100%) vira o pico do som; 70% ≈ o bipe antigo.
  const peak = 0.35 * (prefs.volume / 100);
  const t0 = ctx.currentTime + 0.02;
  for (let r = 0; r < prefs.repeat; r++) {
    const base = t0 + r * (length + 0.4);
    for (const n of def.notes) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = n.wave;
      osc.frequency.value = n.freq;
      const start = base + n.at;
      gain.gain.setValueAtTime(0.0001, start);
      gain.gain.exponentialRampToValueAtTime(Math.max(peak, 0.0002), start + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + n.dur);
      osc.connect(gain).connect(ctx.destination);
      osc.start(start);
      osc.stop(start + n.dur + 0.02);
    }
  }
}
