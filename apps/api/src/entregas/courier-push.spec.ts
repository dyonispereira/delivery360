import { createECDH } from 'node:crypto';
import { assignedPush, callPush, isPushEndpoint } from '@delivery360/shared';
import { pushKeys } from './courier-push.service';

describe('avisos no celular do motoboy', () => {
  it('só manda para os serviços de avisos dos navegadores', () => {
    for (const ok of ['https://fcm.googleapis.com/fcm/send/abc', 'https://updates.push.services.mozilla.com/wpush/v2/x', 'https://web.push.apple.com/Qx', 'https://wns2-bl2p.notify.windows.com/w/?token=1']) expect(isPushEndpoint(ok)).toBe(true);
    for (const bad of ['http://fcm.googleapis.com/x', 'https://localhost/x', 'https://169.254.169.254/x', 'https://fcm.googleapis.com.golpe.com/x', 'https://fcm.googleapis.com:8443/x', 'https://a:b@fcm.googleapis.com/x', 'https://golpepush.apple.com/x', 'texto']) expect(isPushEndpoint(bad)).toBe(false);
  });

  it('a chave é sempre a mesma para o mesmo segredo e forma um par válido', () => {
    const a = pushKeys('segredo-1');
    expect(pushKeys('segredo-1')).toEqual(a);
    expect(pushKeys('segredo-2').publicKey).not.toBe(a.publicKey);
    const ecdh = createECDH('prime256v1');
    ecdh.setPrivateKey(Buffer.from(a.privateKey, 'base64url'));
    expect(ecdh.getPublicKey('base64url')).toBe(a.publicKey);
    expect(Buffer.from(a.publicKey, 'base64url')).toHaveLength(65);
  });

  it('textos simples', () => {
    expect(callPush({ feeCents: 1000, neighborhoods: ['Centro', 'Centro', null, 'Cristo Rei'], seconds: 45 })).toMatchObject({
      title: expect.stringMatching(/^Nova corrida: R\$\s10,00$/), body: 'Centro, Cristo Rei. Toque para aceitar em até 45 segundos.', ttlSeconds: 45,
    });
    expect(callPush({ feeCents: 700, neighborhoods: [null], seconds: 90 }).body).toBe('Toque para aceitar em até 90 segundos.');
    expect(assignedPush('Lobão', [12])).toMatchObject({ title: 'Pedido novo para você', body: 'Lobão: pedido #12. Toque para ver.' });
    expect(assignedPush('Lobão', [12, 13]).title).toBe('2 pedidos para você');
  });
});
