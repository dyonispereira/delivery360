import { CHAT_MAX_LENGTH, chatOpen, chatWhatsappText, cleanChatText, nearAddress, shouldNotifyCustomer } from '@delivery360/shared';

describe('chat da entrega (regra pura)', () => {
  it('só abre com o pedido a caminho', () => {
    expect(chatOpen('OUT_FOR_DELIVERY')).toBe(true);
    for (const s of ['READY', 'COMPLETED', 'CANCELLED', 'IN_PREPARATION']) expect(chatOpen(s)).toBe(false);
  });

  it('limpa o texto e corta no limite', () => {
    expect(cleanChatText('  Oi,   tudo   bem?  ')).toBe('Oi, tudo bem?');
    expect(cleanChatText('   ')).toBeNull();
    expect(cleanChatText(42)).toBeNull();
    expect(cleanChatText('a\n\n\n\nb')).toBe('a\n\nb');
    expect(cleanChatText('x'.repeat(500))).toHaveLength(CHAT_MAX_LENGTH);
  });

  it('na porta só com GPS recente e a até 200 m', () => {
    const now = new Date('2026-12-17T20:00:00Z');
    const dest = { lat: -15.6467, lng: -56.1324 };
    expect(nearAddress({ lat: -15.6471, lng: -56.1324, at: '2026-12-17T19:59:30Z' }, dest, now)).toEqual({ near: true, meters: 44 });
    expect(nearAddress({ lat: -15.65, lng: -56.1324, at: '2026-12-17T19:59:30Z' }, dest, now)?.near).toBe(false);
    // Sinal velho (5 min) ou sem o ponto do cliente: sem destaque.
    expect(nearAddress({ lat: -15.6471, lng: -56.1324, at: '2026-12-17T19:55:00Z' }, dest, now)).toBeNull();
    expect(nearAddress({ lat: -15.6471, lng: -56.1324, at: now }, { lat: null, lng: null }, now)).toBeNull();
  });

  it('aviso no WhatsApp: primeira mensagem e depois a cada 3 min', () => {
    const now = new Date('2026-12-17T20:00:00Z');
    expect(shouldNotifyCustomer(null, now)).toBe(true);
    expect(shouldNotifyCustomer('2026-12-17T19:58:30Z', now)).toBe(false);
    expect(shouldNotifyCustomer('2026-12-17T19:57:00Z', now)).toBe(true);
    const text = chatWhatsappText({ courierName: 'Jorge Silva', storeName: 'Fornalha', orderNumber: 52, text: 'Cheguei!', url: 'https://x/pedido/abc' });
    expect(text).toContain('*Jorge*, motoboy da Fornalha');
    expect(text).toContain('#52');
    expect(text).toContain('https://x/pedido/abc');
  });
});
