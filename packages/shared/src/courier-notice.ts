/** Avisos da loja para os motoboys: aviso, orientação ou incentivo/bônus. */
export type CourierNoticeKind = 'AVISO' | 'ORIENTACAO' | 'INCENTIVO';
export const COURIER_NOTICE_KINDS: { kind: CourierNoticeKind; label: string; icon: string }[] = [
  { kind: 'AVISO', label: 'Aviso', icon: '📢' },
  { kind: 'ORIENTACAO', label: 'Orientação', icon: '📋' },
  { kind: 'INCENTIVO', label: 'Incentivo / bônus', icon: '🏆' },
];
export const COURIER_NOTICE_LABELS = Object.fromEntries(COURIER_NOTICE_KINDS.map((k) => [k.kind, k.label])) as Record<CourierNoticeKind, string>;
export const COURIER_NOTICE_ICONS = Object.fromEntries(COURIER_NOTICE_KINDS.map((k) => [k.kind, k.icon])) as Record<CourierNoticeKind, string>;

/** Aviso como o motoboy vê no app. */
export interface CourierNoticeView {
  id: string;
  kind: CourierNoticeKind;
  title: string;
  body: string;
  createdAt: string;
  expiresAt: string | null;
  read: boolean;
}

/** Aviso como a loja vê: para quem foi e quantos já leram. */
export interface CourierNoticeAdminView extends Omit<CourierNoticeView, 'read'> {
  active: boolean;
  courierId: string | null;
  courierName: string | null;
  userName: string | null;
  readCount: number;
  targetCount: number;
  readers: string[];
  whatsappSent: number | null;
}

/** Texto do aviso no WhatsApp do motoboy. */
export function courierNoticeMessage(n: { kind: CourierNoticeKind; title: string; body: string; storeName: string; courierName: string; url?: string | null }) {
  const first = n.courierName.trim().split(/\s+/)[0] || 'motoboy';
  return [
    `${COURIER_NOTICE_ICONS[n.kind]} *${COURIER_NOTICE_LABELS[n.kind]} da ${n.storeName}*`,
    '',
    `Olá, ${first}! *${n.title}*`,
    n.body,
    ...(n.url ? ['', `Veja no app: ${n.url}`] : []),
  ].join('\n');
}
