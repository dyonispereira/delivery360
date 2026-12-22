import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { Prisma, type FiscalSettings } from '@prisma/client';
import { orderOrigin, pdvPayLabel, totemTicketLine, type Receipt } from '@delivery360/shared';
import { PrismaService } from '../prisma/prisma.service';
import { AuditService } from '../core/audit.service';
import { normalizeDocument } from '../cardapio/document';
import { open, seal } from '../payments/secret-box';
import type { FiscalSettingsDto } from '../cardapio/cardapio.dto';
import { buildNfcePayload, FiscalError, TPAG, UF_CODES } from './nfce';
import type { EmitResult } from './nfce-provider';
import { focusEnvToken, providerFor, type NfceProvider } from './nfce-provider';

type Db = Prisma.TransactionClient | PrismaService;

/** A SEFAZ só aceita cancelar a NFC-e até 30 minutos depois da autorização (na maioria dos estados). */
export const CANCEL_WINDOW_MIN = 30;
const EMIT_IN_FLIGHT_MS = 60_000;

const ORDER_INCLUDE = {
  items: { include: { options: true } },
  counterPayments: { orderBy: { createdAt: 'asc' } },
  fiscalDocuments: { orderBy: { createdAt: 'desc' } },
} satisfies Prisma.OrderInclude;

type OrderBase = Prisma.OrderGetPayload<{ include: typeof ORDER_INCLUDE }>;
type ProductFiscal = { ncm: string | null; cfop: string | null; pdvCode: string | null } | null;
type OrderFull = Omit<OrderBase, 'items'> & { items: (OrderBase['items'][number] & { product: ProductFiscal })[] };

/**
 * NFC-e e cupom: dados fiscais da loja, emissão e cancelamento da nota, e o cupom (não fiscal ou NFC-e)
 * no formato que a impressora térmica e o PDF usam.
 */
@Injectable()
export class FiscalService {
  private readonly log = new Logger(FiscalService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  // ---------- Dados fiscais ----------

  async settings(tenantId: string) {
    const [s, tenant] = await Promise.all([
      this.prisma.fiscalSettings.findUnique({ where: { tenantId } }),
      this.prisma.tenant.findUnique({ where: { id: tenantId }, select: { cnpj: true, legalName: true, name: true } }),
    ]);
    const base = s ?? ({ ...defaults(), tenantId } as FiscalSettings);
    const { cscTokenEncrypted, focusTokenHomologEncrypted, focusTokenProdEncrypted, ...rest } = base;
    return {
      ...rest,
      cnpj: base.cnpj ?? tenant?.cnpj ?? null,
      legalName: base.legalName ?? tenant?.legalName ?? tenant?.name ?? null,
      hasCscToken: !!cscTokenEncrypted,
      focus: {
        hasHomologToken: !!focusTokenHomologEncrypted,
        hasProdToken: !!focusTokenProdEncrypted,
        // Token geral da conta (variável de ambiente): serve quando a loja não tem token próprio.
        sharedHomolog: !!focusEnvToken('HOMOLOGACAO', tenantId),
        // Produção com o token geral só para as lojas liberadas (FOCUS_NFE_SHARED_TENANTS).
        sharedProd: !!focusEnvToken('PRODUCAO', tenantId),
      },
      missing: missingFields({ ...base, cnpj: base.cnpj ?? tenant?.cnpj ?? null }),
      providerLabel: base.provider === 'focus' ? 'Focus NFe' : 'Simulado (sem envio à SEFAZ)',
    };
  }

  async updateSettings(tenantId: string, userId: string, dto: FiscalSettingsDto) {
    const current = await this.prisma.fiscalSettings.findUnique({ where: { tenantId } });
    const provider = dto.provider ?? current?.provider ?? 'simulado';
    const environment = dto.environment ?? current?.environment ?? 'HOMOLOGACAO';
    if (environment === 'PRODUCAO' && provider === 'simulado') {
      throw new BadRequestException('Para emitir em produção (nota com valor fiscal), escolha o emissor Focus NFe. O simulado só serve para teste.');
    }
    const { cscToken, focusTokenHomolog, focusTokenProd, ...data } = dto;
    const secrets = {
      ...(cscToken ? { cscTokenEncrypted: seal(cscToken) } : {}),
      ...(focusTokenHomolog ? { focusTokenHomologEncrypted: seal(focusTokenHomolog.trim()) } : {}),
      ...(focusTokenProd ? { focusTokenProdEncrypted: seal(focusTokenProd.trim()) } : {}),
    };
    const saved = await this.prisma.fiscalSettings.upsert({
      where: { tenantId },
      update: { ...data, ...secrets },
      create: { tenantId, ...data, ...secrets },
    });
    const { cscTokenEncrypted: _hidden, focusTokenHomologEncrypted: _h, focusTokenProdEncrypted: _p, ...after } = saved;
    await this.audit.log({ tenantId, userId, action: 'fiscal.settings', entity: 'fiscal_settings', entityId: tenantId, after });
    return this.settings(tenantId);
  }

  /** A loja pode emitir NFC-e agora? (dados fiscais ligados e completos). */
  async canEmit(tenantId: string) {
    const s = await this.settings(tenantId);
    return s.enabled && s.missing.length === 0;
  }

  // ---------- Emissão ----------

  private async loadOrder(db: Db, tenantId: string, orderId: string): Promise<OrderFull> {
    const order = await db.order.findFirst({ where: { id: orderId, tenantId }, include: ORDER_INCLUDE });
    if (!order) throw new NotFoundException('Pedido não encontrado.');
    const ids = order.items.map((i) => i.productId).filter((x): x is string => !!x);
    const products = await db.product.findMany({ where: { id: { in: ids } }, select: { id: true, ncm: true, cfop: true, pdvCode: true } });
    const byId = new Map(products.map((p) => [p.id, p]));
    return { ...order, items: order.items.map((i) => ({ ...i, product: (i.productId && byId.get(i.productId)) || null })) };
  }

  /**
   * Emite a NFC-e do pedido. Idempotente: se já tem nota autorizada (ou em processamento), devolve a mesma.
   * Nota recusada pela SEFAZ: emite de novo com o mesmo número (depois de corrigir o NCM, por exemplo).
   */
  async emit(tenantId: string, userId: string | null, orderId: string, documentRaw?: string | null) {
    const settings = await this.prisma.fiscalSettings.findUnique({ where: { tenantId } });
    if (!settings?.enabled) throw new BadRequestException('Ligue a NFC-e em Dados fiscais antes de emitir.');
    const tenant = await this.prisma.tenant.findUnique({ where: { id: tenantId }, select: { cnpj: true } });
    const cnpj = settings.cnpj ?? tenant?.cnpj ?? null;
    const missing = missingFields({ ...settings, cnpj });
    if (missing.length) throw new BadRequestException(`Complete os dados fiscais: ${missing.join(', ')}.`);
    // Com o token geral em produção, a nota sai pela empresa cadastrada na conta GestorPec: o CNPJ tem de ser
    // o do cadastro da loja (que só a equipe altera), nunca um digitado nos dados fiscais.
    if (settings.environment === 'PRODUCAO' && !settings.focusTokenProdEncrypted && settings.provider === 'focus') {
      if (!tenant?.cnpj || cnpj!.replace(/\D/g, '') !== tenant.cnpj.replace(/\D/g, '')) {
        throw new BadRequestException('O CNPJ dos dados fiscais é diferente do CNPJ cadastrado da loja. Cole o token da Focus da sua empresa ou fale com o suporte.');
      }
    }

    const order = await this.loadOrder(this.prisma, tenantId, orderId);
    if (order.status === 'CANCELLED') throw new ConflictException('Pedido cancelado não tem nota.');
    if (order.status === 'AWAITING_PAYMENT') throw new ConflictException('O pedido ainda não foi pago.');
    if (order.type === 'DINE_IN') throw new ConflictException('A nota do salão sai pela conta da mesa (em breve).');
    if (order.channel !== 'LOJA') throw new ConflictException('Pedido de app: a nota é emitida pelo próprio app ou pelo restaurante no sistema do app.');
    const existing = order.fiscalDocuments.find((d) => d.status === 'AUTHORIZED' || d.status === 'PROCESSING');
    if (existing?.status === 'AUTHORIZED') return existing;
    if (existing) {
      // Ficou "processando" (o emissor não respondeu): pergunta ao emissor; se ele não conhece a nota, manda de novo.
      const refreshed = await this.refresh(tenantId, existing.id);
      if (refreshed) return refreshed;
    }

    let document: string | null = null;
    const rawDoc = documentRaw ?? order.customerDocument;
    if (rawDoc && rawDoc.replace(/\D/g, '')) {
      document = normalizeDocument(rawDoc);
      if (!document) throw new BadRequestException('CPF/CNPJ na nota inválido. Confira os números.');
    }

    const environment = settings.environment as 'HOMOLOGACAO' | 'PRODUCAO';
    const rejected = order.fiscalDocuments.find((d) => d.status === 'REJECTED' && d.environment === environment && d.series === settings.series);
    const issuedAt = new Date();
    let payload: ReturnType<typeof buildNfcePayload>;
    try {
      payload = buildNfcePayload({
        environment,
        cnpj: cnpj!,
        uf: settings.uf!,
        taxRegime: settings.taxRegime,
        csosn: settings.defaultCsosn,
        series: settings.series,
        number: rejected?.number ?? settings.nextNumber,
        issuedAt,
        presence: order.type === 'DELIVERY' ? 4 : 1,
        items: order.items.map((i) => ({
          code: i.product?.pdvCode || i.productId?.slice(0, 8) || 'ITEM',
          name: [i.name, ...i.options.map((o) => o.name)].join(' + '),
          ncm: i.product?.ncm || settings.defaultNcm,
          cfop: i.product?.cfop || settings.defaultCfop,
          quantity: i.quantity,
          totalCents: i.totalCents,
        })),
        discountCents: order.subtotalCents + order.deliveryFeeCents - order.totalCents,
        freightCents: order.deliveryFeeCents,
        payments: paymentsOf(order),
        changeCents: order.counterPayments.reduce((s, p) => s + p.changeCents, 0),
        document,
        customerName: order.customerName,
        origin: orderOrigin(order.type, order.channel, !!order.totemId, !!order.viaPhone),
      });
    } catch (e) {
      if (e instanceof FiscalError) throw new BadRequestException(e.message);
      throw e;
    }

    // Reserva o número (trava os dados fiscais: duas vendas ao mesmo tempo não pegam o mesmo número).
    const doc = await this.prisma.$transaction(async (tx) => {
      const [row] = await tx.$queryRaw<{ next_number: number }[]>`SELECT next_number FROM fiscal_settings WHERE tenant_id = ${tenantId}::uuid FOR UPDATE`;
      const again = await tx.fiscalDocument.findFirst({ where: { orderId, status: { in: ['AUTHORIZED', 'PROCESSING'] } } });
      if (again && again.id !== existing?.id) return again;
      if (again) return { ...again, resend: true as const };
      const data = {
        status: 'PROCESSING' as const,
        document,
        totalCents: payload.totalCents,
        payload: payload.body as unknown as Prisma.InputJsonValue,
        message: null,
      };
      if (rejected) return tx.fiscalDocument.update({ where: { id: rejected.id }, data });
      const number = row.next_number;
      (payload.body as { numero: number }).numero = number;
      await tx.fiscalSettings.update({ where: { tenantId }, data: { nextNumber: number + 1 } });
      return tx.fiscalDocument.create({
        data: {
          ...data,
          payload: payload.body as unknown as Prisma.InputJsonValue,
          tenantId,
          orderId,
          ref: `${tenantId.slice(0, 8)}-${environment[0]}${settings.series}-${number}`,
          provider: settings.provider,
          environment,
          series: settings.series,
          number,
        },
      });
    });
    if (doc.status !== 'PROCESSING') return doc;

    const provider = this.provider(tenantId, settings, environment);
    let result;
    try {
      result = await provider.emit({
        ref: doc.ref,
        environment,
        uf: settings.uf!,
        cnpj: cnpj!,
        series: doc.series,
        number: doc.number,
        issuedAt,
        cscId: settings.cscId ?? '1',
        csc: settings.cscTokenEncrypted ? open(settings.cscTokenEncrypted) : '',
        body: doc.payload as Record<string, unknown>,
      });
    } catch (e) {
      // Sem resposta do emissor: fica "processando" e o caixa pode consultar/emitir de novo depois.
      this.log.warn(`NFC-e ${doc.ref}: emissor não respondeu (${(e as Error).message})`);
      return this.prisma.fiscalDocument.update({ where: { id: doc.id }, data: { message: 'O emissor não respondeu. Tente de novo em instantes.' } });
    }
    const saved = await this.prisma.fiscalDocument.update({ where: { id: doc.id }, data: resultData(result) });
    await this.audit.log({ tenantId, userId, action: 'fiscal.nfce_emit', entity: 'order', entityId: orderId, after: { ref: saved.ref, number: saved.number, status: saved.status, accessKey: saved.accessKey } });
    return saved;
  }

  /** Emissor da loja no ambiente (com o token da loja ou o token geral). */
  private provider(
    tenantId: string,
    s: Pick<FiscalSettings, 'provider' | 'focusTokenHomologEncrypted' | 'focusTokenProdEncrypted'>,
    environment: 'HOMOLOGACAO' | 'PRODUCAO',
  ): NfceProvider {
    const sealed = environment === 'PRODUCAO' ? s.focusTokenProdEncrypted : s.focusTokenHomologEncrypted;
    try {
      return providerFor(s.provider, { environment, tenantId, token: sealed ? open(sealed) : null });
    } catch (e) {
      throw new BadRequestException((e as Error).message);
    }
  }

  /**
   * Nota "processando": pergunta ao emissor como ela está e grava. Devolve null quando o emissor não conhece
   * a nota (a chamada anterior nem chegou), e aí ela é mandada de novo com a mesma referência.
   */
  private async refresh(tenantId: string, docId: string) {
    const doc = await this.prisma.fiscalDocument.findUniqueOrThrow({ where: { id: docId } });
    const settings = await this.prisma.fiscalSettings.findUnique({ where: { tenantId } });
    if (!settings) return doc;
    let r;
    try {
      r = await this.provider(tenantId, { ...settings, provider: doc.provider }, doc.environment as 'HOMOLOGACAO' | 'PRODUCAO').consult(doc.ref);
    } catch (e) {
      this.log.warn(`NFC-e ${doc.ref}: consulta falhou (${(e as Error).message})`);
      return this.prisma.fiscalDocument.update({ where: { id: doc.id }, data: { message: 'O emissor não respondeu. Tente de novo em instantes.' } });
    }
    if (!r) return null;
    return this.prisma.fiscalDocument.update({ where: { id: doc.id }, data: resultData(r) });
  }

  /** Cancela a NFC-e autorizada (até 30 minutos depois, com justificativa de 15 a 255 letras). */
  /**
   * Cancelamento do pedido pelo quadro: cancela a NFC-e se ainda der tempo. Passado o prazo da SEFAZ,
   * não trava o pedido: devolve 'EXPIRED' (a nota continua valendo e a devolução é com o contador).
   */
  async cancelForOrder(tenantId: string, userId: string, orderId: string, reason: string): Promise<'NONE' | 'CANCELLED' | 'EXPIRED'> {
    await this.settleProcessing(tenantId, orderId);
    const doc = await this.prisma.fiscalDocument.findFirst({ where: { tenantId, orderId, status: 'AUTHORIZED' }, select: { authorizedAt: true, createdAt: true } });
    if (!doc) return 'NONE';
    if ((Date.now() - (doc.authorizedAt ?? doc.createdAt).getTime()) / 60_000 > CANCEL_WINDOW_MIN) return 'EXPIRED';
    await this.cancel(tenantId, userId, orderId, reason);
    return 'CANCELLED';
  }

  /**
   * Antes de cancelar um pedido com a nota "em processamento": a resposta da emissão pode ter se perdido com a nota
   * já autorizada. Pergunta ao emissor; sem resposta, não deixa cancelar enquanto ainda dá para cancelar a nota.
   */
  private async settleProcessing(tenantId: string, orderId: string) {
    const doc = await this.prisma.fiscalDocument.findFirst({ where: { tenantId, orderId, status: 'PROCESSING' } });
    if (!doc) return;
    const now = await this.refresh(tenantId, doc.id);
    // A emissão espera até 30 s pela resposta: nota recente que o emissor "não conhece" pode estar chegando lá agora.
    if (!now && Date.now() - doc.createdAt.getTime() > EMIT_IN_FLIGHT_MS) {
      // O emissor nunca recebeu a nota: não há o que cancelar lá.
      await this.prisma.fiscalDocument.updateMany({ where: { id: doc.id, status: 'PROCESSING' }, data: { status: 'REJECTED', message: 'A nota não chegou ao emissor e o pedido foi cancelado.' } });
      return;
    }
    const minutes = (Date.now() - doc.createdAt.getTime()) / 60_000;
    if ((!now || now.status === 'PROCESSING') && minutes <= CANCEL_WINDOW_MIN) {
      throw new ConflictException('A NFC-e deste pedido ainda está em processamento no emissor. Espere um pouco e cancele de novo, para a nota não ficar valendo.');
    }
  }

  async cancel(tenantId: string, userId: string, orderId: string, reason: string, db: Db = this.prisma) {
    await this.settleProcessing(tenantId, orderId);
    const doc = await db.fiscalDocument.findFirst({ where: { tenantId, orderId, status: 'AUTHORIZED' } });
    if (!doc) return null;
    const minutes = (Date.now() - (doc.authorizedAt ?? doc.createdAt).getTime()) / 60_000;
    if (minutes > CANCEL_WINDOW_MIN) {
      throw new ConflictException(`A NFC-e só pode ser cancelada até ${CANCEL_WINDOW_MIN} minutos depois de emitida. Fale com o contador para fazer a devolução.`);
    }
    if (reason.trim().length < 15) throw new BadRequestException('Explique o motivo do cancelamento com pelo menos 15 letras.');
    const settings = await db.fiscalSettings.findUnique({ where: { tenantId } });
    const r = await this.provider(tenantId, { provider: doc.provider, focusTokenHomologEncrypted: settings?.focusTokenHomologEncrypted ?? null, focusTokenProdEncrypted: settings?.focusTokenProdEncrypted ?? null }, doc.environment as 'HOMOLOGACAO' | 'PRODUCAO').cancel({ ref: doc.ref, accessKey: doc.accessKey ?? '', reason: reason.trim() });
    if (!r.ok) throw new ConflictException(r.message ?? 'A SEFAZ não aceitou o cancelamento.');
    const saved = await db.fiscalDocument.update({ where: { id: doc.id }, data: { status: 'CANCELLED', cancelledAt: new Date(), cancelReason: reason.trim(), message: r.message ?? null } });
    await this.audit.log({ tenantId, userId, action: 'fiscal.nfce_cancel', entity: 'order', entityId: orderId, after: { ref: doc.ref, reason } }, db);
    return saved;
  }

  /** Notas emitidas (mais novas primeiro). */
  async list(tenantId: string, limit = 100) {
    const docs = await this.prisma.fiscalDocument.findMany({
      where: { tenantId },
      orderBy: { createdAt: 'desc' },
      take: limit,
      include: { order: { select: { number: true, type: true, customerName: true } } },
    });
    return docs.map(({ payload: _p, ...d }) => d);
  }

  // ---------- Cupom ----------

  /** Cupom do pedido: NFC-e se tiver nota (autorizada ou cancelada), senão cupom não fiscal. */
  async receipt(tenantId: string, orderId: string, kind?: 'NAO_FISCAL' | 'NFCE'): Promise<Receipt> {
    const [order, store, settings, tenant] = await Promise.all([
      this.loadOrder(this.prisma, tenantId, orderId),
      this.prisma.store.findUnique({ where: { tenantId } }),
      this.prisma.fiscalSettings.findUnique({ where: { tenantId } }),
      this.prisma.tenant.findUnique({ where: { id: tenantId }, select: { name: true, legalName: true, cnpj: true, phone: true } }),
    ]);
    const doc = order.fiscalDocuments.find((d) => d.status !== 'REJECTED') ?? null;
    const useFiscal = kind ? kind === 'NFCE' && !!doc : !!doc;
    const payments = order.counterPayments.length
      ? order.counterPayments.map((p) => ({ label: `${pdvPayLabel(p.method, p.cardKind)}${p.label ? ` (${p.label})` : ''}`, amountCents: p.amountCents + p.changeCents }))
      : order.type === 'DINE_IN'
        ? []
        : [{ label: pdvPayLabel(order.paymentMethod), amountCents: order.totalCents }];
    return {
      kind: useFiscal ? 'NFCE' : 'NAO_FISCAL',
      orderId: order.id,
      origin: orderOrigin(order.type, order.channel, !!order.totemId, !!order.viaPhone),
      number: order.number,
      ticketLine: totemTicketLine(order),
      test: useFiscal ? doc!.environment !== 'PRODUCAO' : false,
      store: {
        name: store?.displayName ?? tenant?.name ?? '',
        legalName: settings?.legalName ?? tenant?.legalName ?? null,
        cnpj: settings?.cnpj ?? tenant?.cnpj ?? null,
        stateRegistration: settings?.stateRegistration ?? null,
        address: store?.city ?? null,
        phone: store?.whatsapp ?? tenant?.phone ?? null,
      },
      issuedAt: (useFiscal ? doc!.authorizedAt ?? doc!.createdAt : order.createdAt).toISOString(),
      customer: { name: order.type === 'COUNTER' && (order.customerName === 'Balcão' || order.customerName === 'Totem') ? null : order.customerName, document: (useFiscal ? doc!.document : null) ?? order.customerDocument },
      items: order.items.map((i) => ({
        code: i.product?.pdvCode || '',
        name: i.name,
        quantity: i.quantity,
        unitCents: Math.round(i.totalCents / i.quantity),
        totalCents: i.totalCents,
        options: i.options.map((o) => o.name),
      })),
      subtotalCents: order.subtotalCents,
      deliveryFeeCents: order.deliveryFeeCents,
      discountCents: order.subtotalCents + order.deliveryFeeCents - order.totalCents,
      totalCents: order.totalCents,
      payments,
      changeCents: order.counterPayments.reduce((s, p) => s + p.changeCents, 0),
      fiscal:
        useFiscal && doc
          ? {
              status: doc.status,
              series: doc.series,
              number: doc.number,
              accessKey: doc.accessKey,
              protocol: doc.protocol,
              authorizedAt: doc.authorizedAt?.toISOString() ?? null,
              qrCodeUrl: doc.qrCodeUrl,
              consultUrl: doc.consultUrl,
              message: doc.message,
            }
          : null,
      footer: store?.receiptFooter || null,
      widthMm: store?.receiptWidthMm ?? 80,
      copies: store?.receiptCopies ?? 1,
      printerModel: store?.receiptPrinterModel ?? null,
    };
  }
}

function resultData(r: EmitResult) {
  return {
    status: r.status,
    accessKey: r.accessKey ?? null,
    protocol: r.protocol ?? null,
    qrCodeUrl: r.qrCodeUrl ?? null,
    consultUrl: r.consultUrl ?? null,
    danfeUrl: r.danfeUrl ?? null,
    message: r.message ?? null,
    authorizedAt: r.authorizedAt ?? null,
  };
}

function defaults() {
  return {
    enabled: false,
    provider: 'simulado',
    environment: 'HOMOLOGACAO',
    cnpj: null,
    stateRegistration: null,
    legalName: null,
    uf: null,
    taxRegime: 1,
    cscId: null,
    cscTokenEncrypted: null,
    focusTokenHomologEncrypted: null,
    focusTokenProdEncrypted: null,
    series: 1,
    nextNumber: 1,
    defaultNcm: '21069090',
    defaultCfop: '5102',
    defaultCsosn: '102',
    pdvReceipt: 'NAO_FISCAL',
    updatedAt: new Date(0),
  };
}

/** O que falta preencher para emitir (nomes como aparecem na tela). */
export function missingFields(s: {
  tenantId: string;
  cnpj: string | null;
  uf: string | null;
  stateRegistration: string | null;
  cscId: string | null;
  cscTokenEncrypted: string | null;
  provider: string;
  environment: string;
  focusTokenHomologEncrypted?: string | null;
  focusTokenProdEncrypted?: string | null;
}) {
  const out: string[] = [];
  if (!s.cnpj || s.cnpj.replace(/\D/g, '').length !== 14) out.push('CNPJ');
  if (!s.stateRegistration) out.push('inscrição estadual');
  if (!s.uf || !UF_CODES[s.uf]) out.push('UF');
  if (s.provider === 'focus') {
    // Na Focus o CSC e o certificado ficam no cadastro da empresa lá; aqui só precisa do token do ambiente.
    const prod = s.environment === 'PRODUCAO';
    const own = prod ? s.focusTokenProdEncrypted : s.focusTokenHomologEncrypted;
    if (!own && !focusEnvToken(prod ? 'PRODUCAO' : 'HOMOLOGACAO', s.tenantId)) out.push(`token da Focus NFe (${prod ? 'produção' : 'homologação'})`);
  }
  return out;
}

function paymentsOf(order: OrderFull) {
  if (order.counterPayments.length) {
    return order.counterPayments.map((p) => ({
      tPag: p.method === 'CASH_ON_DELIVERY' ? TPAG.CASH : p.method === 'PIX' ? TPAG.PIX : p.method === 'FIADO' ? TPAG.STORE_CREDIT : p.cardKind === 'DEBIT' ? TPAG.DEBIT : TPAG.CREDIT,
      amountCents: p.amountCents,
    }));
  }
  const tPag = { PIX: TPAG.PIX, CREDIT_CARD: TPAG.CREDIT, CASH_ON_DELIVERY: TPAG.CASH, CARD_ON_DELIVERY: TPAG.CREDIT, APP_ONLINE: TPAG.OTHER, FIADO: TPAG.STORE_CREDIT }[order.paymentMethod];
  return [{ tPag, amountCents: order.totalCents }];
}
