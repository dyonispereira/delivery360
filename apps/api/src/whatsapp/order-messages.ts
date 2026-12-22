import type { OrderStatus, OrderType } from '@prisma/client';

export interface StatusMessageInput {
  status: OrderStatus;
  type: OrderType;
  number: number;
  storeName: string;
  customerName: string;
  /** Página de acompanhamento do pedido (também é onde o cliente avalia). */
  trackingUrl: string | null;
  courierName?: string | null;
  estimatedMinutes?: number | null;
  /** Pedido agendado: "sáb 29/11 às 20:00". */
  scheduledLabel?: string | null;
  /** Pedido por telefone: código de entrega sorteado. Vazio = os 4 últimos números do telefone. */
  deliveryCode?: string | null;
}

const firstName = (n: string) => n.trim().split(/\s+/)[0] || '';

/**
 * Texto do aviso de cada status para o WhatsApp do cliente. null = esse status não gera mensagem.
 * Fluxo: aprovado → em preparo → aguardando entregador (ou pronto para retirar) → saiu → entregue + avaliação.
 */
export function statusMessage(m: StatusMessageInput): string | null {
  const n = `#${m.number}`;
  const hi = firstName(m.customerName);
  // Todo aviso leva o link do próprio pedido: o rastreio é a fonte de verdade.
  const link = m.trackingUrl ? `\n\n📍 Acompanhar pedido: ${m.trackingUrl}` : '';
  const delivery = m.type === 'DELIVERY';
  switch (m.status) {
    case 'PAID':
      if (m.scheduledLabel) {
        return (
          `🗓️ *Pedido ${n} agendado!*\n\n${hi ? `Oi, ${hi}! ` : ''}A *${m.storeName}* recebeu seu pedido para *${m.scheduledLabel}*. ` +
          `Vamos começar a preparar perto do horário${delivery ? ' para chegar na hora certa' : ''}.` +
          link
        );
      }
      return (
        `✅ *Pedido ${n} aprovado!*\n\n${hi ? `Oi, ${hi}! ` : ''}A *${m.storeName}* recebeu seu pedido e já vai começar a preparar.` +
        (m.estimatedMinutes ? ` Tempo estimado: cerca de ${m.estimatedMinutes} minutos.` : '') +
        link
      );
    case 'IN_PREPARATION':
      return `👨‍🍳 *Pedido ${n} em preparo*\n\nSeu pedido está em preparo.${link}`;
    case 'READY':
      return delivery
        ? `📦 *Pedido ${n} pronto!*\n\nSeu pedido está pronto e aguarda o motoboy.${link}`
        : `🛍️ *Pedido ${n} pronto para retirada!*\n\nSeu pedido está pronto para retirar no balcão da *${m.storeName}*. Informe o número ${n}.${link}`;
    case 'OUT_FOR_DELIVERY':
      return (
        `🛵 *Pedido ${n} a caminho!*\n\nSeu pedido está a caminho${m.courierName ? ` com ${firstName(m.courierName)}` : ''}. Veja o motoboy no mapa pelo link.` +
        `\n\n🔑 Ao receber, informe ao motoboy o código de entrega: *${m.deliveryCode ?? 'os 4 últimos números do seu telefone'}*.${link}`
      );
    case 'COMPLETED':
      return (
        `🎉 *Pedido ${n} ${delivery ? 'entregue' : 'retirado'}!*\n\nSeu pedido foi ${delivery ? 'entregue' : 'retirado'}. Bom apetite! Obrigado por pedir na *${m.storeName}*.` +
        (m.trackingUrl ? `\n\n⭐ Conta pra gente como foi? Leva 10 segundos: ${m.trackingUrl}` : '')
      );
    case 'CANCELLED':
      return `❌ *Pedido ${n} cancelado*\n\nSe tiver alguma dúvida, é só responder esta mensagem.${link}`;
    default:
      return null;
  }
}

/** Número no formato do WhatsApp (55 + DDD + número), ou null se não parece um celular brasileiro. */
export function whatsappNumber(phone: string): string | null {
  const d = phone.replace(/\D/g, '');
  if (d.length === 10 || d.length === 11) return `55${d}`;
  if ((d.length === 12 || d.length === 13) && d.startsWith('55')) return d;
  return null;
}

/** Endereço do site (para o link do pedido): PUBLIC_WEB_URL, ou o PUBLIC_API_URL sem o /api. */
export function publicWebUrl(): string | null {
  const web = process.env.PUBLIC_WEB_URL || (process.env.PUBLIC_API_URL ?? '').replace(/\/api\/?$/, '');
  return web ? web.replace(/\/+$/, '') : null;
}

export interface CourierAssignedInput {
  courierName: string;
  storeName: string;
  /** Números dos pedidos atribuídos agora, na ordem da rota. */
  orderNumbers: number[];
  /** Link do app do motoboy (/entregador/<token>). */
  courierUrl: string;
}

/** Aviso para o motoboy quando a loja atribui pedidos a ele: leva o link do app de entregas. */
export function courierAssignedMessage(m: CourierAssignedInput): string {
  const hi = firstName(m.courierName);
  const list = m.orderNumbers.map((n) => `#${n}`).join(', ');
  const plural = m.orderNumbers.length > 1;
  return (
    `🛵 *Nova entrega na ${m.storeName}*\n\n${hi ? `Oi, ${hi}! ` : ''}` +
    `${plural ? `Os pedidos ${list} foram atribuídos` : `O pedido ${list} foi atribuído`} a você.\n\n` +
    `Abra seu app de entregas, confira e toque em *Confirmar retirada* quando pegar no balcão:\n${m.courierUrl}`
  );
}
