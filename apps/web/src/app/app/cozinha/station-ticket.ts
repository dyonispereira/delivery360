'use client';

import { BRAND_SIGNATURE, orderOrigin, printerProfile, splitByStation, STATION_LABELS, totemTicketLine, type ProductionStation } from '@delivery360/shared';
import { printHtml } from '@/components/receipt';
import type { BoardOrder } from '../pedidos/board';
import { storeTz } from '@/lib/timezone';

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

export interface StationPrinter {
  widthMm: number;
  model: string | null;
}

/** Itens da estação (o que ela prepara). Pedido antigo sem estação = tudo na cozinha. */
export function stationLines(o: BoardOrder, station: ProductionStation) {
  return splitByStation(o.items.map((i) => ({ id: i.id, name: i.name, quantity: i.quantity, notes: i.notes, station: i.station, options: i.options })))[station];
}

/** Quem é o pedido: mesa, senha do totem ou nome do cliente e o tipo. */
function whoHtml(o: BoardOrder) {
  if (o.type === 'DINE_IN') return `<h1>${esc(o.tableName ?? 'SALÃO')}</h1>${o.waiterName ? `<div class="c">Garçom: ${esc(o.waiterName)}</div>` : ''}`;
  const ticket = totemTicketLine(o);
  if (ticket) return `<h1>${esc(ticket)}</h1>`;
  const kind = o.type === 'DELIVERY' ? 'ENTREGA' : o.type === 'COUNTER' ? 'BALCÃO' : 'RETIRADA';
  return `<div class="c big">${esc(o.customerName.split(' ')[0] ?? '')} · ${kind}</div>`;
}

function page(p: StationPrinter, title: string, body: string) {
  const w = p.widthMm === 58 ? 58 : 80;
  const noCutter = printerProfile(p.model)?.cutter === 'NENHUMA';
  return `<!doctype html><html><head><meta charset="utf-8"><title>${esc(title)}</title><style>
    @page { size: ${w}mm auto; margin: 2mm; } * { box-sizing: border-box; }
    body { font-family: 'Courier New', monospace; font-size: ${w === 58 ? 13 : 15}px; max-width: ${w - 4}mm; margin: 0; color: #000; }
    h1 { font-size: 24px; text-align: center; margin: 4px 0; } .c { text-align: center; } .big { font-size: ${w === 58 ? 16 : 18}px; font-weight: bold; }
    .st { font-size: 20px; font-weight: 900; text-align: center; border: 2px solid #000; padding: 2px; margin: 2px 0; }
    .rp { text-align: center; font-weight: bold; background: #000; color: #fff; padding: 2px; }
    .it { font-size: ${w === 58 ? 15 : 18}px; font-weight: bold; margin-top: 4px; } .sub { padding-left: 12px; } .obs { font-weight: bold; }
    hr { border: 0; border-top: 1px dashed #000; margin: 6px 0; }
  </style></head><body>${body}<hr><div class="c">${BRAND_SIGNATURE}</div>${noCutter ? '<div class="c">- - - - destaque aqui - - - -</div>' : ''}</body></html>`;
}

/**
 * Comanda de produção de UMA estação: só os itens e observações dela, sem preços.
 * Sempre com o número, a origem e a mesa/senha/cliente. Reimpressão sai marcada.
 */
export function stationTicketHtml(o: BoardOrder, station: ProductionStation, storeName: string, p: StationPrinter, copy: number) {
  const lines = stationLines(o, station);
  const when = new Date(o.releaseAt ?? o.createdAt).toLocaleTimeString('pt-BR', { timeZone: storeTz(), hour: '2-digit', minute: '2-digit' });
  const items = lines
    .map(
      (l) => `<div class="it">${l.quantity}x ${esc(l.name)}</div>
      ${l.fromItem ? `<div class="sub">(do ${esc(l.fromItem)})</div>` : ''}
      ${l.options.map((x) => `<div class="sub">+ ${esc(x)}</div>`).join('')}
      ${l.notes ? `<div class="sub obs">OBS: ${esc(l.notes)}</div>` : ''}`,
    )
    .join('');
  return page(
    p,
    `${STATION_LABELS[station]} #${o.number}`,
    `<div class="c">${esc(storeName)}</div>
    <div class="st">${STATION_LABELS[station].toUpperCase()}</div>
    ${copy > 1 ? `<div class="rp">REIMPRESSÃO (${copy}ª via)</div>` : ''}
    <h1>PEDIDO #${o.number}</h1>
    <div class="c"><b>Origem: ${esc(orderOrigin(o.type, o.channel, !!o.totemId, !!o.viaPhone))}</b>${o.externalCode ? ` ${esc(o.externalCode)}` : ''}</div>
    <div class="c">${when}</div><hr>
    ${whoHtml(o)}<hr>
    ${items}
    ${o.notes ? `<hr><div class="obs">OBS DO PEDIDO: ${esc(o.notes)}</div>` : ''}`,
  );
}

/** Aviso de pedido cancelado para a estação que já tinha recebido a comanda. */
export function cancelNoticeHtml(o: BoardOrder, station: ProductionStation, storeName: string, p: StationPrinter) {
  const lines = stationLines(o, station);
  return page(
    p,
    `Cancelado #${o.number}`,
    `<div class="c">${esc(storeName)}</div>
    <div class="st">${STATION_LABELS[station].toUpperCase()}</div>
    <h1>*** CANCELADO ***</h1><h1>PEDIDO #${o.number}</h1>
    <div class="c"><b>Origem: ${esc(orderOrigin(o.type, o.channel, !!o.totemId, !!o.viaPhone))}</b></div><hr>
    ${whoHtml(o)}<hr>
    <div class="obs">NÃO PREPARAR:</div>
    ${lines.map((l) => `<div class="it">${l.quantity}x ${esc(l.name)}</div>`).join('')}`,
  );
}

export function printStationTicket(o: BoardOrder, station: ProductionStation, storeName: string, p: StationPrinter, copy: number) {
  return printHtml(stationTicketHtml(o, station, storeName, p, copy));
}

export function printCancelNotice(o: BoardOrder, station: ProductionStation, storeName: string, p: StationPrinter) {
  return printHtml(cancelNoticeHtml(o, station, storeName, p));
}
