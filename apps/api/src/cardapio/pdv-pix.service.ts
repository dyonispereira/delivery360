import { BadRequestException, ConflictException, ForbiddenException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import type { PdvPixCharge, Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { AuditService } from '../core/audit.service';
import { AccountChangedError, PaymentAccountsService } from '../payments/payment-accounts.service';
import { GatewayError } from '../payments/gateway-error';
import { normalizeDocument } from './document';
import { SalesLockService } from './sales-lock.service';

export interface PdvPixView {
  id: string;
  amountCents: number;
  status: 'PENDING' | 'PAID' | 'EXPIRED';
  pixCopyPaste: string | null;
  /** PNG em base64 (o Asaas manda a imagem pronta). */
  pixQrImage: string | null;
  expiresAt: string | null;
  /** Pix de teste: o caixa pode simular o pagamento. */
  test: boolean;
}

/** Só consulta o Asaas de novo depois deste intervalo (o caixa fica perguntando a cada poucos segundos). */
const RECHECK_MS = 5_000;

/**
 * Pix no balcão: o caixa gera o QR Code na tela, o cliente paga no celular e a venda só fecha quando o Pix cai.
 * Cobrança na conta Asaas da própria loja, SEM split: a comissão dessa venda vai na fatura mensal (como as
 * outras vendas de balcão), para não cobrar em dobro.
 */
@Injectable()
export class PdvPixService {
  private readonly log = new Logger(PdvPixService.name);
  private readonly lastCheck = new Map<string, number>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly payments: PaymentAccountsService,
    private readonly audit: AuditService,
    private readonly salesLock: SalesLockService,
  ) {}

  /** A loja tem conta para gerar Pix no caixa? (sem conta, o Pix do balcão é só registrado, como antes) */
  async available(tenantId: string) {
    return !!(await this.payments.gatewayFor(tenantId));
  }

  async create(tenantId: string, userId: string, amountCents: number, rawDocument?: string, totemOrderId?: string) {
    await this.salesLock.assertCanCharge(tenantId, totemOrderId);
    const gateway = await this.payments.gatewayFor(tenantId);
    if (!gateway) throw new ConflictException('Conecte a conta de pagamento da loja (Pagamento online) para gerar o Pix no caixa.');
    const tenant = await this.prisma.tenant.findUnique({ where: { id: tenantId }, select: { name: true, cnpj: true, store: { select: { displayName: true } } } });
    const storeName = tenant?.store?.displayName ?? tenant?.name ?? 'Loja';
    let document: string | null = null;
    if (rawDocument?.replace(/\D/g, '')) {
      document = normalizeDocument(rawDocument);
      if (!document) throw new BadRequestException('CPF/CNPJ inválido. Confira os números.');
    }
    // O Asaas pede um CPF/CNPJ de pagador. Sem o do cliente, a cobrança sai em nome da própria loja (consumidor do balcão).
    document ??= normalizeDocument(tenant?.cnpj);
    if (gateway.requiresDocument && !document) throw new BadRequestException('Para gerar o Pix, informe o CPF/CNPJ do cliente ou cadastre o CNPJ da loja.');
    let charge;
    try {
      charge = await gateway.createCharge({
        amountCents,
        method: 'PIX',
        description: `Venda no balcão · ${storeName}`,
        customer: { name: document === normalizeDocument(tenant?.cnpj) ? `Consumidor balcão · ${storeName}` : 'Cliente balcão', phone: '', document },
      });
    } catch (e) {
      if (e instanceof GatewayError) {
        this.log.warn(`Gateway recusou o Pix do PDV (loja ${tenantId}): ${e.detail ?? e.message}`);
        throw new BadRequestException(`Não foi possível gerar o Pix: ${e.message}`);
      }
      throw e;
    }
    if (!charge.pixCopyPaste) throw new BadRequestException('O banco não devolveu o código Pix. Tente de novo.');
    let row;
    try {
      row = await this.prisma.$transaction(async (tx) => {
        await this.payments.assertSameAccount(tx, tenantId, gateway);
        return tx.pdvPixCharge.create({
          data: {
            tenantId,
            amountCents,
            provider: gateway.name,
            externalId: charge.externalId,
            pixCopyPaste: charge.pixCopyPaste,
            pixQrImage: charge.pixQrImage ?? null,
            expiresAt: charge.expiresAt ?? null,
            createdById: userId,
          },
        });
      });
    } catch (e) {
      // A cobrança nasceu na conta que acabou de sair: cancela para ninguém pagar.
      if (e instanceof AccountChangedError) {
        await gateway.cancelCharge(charge.externalId).catch((err) => this.log.warn(`Pix ${charge.externalId} não cancelado: ${(err as Error).message}`));
      }
      throw e;
    }
    await this.audit.log({ tenantId, userId, action: 'pdv.pix', entity: 'pdv_pix_charge', entityId: row.id, after: { amountCents } });
    return this.view(row);
  }

  /** Situação do Pix. Se o aviso do Asaas ainda não chegou, confere direto na conta (no máximo a cada 5 s). */
  async status(tenantId: string, id: string) {
    let row = await this.find(tenantId, id);
    if (row.status === 'PENDING' && row.provider !== 'fake' && Date.now() - (this.lastCheck.get(id) ?? 0) > RECHECK_MS) {
      this.lastCheck.set(id, Date.now());
      try {
        const gateway = await this.payments.gatewayFor(tenantId);
        const st = gateway && gateway.name === row.provider ? await gateway.chargeStatus(row.externalId) : null;
        if (st?.paid) {
          await this.markPaid(row.provider, row.externalId, st.feeCents ?? 0);
          row = await this.find(tenantId, id);
        }
      } catch (e) {
        this.log.warn(`Consulta do Pix ${row.externalId} no Asaas falhou: ${(e as Error).message}`);
      }
    }
    return this.view(row);
  }

  /** Desistiu (cliente vai pagar de outro jeito): apaga a cobrança no Asaas para ninguém pagar depois. */
  async cancel(tenantId: string, userId: string, id: string) {
    const row = await this.find(tenantId, id);
    if (row.status === 'PAID') throw new ConflictException('Este Pix já foi pago. Finalize a venda com ele.');
    const { count } = await this.prisma.pdvPixCharge.updateMany({ where: { id, status: 'PENDING' }, data: { status: 'EXPIRED' } });
    if (count) {
      const gateway = await this.payments.gatewayFor(tenantId);
      if (gateway && gateway.name === row.provider) await gateway.cancelCharge(row.externalId).catch((e) => this.log.warn(`Não apagou o Pix ${row.externalId}: ${(e as Error).message}`));
      await this.audit.log({ tenantId, userId, action: 'pdv.pix_cancel', entity: 'pdv_pix_charge', entityId: id });
    }
    return { ok: true };
  }

  async simulate(tenantId: string, id: string) {
    if (process.env.PAYMENTS_FAKE_ENABLED !== 'true') throw new ForbiddenException('Simulação de pagamento desligada.');
    const row = await this.find(tenantId, id);
    if (row.provider !== 'fake') throw new NotFoundException('Só o Pix de teste pode ser simulado.');
    await this.markPaid('fake', row.externalId);
    return this.view(await this.find(tenantId, id));
  }

  /** Aviso de pagamento (webhook ou consulta). Idempotente. Devolve false se não é um Pix do PDV. */
  async markPaid(provider: string, externalId: string, feeCents = 0) {
    const row = await this.prisma.pdvPixCharge.findUnique({ where: { provider_externalId: { provider, externalId } } });
    if (!row) return false;
    // Pago depois de cancelado/vencido também conta: o dinheiro caiu e o caixa precisa ver.
    await this.prisma.pdvPixCharge.updateMany({ where: { id: row.id, status: { not: 'PAID' } }, data: { status: 'PAID', paidAt: new Date(), feeCents } });
    if (row.status === 'EXPIRED') this.log.warn(`Pix do PDV ${externalId} pago depois de cancelado: conferir com o caixa.`);
    return true;
  }

  private async find(tenantId: string, id: string) {
    const row = await this.prisma.pdvPixCharge.findFirst({ where: { id, tenantId } });
    if (!row) throw new NotFoundException('Pix não encontrado.');
    return row;
  }

  private view(r: PdvPixCharge): PdvPixView {
    const expired = r.status === 'EXPIRED' || (r.status === 'PENDING' && !!r.expiresAt && r.expiresAt.getTime() < Date.now());
    return {
      id: r.id,
      amountCents: r.amountCents,
      status: r.status === 'PAID' ? 'PAID' : expired ? 'EXPIRED' : 'PENDING',
      pixCopyPaste: r.pixCopyPaste,
      pixQrImage: r.pixQrImage,
      expiresAt: r.expiresAt?.toISOString() ?? null,
      test: r.provider === 'fake',
    };
  }
}

/**
 * Prende os Pix pagos à venda (dentro da transação da venda). Cada Pix só serve para uma venda,
 * e a soma dos Pix tem que ser a parte em Pix registrada.
 */
export async function attachPdvPix(tx: Prisma.TransactionClient, tenantId: string, orderId: string, ids: string[], pixPaidCents: number) {
  const unique = [...new Set(ids)];
  if (!unique.length) return;
  const rows = await tx.pdvPixCharge.findMany({ where: { id: { in: unique }, tenantId } });
  if (rows.length !== unique.length) throw new NotFoundException('Pix não encontrado.');
  if (rows.some((r) => r.status !== 'PAID')) throw new ConflictException('O Pix ainda não caiu na conta. Espere a confirmação na tela.');
  const sum = rows.reduce((s, r) => s + r.amountCents, 0);
  if (sum > pixPaidCents) throw new BadRequestException('O valor do Pix gerado é maior que a parte em Pix da venda.');
  const { count } = await tx.pdvPixCharge.updateMany({ where: { id: { in: unique }, tenantId, orderId: null }, data: { orderId } });
  if (count !== unique.length) throw new ConflictException('Este Pix já foi usado em outra venda.');
}
