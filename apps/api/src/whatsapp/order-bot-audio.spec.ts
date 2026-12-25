import { audioCostMicros, audioPrompt, isBotDone, isBotNo, isBotYes, parseBotAddress, parseBotOrder, spokenText } from '@delivery360/shared';
import { groqTranscriber } from './audio-transcriber';
import { EvolutionProvider } from './whatsapp.provider';

const say = (text: string, noSpeech = 0, confidence = -0.2) => spokenText([{ text, noSpeech, confidence }]);
const menu = ['X-Burger', 'Coca-Cola 350ml', 'Guaraná'].map((name, i) => ({ id: String(i), name, priceCents: 1000, optionGroups: [] }));

describe('Áudio no robô de pedidos', () => {
  it('texto falado vira pedido e endereço como se fosse escrito', () => {
    const order = parseBotOrder(say(' Oi, boa noite. Eu queria dois x-burger sem cebola e uma coca. Mais um guaraná, por favor.'), menu);
    expect(order.missing).toEqual([]);
    expect(order.items.map((i) => [i.quantity, i.productIds[0], i.notes])).toEqual([[2, '0', 'sem cebola'], [1, '1', null], [1, '2', null]]);
    expect(parseBotAddress(say('Rua das Flores, número 123. Bairro Centro.'))).toMatchObject({ street: 'Rua das Flores', number: '123', neighborhood: 'Centro' });
  });

  it('silêncio, barulho e frase inventada não viram pedido', () => {
    expect(say('Obrigado.', 0.9, -1.4)).toBe('');
    expect(say('Legendas pela comunidade Amara.org')).toBe('');
    expect(say(' ... ')).toBe('');
  });

  it('confirma com frase falada, mas nunca com outra palavra no meio', () => {
    for (const t of ['Sim', 'Sim, pode gerar o Pix', 'Isso mesmo, pode fechar, por favor', 'Tá certo', '1 sim']) expect(isBotYes(t)).toBe(true);
    for (const t of ['Sim, mas sem cebola', 'Não', 'Não pode', 'Pode tirar a coca', 'Sim, troca o endereço', '', 'por favor']) expect(isBotYes(t)).toBe(false);
    for (const t of ['Só isso mesmo, obrigado', 'É só isso', 'Não, só isso', 'Não, pode fechar', 'não']) expect(isBotDone(t)).toBe(true);
    for (const t of ['Não fecha', 'Só isso e uma coca', 'só uma coca', '']) expect(isBotDone(t)).toBe(false);
    expect(isBotNo('não')).toBe(true);
  });

  it('custo com mínimo de 10 segundos e lista do cardápio curta', () => {
    expect(audioCostMicros(3)).toBe(112);
    expect(audioCostMicros(60)).toBe(667);
    expect(audioPrompt(Array(200).fill('Pizza de Calabresa')).length).toBeLessThanOrEqual(401);
  });

  it('manda o áudio para a transcrição e lê os trechos', async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const fake = (async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return new Response(JSON.stringify({ duration: 4.2, segments: [{ text: ' Quero uma coca.', no_speech_prob: 0.01, avg_logprob: -0.1 }] }));
    }) as unknown as typeof fetch;
    const r = await groqTranscriber('chave', fake)({ data: Buffer.from('abc'), mimeType: 'audio/ogg; codecs=opus' }, 'Coca');
    expect(r).toEqual({ seconds: 4.2, segments: [{ text: ' Quero uma coca.', noSpeech: 0.01, confidence: -0.1 }] });
    const form = calls[0].init.body as FormData;
    expect((form.get('file') as File).name).toBe('audio.ogg');
    expect(form.get('language')).toBe('pt');
    const refused = groqTranscriber('chave', (async () => new Response('', { status: 429 })) as unknown as typeof fetch);
    await expect(refused({ data: Buffer.from('a'), mimeType: 'audio/ogg' }, '')).rejects.toThrow('429');
  });

  it('pede o áudio ao servidor de WhatsApp com a mensagem inteira (ele não guarda mensagens)', async () => {
    const calls: { url: string; body?: string }[] = [];
    const evo = new EvolutionProvider('http://evo', 'k', async (url, init) => {
      calls.push({ url, body: init.body });
      return { ok: true, status: 201, text: async () => JSON.stringify({ base64: Buffer.from('som').toString('base64'), mimetype: 'audio/ogg; codecs=opus' }) };
    });
    const message = { key: { id: 'a' }, message: { audioMessage: { seconds: 3, mediaKey: { 0: 1 } } } };
    const file = await evo.fetchAudio('loja', message);
    expect(file.data.toString()).toBe('som');
    expect(calls[0].url).toBe('http://evo/chat/getBase64FromMediaMessage/loja');
    expect(JSON.parse(calls[0].body!)).toEqual({ message, convertToMp4: false });
  });
});
