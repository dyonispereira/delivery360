'use client';

import { CHANNEL_LABELS, type SalesChannel } from '@delivery360/shared';

const TONES: Record<SalesChannel, string> = {
  LOJA: '',
  IFOOD: 'bg-[#d50b20] text-white',
  FOOD99: 'bg-[#ffd60a] text-zinc-950',
  KEETA: 'bg-[#5b4b00] text-white',
};

/** Etiqueta do app de onde veio o pedido (pedido da loja própria não tem etiqueta; o por telefone mostra "Telefone"). */
export function ChannelTag({ channel, code, phone, className = '' }: { channel?: SalesChannel; code?: string | null; phone?: boolean; className?: string }) {
  if (phone && (!channel || channel === 'LOJA')) {
    return <span className={`inline-block rounded bg-sky-700 px-1.5 py-0.5 text-xs font-bold text-white ${className}`}>Telefone</span>;
  }
  if (!channel || channel === 'LOJA') return null;
  return (
    <span className={`inline-block rounded-sm px-1.5 py-0.5 text-xs font-semibold leading-tight ${TONES[channel]} ${className}`}>
      {CHANNEL_LABELS[channel]}
      {code ? ` ${code}` : ''}
    </span>
  );
}
