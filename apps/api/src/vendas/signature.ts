/**
 * Assinatura digital dos contratos do portal de vendas.
 * Fornecedor escolhido pelo Dyonis: Autentique (API GraphQL). Fica atrás de uma interface
 * para dar para trocar de fornecedor sem mexer no fluxo; o modo simulado serve para testes e demonstração.
 */
import { randomUUID } from 'node:crypto';
import type { FetchLike } from '../payments/asaas.client';

export type SignatureStatus = 'PENDING' | 'SIGNED' | 'REFUSED';

export interface SignatureRequest {
  title: string;
  pdf: Buffer;
  signer: { name: string; email?: string | null; phone?: string | null };
}

export interface SignatureSent {
  externalId: string;
  /** Quem assina dentro do documento (para achar a assinatura certa depois). */
  signerRef: string | null;
  signUrl: string | null;
}

export interface SignatureProvider {
  readonly name: 'autentique' | 'fake';
  send(req: SignatureRequest): Promise<SignatureSent>;
  status(externalId: string, signerRef: string | null): Promise<SignatureStatus>;
}

export class SignatureError extends Error {
  constructor(message: string, readonly status = 502) {
    super(message);
  }
}

export const AUTENTIQUE_URL = 'https://api.autentique.com.br/v2/graphql';

interface AutentiqueSignature {
  public_id: string;
  name?: string | null;
  email?: string | null;
  action?: { name?: string | null } | null;
  link?: { short_link?: string | null } | null;
  signed?: { created_at?: string | null } | null;
  rejected?: { created_at?: string | null } | null;
}

const CREATE = `mutation CreateDocument($document: DocumentInput!, $signers: [SignerInput!]!, $file: Upload!) {
  createDocument(sandbox: SANDBOX, document: $document, signers: $signers, file: $file) {
    id
    signatures { public_id name email action { name } link { short_link } }
  }
}`;

const STATUS = `query Document($id: UUID!) {
  document(id: $id) {
    id
    signatures { public_id name email action { name } signed { created_at } rejected { created_at } }
  }
}`;

/** Telefone para o padrão +55DDDNUMERO (a Autentique manda o link pelo WhatsApp). */
export function e164(phone: string | null | undefined) {
  const d = (phone ?? '').replace(/\D/g, '');
  if (!d) return null;
  return d.startsWith('55') && d.length >= 12 ? `+${d}` : `+55${d}`;
}

/** Situação do contrato a partir das assinaturas do nosso signatário (ou de todos que precisam assinar). */
export function autentiqueStatus(signatures: AutentiqueSignature[], signerRef: string | null): SignatureStatus {
  const mine = signerRef ? signatures.filter((s) => s.public_id === signerRef) : signatures.filter((s) => s.action?.name === 'SIGN');
  if (mine.length === 0) return 'PENDING';
  if (mine.some((s) => s.rejected?.created_at)) return 'REFUSED';
  return mine.every((s) => s.signed?.created_at) ? 'SIGNED' : 'PENDING';
}

export class AutentiqueSigner implements SignatureProvider {
  readonly name = 'autentique' as const;

  constructor(
    private readonly token: string,
    private readonly sandbox: boolean,
    private readonly fetchImpl: FetchLike = fetch as unknown as FetchLike,
    /** Só nos testes: o envio de arquivo usa FormData (multipart). */
    private readonly formFetch: (url: string, init: { method: string; headers: Record<string, string>; body: FormData }) => Promise<{ ok: boolean; status: number; text(): Promise<string> }> =
      fetch as never,
  ) {}

  private parse(status: number, ok: boolean, text: string) {
    if (status === 401 || status === 403) throw new SignatureError('Token da Autentique inválido.', 401);
    let json: { data?: Record<string, unknown>; errors?: { message?: string }[] };
    try {
      json = text ? JSON.parse(text) : {};
    } catch {
      throw new SignatureError('A Autentique não retornou uma resposta válida.');
    }
    if (!ok || json.errors?.length) {
      throw new SignatureError(json.errors?.map((e) => e.message).filter(Boolean).join(' ') || `Erro da Autentique (${status}).`);
    }
    return json.data ?? {};
  }

  async send(req: SignatureRequest): Promise<SignatureSent> {
    const phone = e164(req.signer.phone);
    const signer = req.signer.email
      ? { email: req.signer.email, action: 'SIGN' }
      : phone
        ? { name: req.signer.name, phone, delivery_method: 'DELIVERY_METHOD_WHATSAPP', action: 'SIGN' }
        : null;
    if (!signer) throw new SignatureError('Informe o e-mail ou o WhatsApp de quem vai assinar.', 400);

    const form = new FormData();
    form.append(
      'operations',
      JSON.stringify({
        query: CREATE.replace('SANDBOX', this.sandbox ? 'true' : 'false'),
        variables: { document: { name: req.title }, signers: [signer], file: null },
      }),
    );
    form.append('map', JSON.stringify({ file: ['variables.file'] }));
    form.append('file', new Blob([new Uint8Array(req.pdf)], { type: 'application/pdf' }), 'contrato.pdf');

    let res;
    try {
      res = await this.formFetch(AUTENTIQUE_URL, { method: 'POST', headers: { Authorization: `Bearer ${this.token}` }, body: form });
    } catch {
      throw new SignatureError('Não foi possível falar com a Autentique agora. Tente de novo em instantes.', 503);
    }
    const data = this.parse(res.status, res.ok, await res.text()) as { createDocument?: { id: string; signatures: AutentiqueSignature[] } };
    const doc = data.createDocument;
    if (!doc?.id) throw new SignatureError('A Autentique não devolveu o documento.');
    const email = req.signer.email?.toLowerCase();
    const sig =
      doc.signatures.find((s) => email && s.email?.toLowerCase() === email) ??
      doc.signatures.find((s) => s.action?.name === 'SIGN' && s.link?.short_link) ??
      null;
    return { externalId: doc.id, signerRef: sig?.public_id ?? null, signUrl: sig?.link?.short_link ?? null };
  }

  async status(externalId: string, signerRef: string | null): Promise<SignatureStatus> {
    let res;
    try {
      res = await this.fetchImpl(AUTENTIQUE_URL, {
        method: 'POST',
        headers: { Authorization: `Bearer ${this.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ query: STATUS, variables: { id: externalId } }),
      });
    } catch {
      throw new SignatureError('Não foi possível falar com a Autentique agora.', 503);
    }
    const data = this.parse(res.status, res.ok, await res.text()) as { document?: { signatures: AutentiqueSignature[] } | null };
    if (!data.document) throw new SignatureError('Contrato não encontrado na Autentique.', 404);
    return autentiqueStatus(data.document.signatures, signerRef);
  }
}

/** Simulado: o link abre a página da proposta, que tem o botão "Assinar (simulado)". A situação fica no nosso banco. */
export class FakeSigner implements SignatureProvider {
  readonly name = 'fake' as const;
  constructor(private readonly signUrl: (externalId: string) => string | null = () => null) {}
  async send(): Promise<SignatureSent> {
    const externalId = `fake-${randomUUID()}`;
    return { externalId, signerRef: null, signUrl: this.signUrl(externalId) };
  }
  async status(): Promise<SignatureStatus> {
    return 'PENDING';
  }
}

/** Autentique se tiver o token; simulado só se SALES_FAKE_SIGNATURE=true (nunca em produção). */
export function signatureConfig(env: Record<string, string | undefined> = process.env) {
  const token = env.AUTENTIQUE_API_TOKEN?.trim();
  if (token) return { provider: 'autentique' as const, token, sandbox: env.AUTENTIQUE_SANDBOX === 'true' };
  if (env.SALES_FAKE_SIGNATURE === 'true' && env.NODE_ENV !== 'production') return { provider: 'fake' as const };
  return null;
}
