import type { BillingMode, CommissionRate } from '@delivery360/shared';
import type { Pitch } from './argumento';

export type LeadStatus = 'NEW' | 'CONTACT' | 'PROPOSAL' | 'WON' | 'LOST';
export type ProposalStatus = 'DRAFT' | 'SENT' | 'SIGNING' | 'SIGNED' | 'PAID' | 'CANCELLED';
export type Origin = 'LEAD' | 'DIRECT' | 'VISIT';

export interface Lead {
  id: string;
  restaurantName: string;
  contactName: string;
  phone: string;
  email: string | null;
  segment: string | null;
  city: string | null;
  source: string | null;
  notes: string | null;
  status: LeadStatus;
  lostReason: string | null;
  updatedAt: string;
  /** Acompanhamento e prazo na carteira do vendedor (null = sem prazo). */
  contactSince: string | null;
  contactSituation: string | null;
  contactUntil: string | null;
  lastFollowUpAt: string | null;
  transferredAt: string | null;
  deadline: string | null;
  seller: { id: string; name: string };
  lastProposal?: { status: ProposalStatus; monthlyCents: number; discountMonthlyCents: number } | null;
}

export interface Charge {
  id?: string;
  status: string;
  valueCents: number;
  paidAt: string | null;
  invoiceUrl?: string | null;
  simulated?: boolean;
}

export interface Proposal {
  id: string;
  leadId: string;
  status: ProposalStatus;
  origin?: Origin;
  visitId?: string | null;
  planId: string | null;
  planName: string | null;
  paymentProvider?: string | null;
  moduleCodes: string[];
  items: { kind: 'plan' | 'module'; name: string; monthlyCents: number; setupCents: number; free?: { orders: number; monthCents: number; annualBps: number } }[];
  monthlyCents: number;
  setupCents: number;
  discountMonthlyCents: number;
  discountSetupCents: number;
  closingCents: number;
  monthlyNetCents: number;
  billingMode?: BillingMode;
  annual?: { discountBps: number; listCents: number; totalCents: number; savingsCents: number; perMonthCents: number; months: number } | null;
  validUntil: string | null;
  link: string;
  createdAt: string;
  contract: { status: string; signedAt: string | null; provider: string; emailSentAt: string | null } | null;
  charges: Charge[];
}

export interface ProposalDetail extends Proposal {
  lead: { id: string; restaurantName: string; contactName: string; phone: string; email: string | null; segment: string | null; city: string | null; status: LeadStatus };
}

export interface LeadDetail extends Lead {
  tenant: { id: string; name: string; status: string } | null;
  history: { id: string; kind: 'FOLLOW_UP' | 'TRANSFER' | 'AUTO_TRANSFER'; at: string; situation: string | null; until: string | null; note: string | null; by: string | null; from: string | null; to: string | null }[];
  proposals: Proposal[];
}

export interface Catalog {
  /** Comissão padrão da rede (só nas vendas pagas online). */
  defaultCommission: CommissionRate;
  plans: { commission: CommissionRate; id: string; name: string; description: string | null; monthlyCents: number; setupCents: number; freeOrdersPerMonth: number | null; overLimitCents: number; modules: string[]; active: boolean; highlight: boolean; pitch?: Pitch }[];
  modules: { code: string; name: string; monthlyCents: number; setupCents: number; active: boolean; service: boolean; pitch?: Pitch }[];
}

export interface SalesRules {
  maxDiscountBps: number;
  proposalValidDays: number;
  annualDefaultBps: number;
  annualMaxBps: number;
}

export const STATUS: Record<LeadStatus, { label: string; tone: 'zinc' | 'green' | 'amber' | 'red' }> = {
  NEW: { label: 'Novo', tone: 'zinc' },
  CONTACT: { label: 'Em contato', tone: 'amber' },
  PROPOSAL: { label: 'Proposta enviada', tone: 'amber' },
  WON: { label: 'Ganho', tone: 'green' },
  LOST: { label: 'Perdido', tone: 'red' },
};

export const PROPOSAL_STATUS: Record<ProposalStatus, string> = {
  DRAFT: 'Rascunho',
  SENT: 'Enviada ao cliente',
  SIGNING: 'Aguardando assinatura',
  SIGNED: 'Assinada, aguardando pagamento',
  PAID: 'Paga',
  CANCELLED: 'Cancelada',
};

export const ORIGIN_LABEL: Record<Origin, string> = { LEAD: 'Lead', DIRECT: 'Direta', VISIT: 'Visita' };

export const CHARGE_STATUS: Record<string, string> = {
  PENDING: 'Aguardando pagamento',
  OVERDUE: 'Vencida',
  PAID: 'Pago',
  CANCELLED: 'Cancelada',
};

/** Data e hora de Brasília (UTC−3 fixo) para mostrar. */
export const brDateTime = (iso: string | null | undefined) =>
  iso ? new Date(iso).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '';

/** Valor do campo datetime-local (horário de Brasília) a partir de um ISO, e o contrário. */
export const toLocalInput = (iso: string | Date | null | undefined) =>
  iso ? new Date(new Date(iso).getTime() - 3 * 3_600_000).toISOString().slice(0, 16) : '';
export const fromLocalInput = (v: string) => (v ? `${v}:00-03:00` : null);

/** Endereço da tela do vendedor: aba e registro abertos ficam na URL (links diretos continuam valendo). */
export type Tab = 'proposta' | 'leads' | 'visitas' | 'diagnostico' | 'desempenho';
export interface Route {
  aba: Tab;
  lead?: string;
  visita?: string;
  proposta?: string;
  /** Competência aberta em Meu desempenho (AAAA-MM). */
  mes?: string;
}

export function readRoute(): Route {
  if (typeof window === 'undefined') return { aba: 'proposta' };
  const q = new URLSearchParams(window.location.search);
  const aba = q.get('aba');
  const lead = q.get('lead') ?? undefined;
  const visita = q.get('visita') ?? undefined;
  const proposta = q.get('proposta') ?? undefined;
  // Link antigo /vendas?lead=... abre o lead na aba Leads.
  const mes = q.get('mes') ?? undefined;
  const tab: Tab = aba === 'leads' || aba === 'visitas' || aba === 'proposta' || aba === 'desempenho' || aba === 'diagnostico' ? aba : lead && !proposta ? 'leads' : 'proposta';
  return { aba: tab, lead, visita, proposta, mes };
}

export function routeUrl(r: Route) {
  const q = new URLSearchParams();
  if (r.aba !== 'proposta') q.set('aba', r.aba);
  if (r.lead) q.set('lead', r.lead);
  if (r.visita) q.set('visita', r.visita);
  if (r.proposta) q.set('proposta', r.proposta);
  if (r.mes) q.set('mes', r.mes);
  const s = q.toString();
  return `/vendas${s ? `?${s}` : ''}`;
}

/** Chave anti-duplicidade de cada confirmação. */
export const newKey = () =>
  typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 12)}`;
