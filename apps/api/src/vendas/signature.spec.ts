import { AutentiqueSigner, autentiqueStatus, e164, signatureConfig } from './signature';

const reply = (body: unknown, status = 200) => ({ ok: status < 400, status, text: async () => JSON.stringify(body) });

describe('assinatura digital (Autentique)', () => {
  it('telefone no padrão +55', () => {
    expect(e164('(65) 99999-1234')).toBe('+5565999991234');
    expect(e164('5565999991234')).toBe('+5565999991234');
    expect(e164('')).toBeNull();
  });

  it('situação pelo signatário: assinado, recusado ou pendente', () => {
    const sigs = [
      { public_id: 'dono', action: { name: 'SIGN' }, signed: { created_at: '2026-11-30' } },
      { public_id: 'cli', action: { name: 'SIGN' }, signed: null },
    ];
    expect(autentiqueStatus(sigs, 'dono')).toBe('SIGNED');
    expect(autentiqueStatus(sigs, 'cli')).toBe('PENDING');
    expect(autentiqueStatus(sigs, null)).toBe('PENDING');
    expect(autentiqueStatus([{ public_id: 'cli', rejected: { created_at: 'x' } }], 'cli')).toBe('REFUSED');
  });

  it('envia o PDF (multipart) e pega o link do signatário pelo e-mail', async () => {
    const calls: { url: string; headers: Record<string, string>; body: FormData }[] = [];
    const signer = new AutentiqueSigner('tok', true, undefined, async (url, init) => {
      calls.push({ url, headers: init.headers, body: init.body });
      return reply({
        data: {
          createDocument: {
            id: 'doc1',
            signatures: [
              { public_id: 'eu', email: 'contato@gestorpec.com', action: null, link: null },
              { public_id: 'cli', email: 'Ana@Fornalha.com', action: { name: 'SIGN' }, link: { short_link: 'https://assina.ae/x' } },
            ],
          },
        },
      });
    });
    const sent = await signer.send({ title: 'Contrato', pdf: Buffer.from('%PDF'), signer: { name: 'Ana', email: 'ana@fornalha.com' } });
    expect(sent).toEqual({ externalId: 'doc1', signerRef: 'cli', signUrl: 'https://assina.ae/x' });
    expect(calls[0].headers.Authorization).toBe('Bearer tok');
    const ops = JSON.parse(String(calls[0].body.get('operations')));
    expect(ops.query).toContain('sandbox: true');
    expect(ops.variables.signers).toEqual([{ email: 'ana@fornalha.com', action: 'SIGN' }]);
    expect(calls[0].body.get('file')).toBeInstanceOf(Blob);
  });

  it('sem e-mail manda pelo WhatsApp; sem contato recusa', async () => {
    let ops: { variables: { signers: unknown[] } } | undefined;
    const signer = new AutentiqueSigner('tok', false, undefined, async (_u, init) => {
      ops = JSON.parse(String(init.body.get('operations')));
      return reply({ data: { createDocument: { id: 'd', signatures: [] } } });
    });
    await signer.send({ title: 'C', pdf: Buffer.from('x'), signer: { name: 'Ana', phone: '65 99999-1234' } });
    expect(ops!.variables.signers[0]).toEqual({ name: 'Ana', phone: '+5565999991234', delivery_method: 'DELIVERY_METHOD_WHATSAPP', action: 'SIGN' });
    await expect(signer.send({ title: 'C', pdf: Buffer.from('x'), signer: { name: 'Ana' } })).rejects.toThrow('e-mail ou o WhatsApp');
  });

  it('consulta a situação e traduz erro da API', async () => {
    const ok = new AutentiqueSigner('tok', false, async () =>
      reply({ data: { document: { signatures: [{ public_id: 'cli', action: { name: 'SIGN' }, signed: { created_at: 'x' } }] } } }),
    );
    expect(await ok.status('doc1', 'cli')).toBe('SIGNED');
    const bad = new AutentiqueSigner('tok', false, async () => reply({ errors: [{ message: 'documento inexistente' }] }));
    await expect(bad.status('x', null)).rejects.toThrow('documento inexistente');
    const unauth = new AutentiqueSigner('tok', false, async () => reply({}, 401));
    await expect(unauth.status('x', null)).rejects.toThrow('Token da Autentique');
  });

  it('simulado só fora de produção', () => {
    expect(signatureConfig({ SALES_FAKE_SIGNATURE: 'true' })?.provider).toBe('fake');
    expect(signatureConfig({ SALES_FAKE_SIGNATURE: 'true', NODE_ENV: 'production' })).toBeNull();
    expect(signatureConfig({ AUTENTIQUE_API_TOKEN: 't', AUTENTIQUE_SANDBOX: 'true' })).toEqual({ provider: 'autentique', token: 't', sandbox: true });
  });
});
