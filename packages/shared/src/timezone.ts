/**
 * Fuso horário da loja (regras puras). O Brasil não tem horário de verão desde 2019, então cada fuso
 * é um deslocamento fixo do UTC. O fuso sai da cidade da loja ("Cuiabá - MT" → Mato Grosso, UTC−4) e o
 * dono pode trocar à mão nas configurações (`Store.timezone`; vazio = automático pela cidade).
 */

export interface BrTimezone {
  /** Nome IANA (usado no navegador para mostrar as horas). */
  id: string;
  /** Minutos em relação ao UTC (Brasília = −180). */
  offsetMinutes: number;
  label: string;
}

export const DEFAULT_TIMEZONE = 'America/Sao_Paulo';

export const BR_TIMEZONES: BrTimezone[] = [
  { id: 'America/Noronha', offsetMinutes: -120, label: 'Fernando de Noronha (UTC−2)' },
  { id: 'America/Sao_Paulo', offsetMinutes: -180, label: 'Brasília (UTC−3): Sul, Sudeste, Nordeste, GO, DF, TO, PA e AP' },
  { id: 'America/Cuiaba', offsetMinutes: -240, label: 'Mato Grosso (UTC−4)' },
  { id: 'America/Campo_Grande', offsetMinutes: -240, label: 'Mato Grosso do Sul (UTC−4)' },
  { id: 'America/Porto_Velho', offsetMinutes: -240, label: 'Rondônia (UTC−4)' },
  { id: 'America/Boa_Vista', offsetMinutes: -240, label: 'Roraima (UTC−4)' },
  { id: 'America/Manaus', offsetMinutes: -240, label: 'Amazonas (UTC−4)' },
  { id: 'America/Rio_Branco', offsetMinutes: -300, label: 'Acre e oeste do Amazonas (UTC−5)' },
];

/** UF → fuso. Os estados que não aparecem aqui ficam no horário de Brasília. */
const UF_TIMEZONE: Record<string, string> = {
  MT: 'America/Cuiaba',
  MS: 'America/Campo_Grande',
  RO: 'America/Porto_Velho',
  RR: 'America/Boa_Vista',
  AM: 'America/Manaus',
  AC: 'America/Rio_Branco',
};

/** Cidades do Amazonas no fuso do Acre (UTC−5). */
const AM_UTC5 = ['eirunepe', 'envira', 'guajara', 'ipixuna', 'itamarati', 'boca do acre', 'pauini', 'atalaia do norte', 'benjamin constant', 'tabatinga', 'sao paulo de olivenca', 'amatura', 'santo antonio do ica'];

const plain = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();

/** UF no fim do texto da cidade ("Várzea Grande - MT", "Cuiabá/MT", "Cuiabá, MT"). */
export function ufOfCity(city: string | null | undefined): string | null {
  const m = (city ?? '').trim().match(/(?:^|[\s,/-])([A-Za-z]{2})\s*$/);
  return m ? m[1].toUpperCase() : null;
}

/** Fuso pela cidade da loja. Sem UF reconhecida, Brasília. */
export function timezoneForCity(city: string | null | undefined): string {
  const uf = ufOfCity(city);
  if (uf === 'AM' && AM_UTC5.some((c) => plain(city ?? '').startsWith(c))) return 'America/Rio_Branco';
  if (city && plain(city).startsWith('fernando de noronha')) return 'America/Noronha';
  return (uf && UF_TIMEZONE[uf]) || DEFAULT_TIMEZONE;
}

export const isBrTimezone = (id: unknown): id is string => typeof id === 'string' && BR_TIMEZONES.some((t) => t.id === id);

/** Fuso que vale para a loja: o escolhido à mão, senão o da cidade. */
export function storeTimezone(s: { timezone?: string | null; city?: string | null } | null | undefined): string {
  return isBrTimezone(s?.timezone) ? s!.timezone! : timezoneForCity(s?.city);
}

/** Deslocamento fixo do fuso em minutos (Brasília = −180). Fuso desconhecido = Brasília. */
export function tzOffsetMinutes(tz: string | null | undefined): number {
  return (BR_TIMEZONES.find((t) => t.id === tz) ?? BR_TIMEZONES[1]).offsetMinutes;
}

/** "-03:00", "-04:00"... para montar datas no fuso. */
export function tzOffsetIso(tz: string | null | undefined): string {
  const m = tzOffsetMinutes(tz);
  const a = Math.abs(m);
  return `${m < 0 ? '-' : '+'}${String(Math.floor(a / 60)).padStart(2, '0')}:${String(a % 60).padStart(2, '0')}`;
}

/** Dia local (AAAA-MM-DD) do instante no fuso. */
export function localDay(d: Date, tz: string | null | undefined): string {
  return new Date(d.getTime() + tzOffsetMinutes(tz) * 60_000).toISOString().slice(0, 10);
}

/** Instante de "dia + minutos desde a meia-noite local" no fuso (os minutos podem passar de 24h). */
export function localAt(day: string, minutes: number, tz: string | null | undefined): Date {
  return new Date(Date.parse(`${day}T00:00:00Z`) - tzOffsetMinutes(tz) * 60_000 + minutes * 60_000);
}
