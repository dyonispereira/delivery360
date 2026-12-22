import { courierAssignedMessage, statusMessage, whatsappNumber } from './order-messages';
import { EVOLUTION_TIMEOUT_MS, EvolutionProvider, type FetchLike } from './whatsapp.provider';

describe('WhatsApp', () => {
  it('motoboy: aviso de atribuição com os pedidos e o link do app', () => {
    const one = courierAssignedMessage({ courierName: 'Carlos Souza', storeName: 'Lobão', orderNumbers: [86], courierUrl: 'https://x/entregador/abc' });
    expect(one).toContain('Oi, Carlos!');
    expect(one).toContain('O pedido #86 foi atribuído a você');
    expect(one).toContain('https://x/entregador/abc');
    expect(courierAssignedMessage({ courierName: '', storeName: 'Lobão', orderNumbers: [1, 2], courierUrl: 'u' })).toContain('Os pedidos #1, #2 foram atribuídos');
  });

  const base = { type: 'DELIVERY' as const, number: 12, storeName: 'Fornalha', customerName: 'Ana Souza', trackingUrl: 'https://x.test/pedido/abc' };

  it('mensagens de cada status; aguardando pagamento não gera mensagem', () => {
    expect(statusMessage({ ...base, status: 'AWAITING_PAYMENT' })).toBeNull();
    expect(statusMessage({ ...base, status: 'PAID', estimatedMinutes: 40 })).toContain('Oi, Ana!');
    const scheduled = statusMessage({ ...base, status: 'PAID', estimatedMinutes: 40, scheduledLabel: 'sáb 29/11 às 20:00' });
    expect(scheduled).toContain('agendado');
    expect(scheduled).toContain('sáb 29/11 às 20:00');
    expect(scheduled).not.toContain('Tempo estimado');
    expect(statusMessage({ ...base, status: 'OUT_FOR_DELIVERY', courierName: 'Carlos Lima' })).toContain('Seu pedido está a caminho com Carlos');
    expect(statusMessage({ ...base, status: 'OUT_FOR_DELIVERY' })).toContain('4 últimos números do seu telefone');
    const phoneOrder = statusMessage({ ...base, status: 'OUT_FOR_DELIVERY', deliveryCode: '0482' });
    expect(phoneOrder).toContain('código de entrega: *0482*');
    expect(phoneOrder).not.toContain('últimos números');
    expect(statusMessage({ ...base, status: 'COMPLETED', type: 'PICKUP' })).toContain('retirado');
    expect(statusMessage({ ...base, status: 'COMPLETED', trackingUrl: null })).not.toContain('Conta pra gente');
  });

  it('textos de cada etapa e todo aviso com o link Acompanhar pedido', () => {
    expect(statusMessage({ ...base, status: 'IN_PREPARATION' })).toContain('Seu pedido está em preparo.');
    expect(statusMessage({ ...base, status: 'READY' })).toContain('Seu pedido está pronto e aguarda o motoboy.');
    expect(statusMessage({ ...base, status: 'READY', type: 'PICKUP' })).toContain('Seu pedido está pronto para retirar no balcão');
    expect(statusMessage({ ...base, status: 'OUT_FOR_DELIVERY' })).toContain('Seu pedido está a caminho');
    expect(statusMessage({ ...base, status: 'COMPLETED' })).toContain('Seu pedido foi entregue.');
    expect(statusMessage({ ...base, status: 'COMPLETED', type: 'PICKUP' })).toContain('Seu pedido foi retirado.');
    for (const status of ['PAID', 'IN_PREPARATION', 'READY', 'OUT_FOR_DELIVERY', 'CANCELLED'] as const) {
      for (const type of ['DELIVERY', 'PICKUP'] as const) {
        expect(statusMessage({ ...base, type, status })).toContain('Acompanhar pedido: https://x.test/pedido/abc');
      }
    }
    // Entregue/retirado: o link vem com o convite para avaliar.
    expect(statusMessage({ ...base, status: 'COMPLETED' })).toContain('https://x.test/pedido/abc');
  });

  it('número no formato do WhatsApp', () => {
    expect(whatsappNumber('(11) 98765-4321')).toBe('5511987654321');
    expect(whatsappNumber('1133334444')).toBe('551133334444');
    expect(whatsappNumber('5511987654321')).toBe('5511987654321');
    expect(whatsappNumber('123')).toBeNull();
  });

  it('Evolution API: cria a instância com QR, reaproveita se já existe e envia texto com a apikey', async () => {
    const calls: { method: string; url: string; headers: Record<string, string>; body?: unknown }[] = [];
    let createStatus = 201;
    const fetchImpl: FetchLike = async (url, init) => {
      calls.push({ method: init.method, url, headers: init.headers, body: init.body ? JSON.parse(init.body) : undefined });
      const path = url.replace('https://wa.test', '');
      const reply = (status: number, json: unknown) => ({ ok: status < 300, status, text: async () => JSON.stringify(json) });
      if (path === '/instance/create') {
        return createStatus === 201
          ? reply(201, { instance: { instanceName: 'd360-a' }, qrcode: { base64: 'data:image/png;base64,QR', pairingCode: 'ABCD1234' } })
          : reply(403, { status: 403, error: 'Forbidden', response: { message: ['This name "d360-a" is already in use.'] } });
      }
      if (path === '/instance/connect/d360-a') return reply(200, { base64: 'data:image/png;base64,QR2', pairingCode: null, count: 2 });
      if (path === '/instance/connectionState/d360-a') return reply(200, { instance: { instanceName: 'd360-a', state: 'open' } });
      if (path === '/instance/fetchInstances?instanceName=d360-a') return reply(200, [{ ownerJid: '5511999990000@s.whatsapp.net' }]);
      if (path === '/message/sendText/d360-a') return reply(201, { key: { id: 'm1' } });
      return reply(404, { message: 'not found' });
    };
    const p = new EvolutionProvider('https://wa.test/', 'chave', fetchImpl);
    expect(await p.connect('d360-a')).toEqual({ state: 'connecting', qr: 'data:image/png;base64,QR', pairingCode: 'ABCD1234' });
    expect(calls[0]).toMatchObject({ headers: { apikey: 'chave' }, body: { instanceName: 'd360-a', qrcode: true, integration: 'WHATSAPP-BAILEYS' } });
    createStatus = 403;
    expect(await p.connect('d360-a')).toEqual({ state: 'connecting', qr: 'data:image/png;base64,QR2', pairingCode: undefined });
    expect(await p.state('d360-a')).toBe('open');
    expect(await p.state('outra')).toBeNull();
    expect(await p.ownerPhone('d360-a')).toBe('5511999990000');
    await p.sendText('d360-a', '5511988887777', 'oi');
    expect(calls.at(-1)).toMatchObject({ method: 'POST', body: { number: '5511988887777', text: 'oi' } });
  });
  it('envia o informe em PNG ao destinatário informado e rejeita instância inexistente', async () => {
    const fetchImpl = jest.fn<ReturnType<FetchLike>, Parameters<FetchLike>>()
      .mockResolvedValueOnce({ ok: true, status: 201, text: async () => '{}' })
      .mockResolvedValueOnce({ ok: false, status: 404, text: async () => '{}' });
    const provider = new EvolutionProvider('https://wa.test', 'chave', fetchImpl);
    const png = Buffer.from([137, 80, 78, 71]);
    await provider.sendImage('d360-a', '5565999990000', png, 'Informe diário');
    const [url, request] = fetchImpl.mock.calls[0];
    expect(url).toBe('https://wa.test/message/sendMedia/d360-a');
    expect(JSON.parse(request.body!)).toMatchObject({
      number: '5565999990000', mediatype: 'image', mimetype: 'image/png',
      media: png.toString('base64'), caption: 'Informe diário',
    });
    await expect(provider.sendImage('inexistente', '5565999990000', png, 'Informe diário')).rejects.toMatchObject({ status: 404 });
  });

  it('servidor de WhatsApp travado: a chamada desiste no tempo limite e vira erro que pode tentar de novo', async () => {
    const fetchImpl = jest.fn<ReturnType<FetchLike>, Parameters<FetchLike>>((_url, init) => new Promise((_ok, fail) => {
      init.signal?.addEventListener('abort', () => fail(init.signal?.reason));
    }));
    expect(EVOLUTION_TIMEOUT_MS).toBe(20_000);
    const provider = new EvolutionProvider('https://wa.test', 'chave', fetchImpl, 30);
    await expect(provider.sendText('d360-a', '5565999990000', 'oi')).rejects.toMatchObject({ status: 503 });
    expect(fetchImpl.mock.calls[0][1].signal).toBeInstanceOf(AbortSignal);
  });

  it('erro do servidor de WhatsApp mostra o motivo real, sem "[object Object]"', async () => {
    const reply = (status: number, json: unknown) => new EvolutionProvider('https://wa.test', 'chave', async () => ({ ok: false, status, text: async () => JSON.stringify(json) }));
    const send = (p: EvolutionProvider) => p.sendText('d360-a', '5565999990000', 'oi');
    await expect(send(reply(400, { response: { message: [{ jid: '5565999990000@s.whatsapp.net', exists: false, number: '5565999990000' }] } })))
      .rejects.toThrow('Servidor de WhatsApp: este número não tem WhatsApp.');
    await expect(send(reply(400, { response: { message: ['texto', { code: 7 }] } }))).rejects.toThrow('Servidor de WhatsApp: texto {"code":7}');
    await expect(send(reply(500, {}))).rejects.toThrow('Servidor de WhatsApp: 500');
  });
});
