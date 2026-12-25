import { UnauthorizedException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { OrderBotService } from './order-bot.service';
import { ProfitMenuService } from './profit-menu.service';
import { WhatsappPilotController } from './whatsapp-pilot.controller';
import { WhatsappService } from './whatsapp.service';

describe('Piloto do WhatsApp', () => {
  const savedEnv = process.env;
  const sendText = jest.fn();
  const findUnique = jest.fn();
  const findMany = async () => [{ tenantId: 'tenant-1', createdAt: new Date(0), tenant: { store: { slug: 'loja' } } }];
  const createMany = jest.fn();
  const findFirst = jest.fn();
  const update = jest.fn();
  const ownerReply = jest.fn();
  const isMenuMessage = ProfitMenuService.prototype.isMenuMessage;
  const answer = jest.fn();
  const answerAudio = jest.fn();
  const fetchAudio = jest.fn();
  const humanReplied = jest.fn();
  const chatFind = jest.fn();
  const controller = new WhatsappPilotController(
    { whatsappAccount: { findUnique, findMany }, adCampaign: { findFirst }, whatsappPilotReceipt: { createMany, update }, whatsappBotChat: { findUnique: chatFind } } as unknown as PrismaService,
    { provider: { sendText, fetchAudio } } as unknown as WhatsappService,
    { reply: ownerReply, isMenuMessage } as unknown as ProfitMenuService,
    { answer, answerAudio, humanReplied } as unknown as OrderBotService,
  );
  const event = {
    event: 'messages.upsert',
    instance: 'loja-teste',
    data: {
      key: { id: 'message-1', fromMe: false, remoteJid: '5565999991234@s.whatsapp.net' },
      message: { conversation: 'Oi' },
    },
  };

  beforeEach(() => {
    jest.resetAllMocks();
    process.env = {
      ...savedEnv,
      WHATSAPP_ADS_ENABLED: 'false',
      WHATSAPP_PILOT_WEBHOOK_TOKEN: 'segredo-piloto',
      WHATSAPP_PILOT_STORE_SLUG: 'fornalha-teste',
      WHATSAPP_PILOT_TESTER_PHONE: '65999991234',
      PUBLIC_WEB_URL: 'https://site.example',
    };
    findUnique.mockResolvedValue({
      id: 'account-id', status: 'CONNECTED',
      tenant: { store: { slug: 'fornalha-teste', displayName: 'Fornalha' } },
    });
    createMany.mockResolvedValueOnce({ count: 1 }).mockResolvedValueOnce({ count: 0 });
  });

  afterEach(() => { process.env = savedEnv; });

  it('responde com o cardápio da loja uma vez para cada mensagem', async () => {
    await expect(controller.receive('segredo-piloto', event)).resolves.toEqual({ accepted: true });
    await expect(controller.receive('segredo-piloto', event)).resolves.toEqual({ accepted: false });
    expect(sendText).toHaveBeenCalledTimes(1);
    expect(sendText).toHaveBeenCalledWith('loja-teste', '5565999991234', expect.stringContaining('https://site.example/loja/fornalha-teste'));
  });

  it('marca o link da campanha com UTM e conta só uma resposta por mensagem', async () => {
    process.env.WHATSAPP_ADS_ENABLED = 'true';
    findFirst.mockResolvedValue({ id: 'ad-1', platform: 'META' });
    const adEvent = { ...event, data: {
      key: { ...event.data.key, remoteJid: '5565999999999@s.whatsapp.net' },
      message: { conversation: 'Olá! Quero ver o cardápio. [R360:pizza-sexta]' },
    } };
    await expect(controller.receive('segredo-piloto', adEvent)).resolves.toEqual({ accepted: true });
    await expect(controller.receive('segredo-piloto', adEvent)).resolves.toEqual({ accepted: false });
    expect(findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ tenant: { whatsappAccount: { id: 'account-id' } }, utmCampaign: 'pizza-sexta' }),
    }));
    expect(sendText).toHaveBeenCalledWith('loja-teste', '5565999999999', expect.stringContaining('utm_campaign=pizza-sexta'));
    expect(update).toHaveBeenCalledTimes(1);
  });

  it('rejeita o webhook sem credencial válida', async () => {
    await expect(controller.receive('errado', event)).rejects.toThrow(UnauthorizedException);
    expect(findUnique).not.toHaveBeenCalled();
  });

  it('ignora mensagens da própria loja e de remetentes fora do piloto', async () => {
    for (const key of [{ ...event.data.key, fromMe: true }, { ...event.data.key, remoteJid: '5565999999999@s.whatsapp.net' }]) {
      await expect(controller.receive('segredo-piloto', { ...event, data: { ...event.data, key } })).resolves.toEqual({ accepted: false });
    }
    expect(sendText).not.toHaveBeenCalled();
  });

  it('ignora instâncias de outras lojas', async () => {
    findUnique.mockResolvedValue({ id: 'other', status: 'CONNECTED', tenant: { store: { slug: 'outra-loja' } } });
    await expect(controller.receive('segredo-piloto', event)).resolves.toEqual({ accepted: false });
    expect(sendText).not.toHaveBeenCalled();
  });
  it('não responde quando a campanha não é desta loja, está inativa ou fora do período', async () => {
    process.env.WHATSAPP_ADS_ENABLED = 'true';
    findFirst.mockResolvedValue(null);
    const adEvent = { ...event, data: {
      key: { ...event.data.key, remoteJid: '5565988887777@s.whatsapp.net' },
      message: { conversation: 'Olá! Quero ver o cardápio. [R360:campanha-de-outra-loja]' },
    } };
    await expect(controller.receive('segredo-piloto', adEvent)).resolves.toEqual({ accepted: false });
    expect(findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ tenant: { whatsappAccount: { id: 'account-id' } }, active: true, destination: 'WHATSAPP' }),
    }));
    expect(createMany).not.toHaveBeenCalled();
    expect(sendText).not.toHaveBeenCalled();
  });

  it('deixa no atendimento normal a mensagem de cliente sem marcador de campanha', async () => {
    process.env.WHATSAPP_ADS_ENABLED = 'true';
    const plain = { ...event, data: { ...event.data, key: { ...event.data.key, remoteJid: '5565988887777@s.whatsapp.net' } } };
    await expect(controller.receive('segredo-piloto', plain)).resolves.toEqual({ accepted: false });
    expect(sendText).not.toHaveBeenCalled();
  });

  it('gerente de lucro: responde o dono autorizado (mesmo sem o 9 no número) uma vez por mensagem', async () => {
    process.env.WHATSAPP_PILOT_TESTER_PHONE = '';
    findUnique.mockResolvedValue({
      id: 'account-id', status: 'CONNECTED', tenantId: 'tenant-1',
      tenant: { store: { slug: 'fornalha-teste', displayName: 'Fornalha', profitAssistantPhones: ['5565988887777'] } },
    });
    const ownerEvent = { ...event, data: { key: { ...event.data.key, remoteJid: '556588887777@s.whatsapp.net' }, message: { conversation: 'lucro de ontem' } } };
    await expect(controller.receive('segredo-piloto', ownerEvent)).resolves.toEqual({ accepted: true });
    await expect(controller.receive('segredo-piloto', ownerEvent)).resolves.toEqual({ accepted: false });
    expect(ownerReply).toHaveBeenCalledTimes(1);
    expect(ownerReply).toHaveBeenCalledWith('tenant-1', 'loja-teste', '556588887777', 'lucro de ontem');
  });

  it('gerente de lucro: dono que usa o número da própria loja escolhe no menu, e o robô nunca responde a si mesmo', async () => {
    createMany.mockReset().mockResolvedValue({ count: 1 });
    findUnique.mockResolvedValue({
      id: 'account-id', status: 'CONNECTED', tenantId: 'tenant-1', phone: '556588887777',
      tenant: { store: { slug: 'fornalha-teste', displayName: 'Fornalha', profitAssistantPhones: ['5565988887777'] } },
    });
    const self = (text: string, jid = '5565988887777') => controller.receive('segredo-piloto', { ...event, data: { key: { id: text, fromMe: true, remoteJid: `${jid}@s.whatsapp.net` }, message: { conversation: text } } });
    await expect(self('1, 3 e 5')).resolves.toEqual({ accepted: true });
    await expect(self('menu')).resolves.toEqual({ accepted: true });
    // Texto comum (inclusive o que o próprio sistema mandou) e número digitado na conversa de um cliente: nada.
    await expect(self('*Lucro ontem* · Fornalha')).resolves.toEqual({ accepted: false });
    await expect(self('2', '5565977776666')).resolves.toEqual({ accepted: false });
    expect(ownerReply).toHaveBeenCalledTimes(2);
  });

  it('gerente de lucro: número que não está na lista não recebe o lucro', async () => {
    process.env.WHATSAPP_PILOT_TESTER_PHONE = '';
    findUnique.mockResolvedValue({
      id: 'account-id', status: 'CONNECTED', tenantId: 'tenant-1',
      tenant: { store: { slug: 'fornalha-teste', displayName: 'Fornalha', profitAssistantPhones: ['5565988887777'] } },
    });
    await expect(controller.receive('segredo-piloto', { ...event, data: { ...event.data, message: { conversation: 'lucro de ontem' } } })).resolves.toEqual({ accepted: false });
    expect(ownerReply).not.toHaveBeenCalled();
    expect(sendText).not.toHaveBeenCalled();
  });

  describe('robô de pedidos', () => {
    const botStore = (enabled: boolean) => ({
      id: 'account-id', status: 'CONNECTED', tenantId: 'tenant-1',
      tenant: { store: { slug: 'fornalha-teste', displayName: 'Fornalha', profitAssistantPhones: [], orderBotEnabled: enabled } },
    });
    const customer = { ...event, data: { key: { ...event.data.key, remoteJid: '5565977776666@s.whatsapp.net' }, message: { conversation: 'tem pizza?' } } };

    it('manda o código do Pix numa mensagem separada e na ordem', async () => {
      findUnique.mockResolvedValue(botStore(true));
      answer.mockResolvedValue({ replies: ['Pedido #1 anotado', '000201PIX'], usedAi: false, paused: false });
      await controller.receive('segredo-piloto', customer);
      expect(sendText.mock.calls.map((c) => c[2])).toEqual(['Pedido #1 anotado', '000201PIX']);
    });

    it('localização do clipe só interessa a quem fecha pedido na conversa', async () => {
      const pin = { ...customer, data: { key: customer.data.key, message: { locationMessage: { degreesLatitude: -15.6, degreesLongitude: -56.1 } } } };
      findUnique.mockResolvedValue(botStore(true));
      await expect(controller.receive('segredo-piloto', pin)).resolves.toEqual({ accepted: false });
      expect(answer).not.toHaveBeenCalled();
      const store = botStore(true);
      findUnique.mockResolvedValue({ ...store, tenant: { store: { ...store.tenant.store, orderBotCheckout: true } } });
      answer.mockResolvedValue({ replies: ['Recebi'], usedAi: false, paused: false });
      await expect(controller.receive('segredo-piloto', pin)).resolves.toEqual({ accepted: true });
      expect(answer.mock.calls[0][2]).toBe('geo:-15.6,-56.1');
    });

    it('responde o cliente quando a loja ligou o robô, uma vez por mensagem', async () => {
      findUnique.mockResolvedValue(botStore(true));
      answer.mockResolvedValue({ replies: ['Temos sim!'], usedAi: true, paused: false });
      await expect(controller.receive('segredo-piloto', customer)).resolves.toEqual({ accepted: true });
      await expect(controller.receive('segredo-piloto', customer)).resolves.toEqual({ accepted: false });
      expect(answer).toHaveBeenCalledTimes(1);
      expect(answer).toHaveBeenCalledWith('tenant-1', '5565977776666', 'tem pizza?', 'https://site.example/loja/fornalha-teste?utm_source=whatsapp&utm_campaign=robo');
      expect(sendText).toHaveBeenCalledWith('loja-teste', '5565977776666', 'Temos sim!');
    });

    it('robô desligado ou conversa pausada: não responde', async () => {
      findUnique.mockResolvedValue(botStore(false));
      await expect(controller.receive('segredo-piloto', customer)).resolves.toEqual({ accepted: false });
      expect(answer).not.toHaveBeenCalled();
      findUnique.mockResolvedValue(botStore(true));
      answer.mockResolvedValue(null);
      await expect(controller.receive('segredo-piloto', { ...customer, data: { ...customer.data, key: { ...customer.data.key, id: 'm2' } } })).resolves.toEqual({ accepted: false });
      expect(sendText).not.toHaveBeenCalled();
    });

    describe('áudio', () => {
      const withAudio = (extra: object = {}) => {
        const s = botStore(true);
        return { ...s, tenant: { store: { ...s.tenant.store, orderBotAudio: true, ...extra } } };
      };
      const voice = (audioMessage: object = { seconds: 7, ptt: true }) => ({ ...customer, data: { key: customer.data.key, message: { audioMessage } } });

      it('ouve só quando a loja ligou, uma vez por mensagem', async () => {
        findUnique.mockResolvedValue(botStore(true));
        await expect(controller.receive('segredo-piloto', voice())).resolves.toEqual({ accepted: false });
        expect(answerAudio).not.toHaveBeenCalled();
        findUnique.mockResolvedValue(withAudio());
        answerAudio.mockResolvedValue({ replies: ['Ouvi'], usedAi: false, paused: false });
        await expect(controller.receive('segredo-piloto', voice())).resolves.toEqual({ accepted: true });
        await expect(controller.receive('segredo-piloto', voice())).resolves.toEqual({ accepted: false });
        expect(answerAudio).toHaveBeenCalledTimes(1);
        expect(answerAudio.mock.calls[0].slice(0, 3)).toEqual(['tenant-1', '5565977776666', 7]);
        await answerAudio.mock.calls[0][3]();
        expect(fetchAudio).toHaveBeenCalledWith('loja-teste', { key: customer.data.key, message: { audioMessage: { seconds: 7, ptt: true } } });
        expect(sendText).toHaveBeenCalledWith('loja-teste', '5565977776666', 'Ouvi');
      });

      it('conversa com mensagens temporárias também vale; música e áudio do dono não', async () => {
        findUnique.mockResolvedValue(withAudio());
        await controller.receive('segredo-piloto', voice({ seconds: 200, ptt: false }));
        findUnique.mockResolvedValue(withAudio({ profitAssistantPhones: ['5565977776666'] }));
        await controller.receive('segredo-piloto', voice());
        expect(answerAudio).not.toHaveBeenCalled();
        expect(ownerReply).not.toHaveBeenCalled();
        findUnique.mockResolvedValue(withAudio());
        answerAudio.mockResolvedValue({ replies: ['Ouvi'], usedAi: false, paused: false });
        const temp = { ...customer, data: { key: customer.data.key, message: { ephemeralMessage: { message: { audioMessage: { seconds: 5 } } } } } };
        await expect(controller.receive('segredo-piloto', temp)).resolves.toEqual({ accepted: true });
      });

      it('áudio da equipe na conversa pausa o robô', async () => {
        findUnique.mockResolvedValue(botStore(true));
        chatFind.mockResolvedValueOnce(null);
        await controller.receive('segredo-piloto', { ...voice(), data: { ...voice().data, key: { ...customer.data.key, fromMe: true } } });
        expect(humanReplied).toHaveBeenCalledWith('tenant-1', '5565977776666');
      });
    });

    it('alguém da loja respondeu na conversa: pausa o robô (mas não por causa da própria resposta dele)', async () => {
      findUnique.mockResolvedValue(botStore(true));
      const mine = { ...customer, data: { ...customer.data, key: { ...customer.data.key, fromMe: true } } };
      chatFind.mockResolvedValueOnce({ lastBotAt: new Date() });
      await controller.receive('segredo-piloto', mine);
      expect(humanReplied).not.toHaveBeenCalled();
      chatFind.mockResolvedValueOnce({ lastBotAt: new Date(Date.now() - 5 * 60_000) });
      await controller.receive('segredo-piloto', mine);
      expect(humanReplied).toHaveBeenCalledWith('tenant-1', '5565977776666');
      expect(sendText).not.toHaveBeenCalled();
    });
  });
});
