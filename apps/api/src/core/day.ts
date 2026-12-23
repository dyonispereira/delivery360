import { BadRequestException } from '@nestjs/common';

/** Dia que existe no calendário, em AAAA-MM-DD ("2026-02-31" e "2026-99-99" não existem e derrubavam a consulta). */
export function isDay(v: unknown): v is string {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
}

export function assertDay(v: unknown, message = 'Informe uma data que exista, no formato AAAA-MM-DD.'): asserts v is string {
  if (!isDay(v)) throw new BadRequestException(message);
}
