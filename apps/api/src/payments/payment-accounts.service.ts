import { Prisma, type PaymentAccount } from '@prisma/client';
import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException, OnApplicationBootstrap } from '@nestjs/common';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { PrismaService } from '../prisma/prisma.service';
import { AuditService } from '../core/audit.service';
import { AsaasClient, AsaasError, type FetchLike } from './asaas.client';
import { AsaasGateway, FakePaymentGateway, type PaymentGateway } from './payment-gateway';
import { open, seal } from './secret-box';
import { CommissionService, platformWalletId } from './commission.service';
import { commissionLabel } from '@delivery360/shared';
import { backgroundJobsEnabled } from '../config/background-jobs';
import { isPixBlocked, MercadoPagoClient, MercadoPagoError, type MpPayment, type MpToken } from './mercadopago.client';
import { MercadoPagoGateway } from './mercadopago-gateway';
import { authorizeUrl, connectState, mercadoPagoApp, mercadoPagoRedirectUrl, mercadoPagoWebhookUrl, readConnectState } from './mercadopago-connect';

/** Sem chave Pix ativa o Asaas não gera o QR Code: o cliente só veria o link da fatura. */
export const MP_PIX_KEY_MISSING =
  'Esta conta do Mercado Pago ainda não recebe Pix. No aplicativo do Mercado Pago, cadastre uma chave Pix e termine a verificação de identidade. Depois abra o mesmo link e autorize de novo.';
export const MP_SAME_ACCOUNT =
  'Você entrou com a conta da Restora360 no Mercado Pago. Saia dela, abra o mesmo link e entre com a conta do restaurante.';
export const PIX_KEY_MISSING =
  'Esta conta do Asaas ainda não tem chave Pix ativa. Cadastre uma chave Pix no Asaas (área Pix > Minhas chaves) e conecte de novo. Sem ela o cliente não recebe o QR Code do Pix.';

/** Endereço que o Asaas chama a cada pagamento (precisa ser público). */
export const asaasWebhookUrl = (tenantId: string) => {
  const base = (process.env.PUBLIC_API_URL ?? '').replace(/\/+$/, '');
  return base ? `${base}/public/webhooks/asaas/${tenantId}` : null;
};

/**
 * Conta de pagamento de cada restaurante: Asaas ou Mercado Pago, com o dinheiro caindo direto na conta do restaurante
 * (a Restora360 não toca no dinheiro). Sem conta conectada, só o Pix de teste (PAYMENTS_FAKE_ENABLED).
 */
/** A chave guardada é a mesma? Se não der para abrir, trata como outra. */
const sameKey = (sealed: string, apiKey: string) => {
  try {
    return open(sealed) === apiKey;
  } catch {
    return false;
  }
};

/** A loja trocou a conta de pagamento enquanto a cobrança era criada. */
export class AccountChangedError extends ConflictException {
  constructor() {
    super('A loja está trocando a conta de pagamento. Tente de novo em instantes.');
  }
}

/** O acesso do Mercado Pago vale 180 dias; renova quando faltam menos de 60. */
const RENEW_BEFORE_MS = 60 * 86_400_000;
const RENEW_EVERY_MS = 12 * 3_600_000;
/** A cobrança que acabou de vencer ainda segura a troca de conta até a rotina de 1 minuto conferir se foi paga. */
const OPEN_CHARGE_GRACE_MS = 2 * 60_000;
/** Prazo da cobrança na maquininha (`POINT_EXPIRATION`, 10 min) com a mesma folga. */
const POINT_OPEN_MS = 10 * 60_000 + OPEN_CHARGE_GRACE_MS;
/** Campos só do Mercado Pago, limpos quando a loja troca para o Asaas. */
const NO_MERCADOPAGO = { refreshTokenEncrypted: null, tokenExpiresAt: null, gatewayUserId: null, publicKey: null, pixBlockedAt: null, accessErrorAt: null };

@Injectable()
export class PaymentAccountsService implements OnApplicationBootstrap {
  private readonly logger = new Logger(PaymentAccountsService.name);
  /** Troca nos testes para não chamar o Asaas de verdade. */
  fetchImpl: FetchLike | undefined;

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly commission: CommissionService,
  ) {}

  /**
   * Chamada ao gateway com a conta da loja: se o acesso for recusado (401), marca a conta para o dono e a equipe
   * verem; no primeiro acesso aceito, a marca sai. Grava por SQL para não mudar o `updated_at` (é a data
   * da conexão que aparece na tela).
   */
  private watched(tenantId: string, hadError: boolean): FetchLike {
    const call: FetchLike = this.fetchImpl ?? (fetch as unknown as FetchLike);
    return async (url, init) => {
      const res = await call(url, init);
      if (res.status === 401) await this.markAccess(tenantId, true);
      else if (res.ok && hadError) await this.markAccess(tenantId, false);
      return res;
    };
  }

  private async markAccess(tenantId: string, denied: boolean) {
    try {
      const changed = denied
        ? await this.prisma.$executeRaw`UPDATE payment_accounts SET access_error_at = now() AT TIME ZONE 'UTC' WHERE tenant_id = ${tenantId}::uuid AND access_error_at IS NULL`
        : await this.prisma.$executeRaw`UPDATE payment_accounts SET access_error_at = NULL WHERE tenant_id = ${tenantId}::uuid AND access_error_at IS NOT NULL`;
      if (changed && denied) this.logger.error(`O gateway recusou o acesso da loja ${tenantId}: Pix e cartão pelo site parados até reconectar a conta.`);
    } catch (e) {
      this.logger.warn(`Não consegui marcar a situação da conta de pagamento da loja ${tenantId}: ${(e as Error).message}`);
    }
  }

  private client(apiKey: string, sandbox: boolean) {
    return new AsaasClient(apiKey, sandbox, this.fetchImpl);
  }

  private fakeEnabled() {
    return process.env.PAYMENTS_FAKE_ENABLED === 'true';
  }

  /**
   * Trocar ou desconectar a conta com cobrança que o cliente ainda pode pagar: o aviso da conta antiga se perde e o
   * pedido pago seria cancelado. Espera vencer (minutos); vencida há pouco também conta, até a rotina conferir.
   */
  private async assertNoOpenCharges(tenantId: string, account: { provider: string; accessErrorAt: Date | null }, db: Prisma.TransactionClient = this.prisma) {
    // Sem acesso à conta antiga não há como conferir nada: esperar só deixaria a loja mais tempo sem receber.
    if (account.accessErrorAt) return;
    const { provider } = account;
    const where = { tenantId, provider, status: 'PENDING' as const };
    const recent = { expiresAt: { gt: new Date(Date.now() - OPEN_CHARGE_GRACE_MS) } };
    const [orders, pdv, tips, machine, tableQr] = await Promise.all([
      // Sem olhar o prazo: cartão em análise (ou gateway sem resposta) passa do prazo e ainda pode ser aprovado.
      db.payment.count({ where: { ...where, order: { status: 'AWAITING_PAYMENT' } } }),
      db.pdvPixCharge.count({ where: { ...where, ...recent } }),
      db.tip.count({ where: { ...where, ...recent } }),
      // Cartão na maquininha Point: some da tela dela em 10 minutos.
      provider === 'mercadopago' ? db.pointCharge.count({ where: { tenantId, status: 'PENDING', createdAt: { gt: new Date(Date.now() - POINT_OPEN_MS) } } }) : 0,
      // Pix antecipado do QR da mesa.
      db.tableQrCharge.count({ where: { ...where, ...recent } }),
    ]);
    const open = orders + pdv + tips + machine + tableQr;
    if (!open) return;
    throw new ConflictException(
      `Há ${open} pagamento${open > 1 ? 's' : ''} em aberto na conta atual. Se trocar agora, o cliente paga e o pedido não confirma. ` +
        'Feche o cardápio digital por alguns minutos, espere os pagamentos em aberto terminarem e tente de novo.',
    );
  }

  /**
   * Troca ou tira a conta com a linha travada: confere de novo as cobranças em aberto, porque um pedido pode ter
   * entrado depois da primeira conferência. Par do `assertSameAccount`, usado por quem grava cobrança.
   */
  private changeAccount(tenantId: string, before: PaymentAccount | null, sameAccount: boolean, change: (tx: Prisma.TransactionClient) => Promise<unknown>) {
    return this.prisma.$transaction(async (tx) => {
      if (before) {
        await tx.$queryRaw`SELECT id FROM payment_accounts WHERE tenant_id = ${tenantId}::uuid FOR UPDATE`;
        if (!sameAccount) await this.assertNoOpenCharges(tenantId, before, tx);
      }
      await change(tx);
    });
  }

  /** De qual conta saiu cada gateway (a renovação do acesso do Mercado Pago não muda a conta). */
  private readonly accountOf = new WeakMap<PaymentGateway, string>();
  private accountKey(a: PaymentAccount) {
    return a.provider === 'mercadopago' ? `mercadopago:${a.gatewayUserId}` : `${a.provider}:${a.sandbox}:${open(a.apiKeyEncrypted)}`;
  }

  /**
   * Chamar na transação que grava a cobrança: se a loja trocou ou desconectou a conta depois que a cobrança nasceu,
   * recusa (o pagamento cairia na conta antiga e o pedido nunca seria confirmado). Segura a conta até gravar.
   */
  async assertSameAccount(tx: Prisma.TransactionClient, tenantId: string, gateway: PaymentGateway) {
    const key = this.accountOf.get(gateway);
    if (!key) return;
    await tx.$queryRaw`SELECT id FROM payment_accounts WHERE tenant_id = ${tenantId}::uuid FOR SHARE`;
    const now = await tx.paymentAccount.findUnique({ where: { tenantId } });
    if (!now || this.accountKey(now) !== key) throw new AccountChangedError();
  }

  /** Gateway que recebe o Pix desta loja, ou null se a loja ainda não pode receber online. */
  async gatewayFor(tenantId: string): Promise<PaymentGateway | null> {
    const account = await this.prisma.paymentAccount.findUnique({ where: { tenantId } });
    if (!account) return this.fakeEnabled() ? new FakePaymentGateway() : null;
    const gateway = this.gatewayOf(tenantId, account);
    this.accountOf.set(gateway, this.accountKey(account));
    return gateway;
  }

  private gatewayOf(tenantId: string, account: PaymentAccount): PaymentGateway {
    const watched = this.watched(tenantId, !!account.accessErrorAt);
    const { onSplitError, onSplitOk } = this.splitWatch(tenantId, account.provider === 'mercadopago' ? 'Mercado Pago' : 'Asaas', !!account.splitErrorAt);
    if (account.provider === 'mercadopago') {
      return new MercadoPagoGateway(new MercadoPagoClient(open(account.apiKeyEncrypted), watched), mercadoPagoWebhookUrl(tenantId), onSplitError, onSplitOk, async (blocked) => {
        // Espera gravar: o painel já mostra o aviso quando a recusa volta. Falha aqui não atrapalha o pedido.
        if (blocked !== !!account.pixBlockedAt) await this.prisma.paymentAccount.update({ where: { tenantId }, data: { pixBlockedAt: blocked ? new Date() : null } }).catch(() => undefined);
      });
    }
    return new AsaasGateway(
      new AsaasClient(open(account.apiKeyEncrypted), account.sandbox, watched),
      platformWalletId(account.sandbox),
      onSplitError,
      onSplitOk,
    );
  }

  /** Comissão recusada pelo gateway: guarda para a equipe e o dono verem (a venda segue; a comissão vai para a fatura mensal). */
  private splitWatch(tenantId: string, label: string, hadError: boolean) {
    return {
      onSplitError: (msg: string) => {
        this.logger.error(`${label} recusou o split da comissão (loja ${tenantId}); cobrança criada sem comissão: ${msg}`);
        void this.prisma.paymentAccount
          .update({ where: { tenantId }, data: { splitError: msg.slice(0, 500), splitErrorAt: new Date() } })
          .catch(() => undefined);
      },
      onSplitOk: () => {
        if (hadError) void this.prisma.paymentAccount.update({ where: { tenantId }, data: { splitError: null, splitErrorAt: null } }).catch(() => undefined);
      },
    };
  }

  async status(tenantId: string) {
    const [a, tenant] = await Promise.all([
      this.prisma.paymentAccount.findUnique({ where: { tenantId } }),
      this.prisma.tenant.findUnique({ where: { id: tenantId }, select: { preferredPaymentProvider: true } }),
    ]);
    return {
      connected: !!a,
      /** O que o cliente escolheu no fechamento da venda (vazio = não perguntado). */
      preferredProvider: tenant?.preferredPaymentProvider ?? null,
      /** A aplicação da GestorPec no Mercado Pago está configurada: dá para conectar lojas por ela. */
      mercadoPagoAvailable: !!mercadoPagoApp() && !!mercadoPagoRedirectUrl(),
      provider: a?.provider ?? null,
      sandbox: a?.sandbox ?? false,
      apiKeyLast4: a?.apiKeyLast4 ?? null,
      accountName: a?.accountName ?? null,
      webhookActive: !!a && (a.provider === 'mercadopago' ? !!mercadoPagoWebhookUrl(tenantId) : !!a.webhookId),
      connectedAt: a?.updatedAt ?? null,
      /** Asaas recusou o split na última tentativa: a comissão não sai sozinha até habilitar o split na conta. */
      splitBlocked: a?.splitErrorAt ? { at: a.splitErrorAt, message: a.splitError } : null,
      /** Mercado Pago recusou o Pix por falta de chave Pix ou de verificação na conta: o cliente não consegue pagar com Pix. */
      pixBlockedAt: a?.pixBlockedAt ?? null,
      /** O gateway recusou o acesso: Pix e cartão pelo site não funcionam até reconectar. */
      accessDeniedAt: a?.accessErrorAt ?? null,
      /** Sem conta, a loja usa o Pix de teste (só em ambiente de teste). */
      testPixAvailable: this.fakeEnabled(),
      webhookUrlConfigured: !!asaasWebhookUrl(tenantId),
      /** Comissão da Restora360 por venda online (o Asaas separa na hora). Mostrada ao dono com transparência. */
      commission: await this.commissionInfo(tenantId, a?.sandbox ?? false, a?.provider),
    };
  }

  private async commissionInfo(tenantId: string, sandbox: boolean, provider?: string) {
    const rate = await this.commission.rateFor(tenantId);
    const active = (rate.bps > 0 || rate.fixedCents > 0) && (provider === 'mercadopago' || !!platformWalletId(sandbox));
    return { active, label: commissionLabel(rate) };
  }

  /** Confere a chave no Asaas, cadastra o webhook de pagamentos e guarda tudo (a chave cifrada). */
  async connect(tenantId: string, userId: string, dto: { apiKey: string; sandbox: boolean }) {
    const apiKey = dto.apiKey.trim();
    const url = asaasWebhookUrl(tenantId);
    if (!url) throw new BadRequestException('O endereço público da API não está configurado (PUBLIC_API_URL). Fale com a Restora360.');
    const user = await this.prisma.user.findUnique({ where: { id: userId }, select: { email: true } });
    const client = this.client(apiKey, dto.sandbox);
    const before = await this.prisma.paymentAccount.findUnique({ where: { tenantId } });
    // Colar a mesma chave de novo não muda de conta: pode a qualquer hora.
    const same = before?.provider === 'asaas' && sameKey(before.apiKeyEncrypted, apiKey);
    if (before && !same) await this.assertNoOpenCharges(tenantId, before);
    try {
      const info = await client.accountInfo();
      // Confere antes de mexer no webhook: conta sem chave Pix não é conectada (nem troca a que já estava).
      if (!(await client.activePixKeys()).length) throw new BadRequestException(PIX_KEY_MISSING);
      const webhookToken = randomBytes(32).toString('base64url');
      const webhookId = await client.createWebhook({ url, email: user?.email ?? 'pagamentos@delivery360.app', authToken: webhookToken });
      const data = {
        provider: 'asaas',
        sandbox: dto.sandbox,
        apiKeyEncrypted: seal(apiKey),
        apiKeyLast4: apiKey.slice(-4),
        accountName: info.tradingName || info.companyName || info.name || null,
        webhookToken,
        webhookId,
        splitError: null,
        splitErrorAt: null,
        ...NO_MERCADOPAGO,
      };
      try {
        await this.changeAccount(tenantId, before, same, (tx) => tx.paymentAccount.upsert({ where: { tenantId }, create: { tenantId, ...data }, update: data }));
      } catch (e) {
        await client.deleteWebhook(webhookId).catch(() => undefined);
        throw e;
      }
      // Só depois de gravar: se a troca não valeu, a conta atual continua avisando os pagamentos.
      if (before?.webhookId) await this.dropWebhook(before.apiKeyEncrypted, before.sandbox, before.webhookId);
      // Outra conta (ou sandbox x produção): os códigos de cliente da conta antiga não valem na nova.
      if (before && (before.sandbox !== dto.sandbox || !sameKey(before.apiKeyEncrypted, apiKey))) {
        await this.prisma.customer.updateMany({ where: { tenantId, gatewayCustomerId: { not: null } }, data: { gatewayCustomerId: null } });
      }
    } catch (e) {
      if (e instanceof AsaasError) throw new BadRequestException(e.message);
      throw e;
    }
    await this.audit.log({ tenantId, userId, action: 'payments.connect', entity: 'payment_account', after: { provider: 'asaas', sandbox: dto.sandbox } });
    return this.status(tenantId);
  }

  // ---------- Mercado Pago ----------

  /** O link de autorização só vale para a situação atual da conta: conectou, o link antigo morre. */
  private async connectVersion(tenantId: string) {
    const a = await this.prisma.paymentAccount.findUnique({ where: { tenantId }, select: { apiKeyEncrypted: true } });
    // Pelo acesso guardado, e não pela data: um aviso gravado na conta não pode matar o link.
    return a ? a.apiKeyEncrypted.slice(-16) : 'nova';
  }

  /** Link em que o dono entra no Mercado Pago dele e autoriza a conexão (24 horas, uma vez). */
  async mercadoPagoLink(tenantId: string, userId: string) {
    const app = mercadoPagoApp();
    const redirect = mercadoPagoRedirectUrl();
    if (!app || !redirect) throw new BadRequestException('O Mercado Pago ainda não está disponível. Fale com a Restora360.');
    return { url: authorizeUrl(app.clientId, connectState(tenantId, userId, await this.connectVersion(tenantId)), redirect) };
  }

  /** Volta da autorização: troca o código pelo acesso e guarda tudo cifrado. Devolve o nome da loja. */
  async mercadoPagoReturn(state: string | undefined, code: string | undefined) {
    const app = mercadoPagoApp();
    const redirectUri = mercadoPagoRedirectUrl();
    const s = readConnectState(state);
    if (!app || !redirectUri || !s || !code) throw new BadRequestException('Este link de conexão não vale mais. Peça um novo.');
    const { tenantId, userId } = s;
    if (s.version !== (await this.connectVersion(tenantId))) throw new BadRequestException('Este link já foi usado. Peça um novo.');
    const tenant = await this.prisma.tenant.findUnique({ where: { id: tenantId }, select: { name: true } });
    if (!tenant) throw new BadRequestException('Este link de conexão não vale mais. Peça um novo.');
    const before = await this.prisma.paymentAccount.findUnique({ where: { tenantId } });
    try {
      const token = await MercadoPagoClient.oauthToken(app, { code, redirectUri, test: app.test }, this.fetchImpl);
      const client = new MercadoPagoClient(token.access_token, this.fetchImpl);
      const me = await client.me();
      // Autorizar de novo a mesma conta não perde aviso nenhum; conta diferente espera as cobranças em aberto.
      const same = before?.provider === 'mercadopago' && !!token.user_id && String(token.user_id) === before.gatewayUserId;
      if (before && !same) await this.assertNoOpenCharges(tenantId, before);
      const splitError = await this.checkMercadoPago(tenantId, app, String(token.user_id ?? me.id), client);
      const data = {
        provider: 'mercadopago',
        sandbox: app.test,
        ...this.tokenData(token),
        accountName: me.company?.brand_name || me.nickname || [me.first_name, me.last_name].filter(Boolean).join(' ') || null,
        webhookToken: randomBytes(32).toString('base64url'),
        webhookId: null,
        splitError,
        splitErrorAt: splitError ? new Date() : null,
        pixBlockedAt: null,
      };
      await this.changeAccount(tenantId, before, same, (tx) => tx.paymentAccount.upsert({ where: { tenantId }, create: { tenantId, ...data }, update: data }));
    } catch (e) {
      if (e instanceof MercadoPagoError) throw new BadRequestException(e.message);
      throw e;
    }
    if (before?.webhookId) await this.dropWebhook(before.apiKeyEncrypted, before.sandbox, before.webhookId);
    await this.prisma.customer.updateMany({ where: { tenantId, gatewayCustomerId: { not: null } }, data: { gatewayCustomerId: null } });
    await this.audit.log({ tenantId, userId, action: 'payments.connect', entity: 'payment_account', after: { provider: 'mercadopago', sandbox: app.test } });
    return tenant.name;
  }

  /**
   * Confere a conta antes de conectar: não pode ser a da própria Restora360 (a comissão precisa ir de uma conta para outra)
   * e precisa gerar Pix. O teste cria um Pix de R$ 1,00 com comissão e cancela em seguida; ninguém paga nada.
   * Devolve o erro da comissão, se houver. Falha que não é da conta não impede a conexão.
   */
  private async checkMercadoPago(tenantId: string, app: { clientId: string; clientSecret: string }, accountId: string, client: MercadoPagoClient) {
    const owner = await MercadoPagoClient.appOwnerId(app, this.fetchImpl).catch((e: Error) => {
      this.logger.warn(`Não consegui conferir a conta dona da aplicação do Mercado Pago: ${e.message}`);
      return null;
    });
    if (owner && owner === accountId) throw new BadRequestException(MP_SAME_ACCOUNT);
    let splitError: string | null = null;
    const gateway = new MercadoPagoGateway(client, null, (msg) => (splitError = msg.slice(0, 500)));
    try {
      const test = await gateway.createCharge({ amountCents: 100, method: 'PIX', description: 'Teste de conexão Restora360 (não pagar)', customer: { name: 'Teste Restora360', phone: '' }, platformFeeCents: 1 });
      await gateway.cancelCharge(test.externalId);
    } catch (e) {
      if (isPixBlocked(e)) throw new BadRequestException(MP_PIX_KEY_MISSING);
      this.logger.warn(`Teste de Pix ao conectar o Mercado Pago (loja ${tenantId}) não concluiu: ${e instanceof MercadoPagoError ? (e.detail ?? e.message) : (e as Error).message}`);
    }
    return splitError;
  }

  private tokenData(t: MpToken) {
    return {
      apiKeyEncrypted: seal(t.access_token),
      apiKeyLast4: t.access_token.slice(-4),
      refreshTokenEncrypted: t.refresh_token ? seal(t.refresh_token) : null,
      tokenExpiresAt: new Date(Date.now() + (t.expires_in ?? 15_552_000) * 1000),
      gatewayUserId: t.user_id != null ? String(t.user_id) : null,
      publicKey: t.public_key ?? null,
      accessErrorAt: null,
    };
  }

  /** Renova os acessos perto de vencer. A renovação só vale uma vez: a linha fica travada para duas instâncias não usarem a mesma. */
  async renewMercadoPago(now = new Date()) {
    const app = mercadoPagoApp();
    if (!app) return 0;
    const due = await this.prisma.paymentAccount.findMany({
      where: { provider: 'mercadopago', refreshTokenEncrypted: { not: null }, tokenExpiresAt: { lt: new Date(now.getTime() + RENEW_BEFORE_MS) } },
      select: { tenantId: true, tokenExpiresAt: true },
    });
    let done = 0;
    for (const { tenantId, tokenExpiresAt } of due) {
      try {
        await this.prisma.$transaction(
          async (tx) => {
            const locked = await tx.$queryRaw<unknown[]>`SELECT id FROM payment_accounts WHERE tenant_id = ${tenantId}::uuid FOR UPDATE SKIP LOCKED`;
            if (!locked.length) return;
            const a = await tx.paymentAccount.findUniqueOrThrow({ where: { tenantId } });
            if (a.provider !== 'mercadopago' || !a.refreshTokenEncrypted || a.tokenExpiresAt?.getTime() !== tokenExpiresAt?.getTime()) return;
            const token = await MercadoPagoClient.oauthToken(app, { refreshToken: open(a.refreshTokenEncrypted) }, this.fetchImpl);
            await tx.paymentAccount.update({ where: { tenantId }, data: this.tokenData(token) });
            done++;
          },
          { timeout: 30_000 },
        );
      } catch (e) {
        // Recusa do Mercado Pago (não queda de rede): a autorização foi retirada, só o dono resolve reconectando.
        if (e instanceof MercadoPagoError && (e.status === 400 || e.status === 401) && (tokenExpiresAt?.getTime() ?? 0) < now.getTime()) await this.markAccess(tenantId, true);
        this.logger.error(`Não consegui renovar o Mercado Pago da loja ${tenantId} (vence em ${tokenExpiresAt?.toISOString()}): ${(e as Error).message}`);
      }
    }
    return done;
  }

  /**
   * Confere se cada conta ainda aceita o acesso, para o dono saber antes de um cliente tentar pagar.
   * Recusou: liga o aviso; voltou: desliga (quem faz isso é o `watched`). Falha de rede não muda nada.
   */
  async checkAccess() {
    const accounts = await this.prisma.paymentAccount.findMany();
    for (const a of accounts) {
      try {
        const call = this.watched(a.tenantId, !!a.accessErrorAt);
        const key = open(a.apiKeyEncrypted);
        if (a.provider === 'mercadopago') await new MercadoPagoClient(key, call).me();
        else await new AsaasClient(key, a.sandbox, call).accountInfo();
      } catch (e) {
        this.logger.warn(`Conferência da conta de pagamento da loja ${a.tenantId}: ${(e as Error).message}`);
      }
    }
  }

  /** Busca o pagamento avisado direto na conta da loja: o aviso só diz "olhe este pagamento", quem manda é a consulta. */
  async mercadoPagoPayment(tenantId: string, id: string): Promise<MpPayment | null> {
    const a = await this.prisma.paymentAccount.findUnique({ where: { tenantId } });
    if (a?.provider !== 'mercadopago') return null;
    try {
      return await new MercadoPagoClient(open(a.apiKeyEncrypted), this.watched(tenantId, !!a.accessErrorAt)).getPayment(id);
    } catch (e) {
      // Pagamento de outra conta (ou aviso falso): ignora. Outros erros sobem, para o Mercado Pago avisar de novo.
      if (e instanceof MercadoPagoError && e.status === 404) return null;
      throw e;
    }
  }

  /** Acesso à conta Mercado Pago da loja (maquininha Point), ou null se ela não usa o Mercado Pago. */
  async mercadoPagoClient(tenantId: string) {
    const a = await this.prisma.paymentAccount.findUnique({ where: { tenantId } });
    if (a?.provider !== 'mercadopago' || !a.gatewayUserId) return null;
    return { client: new MercadoPagoClient(open(a.apiKeyEncrypted), this.watched(tenantId, !!a.accessErrorAt)), accountId: a.gatewayUserId, accountName: a.accountName };
  }

  /** Chave pública usada pela página da loja para gerar o token do cartão. */
  async cardPublicKey(tenantId: string) {
    const a = await this.prisma.paymentAccount.findUnique({ where: { tenantId }, select: { provider: true, publicKey: true } });
    return a?.provider === 'mercadopago' ? (mercadoPagoApp()?.publicKey ?? a.publicKey) : null;
  }

  onApplicationBootstrap() {
    if (!backgroundJobsEnabled()) return;
    const renew = () => void this.renewMercadoPago().then(() => this.checkAccess()).catch((e) => this.logger.error(e));
    setTimeout(renew, 60_000).unref();
    setInterval(renew, RENEW_EVERY_MS).unref();
    // Sem segurar a subida da API.
    setTimeout(() => void this.upgradeWebhooks().catch((e) => this.logger.error(e)), 30_000).unref();
  }

  /**
   * Contas conectadas antes dos avisos de estorno: acrescenta esses avisos no webhook que já existe.
   * Idempotente (manda a lista completa); roda ao ligar a API. Conta com erro fica para a próxima vez.
   */
  async upgradeWebhooks() {
    const accounts = await this.prisma.paymentAccount.findMany({ where: { webhookId: { not: null } }, select: { tenantId: true, apiKeyEncrypted: true, sandbox: true, webhookId: true } });
    let ok = 0;
    for (const a of accounts) {
      try {
        await this.client(open(a.apiKeyEncrypted), a.sandbox).updateWebhookEvents(a.webhookId!);
        ok++;
      } catch (e) {
        this.logger.warn(`Não consegui atualizar os avisos do webhook do Asaas da loja ${a.tenantId}: ${(e as Error).message}`);
      }
    }
    return { total: accounts.length, ok };
  }

  async disconnect(tenantId: string, userId: string) {
    const a = await this.prisma.paymentAccount.findUnique({ where: { tenantId } });
    if (!a) throw new NotFoundException('Nenhuma conta de pagamento conectada.');
    await this.changeAccount(tenantId, a, false, (tx) => tx.paymentAccount.deleteMany({ where: { tenantId } }));
    if (a.webhookId) await this.dropWebhook(a.apiKeyEncrypted, a.sandbox, a.webhookId);
    await this.audit.log({ tenantId, userId, action: 'payments.disconnect', entity: 'payment_account', before: { provider: a.provider, sandbox: a.sandbox } });
    return this.status(tenantId);
  }

  /** O webhook só vale com o token que cadastramos no Asaas desta loja. */
  async checkWebhookToken(tenantId: string, token: string | undefined) {
    const a = await this.prisma.paymentAccount.findUnique({ where: { tenantId }, select: { webhookToken: true } });
    if (!a || !token) return false;
    const x = Buffer.from(a.webhookToken);
    const y = Buffer.from(token);
    return x.length === y.length && timingSafeEqual(x, y);
  }

  /** Valor da taxa do Asaas numa cobrança (valor - valor líquido), em centavos. */
  static feeCents(payment: { value?: number; netValue?: number }) {
    if (payment.value == null || payment.netValue == null) return 0;
    return Math.max(0, Math.round((payment.value - payment.netValue) * 100));
  }

  private async dropWebhook(apiKeyEncrypted: string, sandbox: boolean, webhookId: string) {
    try {
      await this.client(open(apiKeyEncrypted), sandbox).deleteWebhook(webhookId);
    } catch (e) {
      // A chave antiga pode já ter sido revogada: segue sem o webhook antigo.
      this.logger.warn(`Não consegui remover o webhook antigo do Asaas: ${(e as Error).message}`);
    }
  }
}
