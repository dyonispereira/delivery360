import { parseWhatsappAdCode, whatsappAdLink, whatsappAdMessage } from '@delivery360/shared';

describe('Link de anúncio para o WhatsApp', () => {
  it('gera o wa.me com o marcador da campanha e o robô lê o mesmo código', () => {
    const link = whatsappAdLink('55 (65) 99999-0000', 'pizza-sexta');
    expect(link).toBe(`https://wa.me/5565999990000?text=${encodeURIComponent('Olá! Quero ver o cardápio. [R360:pizza-sexta]')}`);
    const text = decodeURIComponent(new URL(link).searchParams.get('text')!);
    expect(parseWhatsappAdCode(text)).toBe('pizza-sexta');
  });

  it('sem telefone da loja não gera link', () => {
    expect(whatsappAdLink(null, 'pizza-sexta')).toBe('');
  });

  it('ignora mensagem sem marcador ou com marcador fora do fim', () => {
    expect(parseWhatsappAdCode('Oi, quero pizza')).toBeUndefined();
    expect(parseWhatsappAdCode('[R360:pizza] quero pedir')).toBeUndefined();
    expect(parseWhatsappAdCode(`${whatsappAdMessage('combo-2')}  `)).toBe('combo-2');
  });
});
