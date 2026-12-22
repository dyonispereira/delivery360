import { commissionCents, commissionLabel, commissionPitch, planCommissionRate } from '@delivery360/shared';
import { AsaasClient, type FetchLike } from './asaas.client';
import { AsaasGateway } from './payment-gateway';
import { platformWalletId } from './commission.service';

const WALLET = '48548710-9baa-4ec1-a11f-9010193527c6';

describe('comissão da Restora360', () => {
  it('percentual + fixo sobre o que o cliente pagou, com teto de metade da venda', () => {
    expect(commissionCents(5000, { bps: 200, fixedCents: 50 })).toBe(150); // 2% de R$ 50 + R$ 0,50
    expect(commissionCents(3333, { bps: 250, fixedCents: 0 })).toBe(83);
    expect(commissionCents(100, { bps: 0, fixedCents: 99 })).toBe(50);
    expect(commissionCents(0, { bps: 200, fixedCents: 50 })).toBe(0);
    expect(commissionCents(5000, { bps: 0, fixedCents: 0 })).toBe(0);
  });

  it('texto da taxa', () => {
    expect(commissionLabel({ bps: 250, fixedCents: 50 })).toBe('2,5% + R$ 0,50');
    expect(commissionLabel({ bps: 200, fixedCents: 0 })).toBe('2%');
    expect(commissionLabel({ bps: 0, fixedCents: 0 })).toBe('sem comissão');
  });

  it('taxa do plano vence a padrão; plano sem taxa usa a padrão', () => {
    const def = { bps: 289, fixedCents: 0 };
    expect(planCommissionRate(null, def)).toEqual(def);
    expect(planCommissionRate({ commissionBps: null, commissionFixedCents: null }, def)).toEqual(def);
    expect(planCommissionRate({ commissionBps: 0, commissionFixedCents: null }, def)).toEqual({ bps: 0, fixedCents: 0 });
    expect(planCommissionRate({ commissionBps: null, commissionFixedCents: 50 }, def)).toEqual({ bps: 0, fixedCents: 50 });
  });

  it('argumento de venda diz a taxa e que só o pago online paga', () => {
    const p = commissionPitch({ bps: 289, fixedCents: 0 });
    expect(p.title).toBe('Comissão só no que é pago online');
    expect(p.text).toContain('2,89% por venda paga no site');
    expect(p.text).toContain('maquininha não pagam comissão');
    expect(commissionPitch({ bps: 0, fixedCents: 0 }).title).toBe('Sem comissão por venda');
  });

  it('carteira por ambiente, só da variável de ambiente', () => {
    const env = { ASAAS_PLATFORM_WALLET_ID: ` ${WALLET} `, ASAAS_PLATFORM_WALLET_ID_SANDBOX: '' };
    expect(platformWalletId(false, env)).toBe(WALLET);
    expect(platformWalletId(true, env)).toBeNull();
  });

  describe('split na cobrança', () => {
    const customer = { name: 'Ana', phone: '11987654321', document: '52998224725', gatewayCustomerId: 'cus_1' };
    function asaas(reject?: string) {
      const bodies: Record<string, unknown>[] = [];
      const fetchImpl: FetchLike = async (url, init) => {
        const body = init.body ? JSON.parse(init.body) : undefined;
        if (init.method === 'POST') bodies.push(body);
        if (url.endsWith('/pixQrCode')) return { ok: true, status: 200, text: async () => JSON.stringify({ payload: 'pix', encodedImage: 'img' }) };
        if (reject && body?.split) return { ok: false, status: 400, text: async () => JSON.stringify({ errors: [{ description: reject }] }) };
        return { ok: true, status: 200, text: async () => JSON.stringify({ id: 'pay_1', status: 'PENDING', value: 50, invoiceUrl: 'https://x/i' }) };
      };
      return { bodies, client: new AsaasClient('k', true, fetchImpl) };
    }

    it('manda o valor fixo em reais para a carteira da Restora360 (Pix e cartão)', async () => {
      const a = asaas();
      const gw = new AsaasGateway(a.client, WALLET);
      expect(gw.canSplit).toBe(true);
      const pix = await gw.createCharge({ amountCents: 5000, method: 'PIX', description: 'P', platformFeeCents: 150, customer });
      const card = await gw.createCharge({ amountCents: 5000, method: 'CREDIT_CARD', description: 'P', platformFeeCents: 150, customer });
      expect(pix.platformFeeCents).toBe(150);
      expect(card.platformFeeCents).toBe(150);
      expect(a.bodies[0].split).toEqual([{ walletId: WALLET, fixedValue: 1.5, description: 'Comissão Restora360' }]);
      expect(a.bodies[1].split).toEqual(a.bodies[0].split);
    });

    it('split aceito avisa para limpar o alerta de split recusado', async () => {
      let oks = 0;
      const gw = new AsaasGateway(asaas().client, WALLET, () => undefined, () => oks++);
      await gw.createCharge({ amountCents: 5000, method: 'PIX', description: 'P', platformFeeCents: 150, customer });
      expect(oks).toBe(1);
    });

    it('sem carteira ou sem comissão: cobrança sem split', async () => {
      const a = asaas();
      const noWallet = new AsaasGateway(a.client);
      expect(noWallet.canSplit).toBe(false);
      expect((await noWallet.createCharge({ amountCents: 5000, method: 'PIX', description: 'P', platformFeeCents: 150, customer })).platformFeeCents).toBe(0);
      await new AsaasGateway(a.client, WALLET).createCharge({ amountCents: 5000, method: 'PIX', description: 'P', platformFeeCents: 0, customer });
      expect(a.bodies.every((b) => !('split' in b))).toBe(true);
    });

    it('Asaas recusou o split: a venda sai sem comissão e avisa', async () => {
      const a = asaas('O walletId informado não existe.');
      const errors: string[] = [];
      let oks = 0;
      const gw = new AsaasGateway(a.client, WALLET, (m) => errors.push(m), () => oks++);
      const r = await gw.createCharge({ amountCents: 5000, method: 'PIX', description: 'P', platformFeeCents: 150, customer });
      expect(r).toMatchObject({ externalId: 'pay_1', platformFeeCents: 0 });
      expect(errors).toEqual(['O walletId informado não existe.']);
      expect(oks).toBe(0);
      expect(a.bodies.map((b) => 'split' in b)).toEqual([true, false]);
    });

    it('outro erro do Asaas não é engolido', async () => {
      const gw = new AsaasGateway(asaas('CPF inválido.').client, WALLET);
      await expect(gw.createCharge({ amountCents: 5000, method: 'PIX', description: 'P', platformFeeCents: 150, customer })).rejects.toThrow('CPF inválido.');
    });
  });
});
