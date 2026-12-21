import { UnauthorizedException } from '@nestjs/common';
import { ProfitAssistantService } from '../gestao/profit-assistant.service';
import { PrismaService } from '../prisma/prisma.service';
import { WhatsappPilotController } from './whatsapp-pilot.controller';
import { WhatsappService } from './whatsapp.service';

describe('Piloto do WhatsApp', () => {
  const savedEnv = process.env;
  const sendText = jest.fn();
  const findUnique = jest.fn();
  const createMany = jest.fn();
  const findFirst = jest.fn();
  const update = jest.fn();
  const ask = jest.fn();
  const controller = new WhatsappPilotController(
    { whatsappAccount: { findFirst: findUnique }, adCampaign: { findFirst }, whatsappPilotReceipt: { createMany, update } } as unknown as PrismaService,
    { provider: { sendText } } as unknown as WhatsappService,
    { ask } as unknown as ProfitAssistantService,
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
    ask.mockResolvedValue({ answer: '*Lucro ontem*', usedAi: false, aiLeft: 20 });
    const ownerEvent = { ...event, data: { key: { ...event.data.key, remoteJid: '556588887777@s.whatsapp.net' }, message: { conversation: 'lucro de ontem' } } };
    await expect(controller.receive('segredo-piloto', ownerEvent)).resolves.toEqual({ accepted: true });
    await expect(controller.receive('segredo-piloto', ownerEvent)).resolves.toEqual({ accepted: false });
    expect(ask).toHaveBeenCalledTimes(1);
    expect(ask).toHaveBeenCalledWith('tenant-1', 'lucro de ontem', 'WHATSAPP');
    expect(sendText).toHaveBeenCalledWith('loja-teste', '556588887777', '*Lucro ontem*');
  });

  it('gerente de lucro: número que não está na lista não recebe o lucro', async () => {
    process.env.WHATSAPP_PILOT_TESTER_PHONE = '';
    findUnique.mockResolvedValue({
      id: 'account-id', status: 'CONNECTED', tenantId: 'tenant-1',
      tenant: { store: { slug: 'fornalha-teste', displayName: 'Fornalha', profitAssistantPhones: ['5565988887777'] } },
    });
    await expect(controller.receive('segredo-piloto', { ...event, data: { ...event.data, message: { conversation: 'lucro de ontem' } } })).resolves.toEqual({ accepted: false });
    expect(ask).not.toHaveBeenCalled();
    expect(sendText).not.toHaveBeenCalled();
  });
});
