import type { EmitRequest, EmitResult, NfceProvider } from './nfce-provider';

/**
 * Emissor real de NFC-e: Focus NFe (API v2). A Focus assina com o certificado A1 da loja e manda para a SEFAZ.
 * - Cada loja (CNPJ) é cadastrada no painel da Focus com certificado e CSC; a Focus dá um token por ambiente.
 * - Autenticação: token como usuário do HTTP Basic, senha vazia.
 * - A NFC-e é síncrona: a resposta já diz se foi autorizada ou recusada.
 * - A referência (ref) é nossa: mandar de novo a mesma ref não gera nota em dobro.
 */

export const FOCUS_URLS = {
  HOMOLOGACAO: 'https://homologacao.focusnfe.com.br',
  PRODUCAO: 'https://api.focusnfe.com.br',
} as const;

/** Endereço da API (dá para trocar por variável de ambiente, usado nos testes com um servidor falso). */
export function focusBaseUrl(environment: 'HOMOLOGACAO' | 'PRODUCAO', env: Record<string, string | undefined> = process.env) {
  const custom = environment === 'PRODUCAO' ? env.FOCUS_NFE_URL_PROD : env.FOCUS_NFE_URL_HOMOLOG;
  return (custom?.trim() || FOCUS_URLS[environment]).replace(/\/+$/, '');
}

/** Resposta da Focus para uma NFC-e (só os campos que usamos). */
export interface FocusNfceResponse {
  status?: string;
  status_sefaz?: string;
  mensagem_sefaz?: string;
  chave_nfe?: string;
  numero?: string | number;
  serie?: string | number;
  protocolo?: string;
  qrcode_url?: string;
  url_consulta_nf?: string;
  caminho_danfe?: string;
  codigo?: string;
  mensagem?: string;
  erros?: { codigo?: string; mensagem?: string; campo?: string }[];
}

/** Data no fuso de Brasília com o deslocamento (a SEFAZ recusa data "no futuro" em UTC). */
export function brasiliaIso(d: Date) {
  const local = new Date(d.getTime() - 3 * 3600_000);
  return `${local.toISOString().slice(0, 19)}-03:00`;
}

/** Corpo da Focus a partir do nosso (o nosso já usa os nomes da Focus; aqui só completamos e ajustamos). */
export function focusBody(body: Record<string, unknown>, issuedAt: Date) {
  const items = (body.items as Record<string, unknown>[] | undefined) ?? [];
  return {
    ...body,
    data_emissao: brasiliaIso(issuedAt),
    consumidor_final: 1,
    finalidade_emissao: 1,
    items: items.map((it) => ({
      ...it,
      unidade_tributavel: it.unidade_comercial,
      quantidade_tributavel: it.quantidade_comercial,
      valor_unitario_tributavel: it.valor_unitario_comercial,
    })),
  };
}

/** Converte o texto da Focus para a situação da nota no nosso sistema. */
export function mapFocus(r: FocusNfceResponse, baseUrl: string): EmitResult {
  const abs = (path?: string) => (!path ? undefined : /^https?:\/\//.test(path) ? path : `${baseUrl}${path.startsWith('/') ? '' : '/'}${path}`);
  const sefaz = [r.status_sefaz, r.mensagem_sefaz].filter(Boolean).join(' - ');
  const errs = r.erros?.map((e) => e.mensagem).filter(Boolean).join('; ');
  const message = sefaz || errs || r.mensagem || undefined;
  switch (r.status) {
    case 'autorizado':
      return {
        status: 'AUTHORIZED',
        accessKey: r.chave_nfe?.replace(/\D/g, '') || undefined,
        protocol: r.protocolo || undefined,
        qrCodeUrl: r.qrcode_url || undefined,
        consultUrl: r.url_consulta_nf || undefined,
        danfeUrl: abs(r.caminho_danfe),
        message,
        authorizedAt: new Date(),
      };
    case 'cancelado':
      return { status: 'CANCELLED', accessKey: r.chave_nfe?.replace(/\D/g, '') || undefined, protocol: r.protocolo || undefined, message };
    case 'processando_autorizacao':
      return { status: 'PROCESSING', message: message ?? 'A SEFAZ ainda está processando a nota.' };
    case 'erro_autorizacao':
    case 'denegado':
    default:
      return { status: 'REJECTED', message: message ?? `Nota recusada (${r.status ?? 'sem resposta'}).` };
  }
}

export class FocusError extends Error {
  constructor(
    message: string,
    readonly httpStatus: number,
    readonly code?: string,
  ) {
    super(message);
  }
}

type Fetch = typeof fetch;

export class FocusNfceProvider implements NfceProvider {
  readonly name = 'focus';
  private readonly baseUrl: string;
  private readonly auth: string;

  constructor(
    private readonly opts: { token: string; environment: 'HOMOLOGACAO' | 'PRODUCAO'; baseUrl?: string; fetch?: Fetch; timeoutMs?: number },
  ) {
    this.baseUrl = opts.baseUrl ?? focusBaseUrl(opts.environment);
    this.auth = `Basic ${Buffer.from(`${opts.token}:`).toString('base64')}`;
  }

  private async call(method: 'GET' | 'POST' | 'DELETE', path: string, body?: unknown) {
    const f = this.opts.fetch ?? fetch;
    const res = await f(`${this.baseUrl}${path}`, {
      method,
      headers: { Authorization: this.auth, 'Content-Type': 'application/json', Accept: 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(this.opts.timeoutMs ?? 30_000),
    });
    const text = await res.text();
    let json: FocusNfceResponse = {};
    try {
      json = text ? (JSON.parse(text) as FocusNfceResponse) : {};
    } catch {
      json = { mensagem: text.slice(0, 300) };
    }
    return { status: res.status, json };
  }

  /** Erro de acesso ou fora do ar: vira exceção (a nota fica "processando" e o caixa tenta de novo). */
  private guard(status: number, json: FocusNfceResponse) {
    if (status === 401 || status === 403) {
      throw new FocusError('A Focus NFe recusou o token. Confira o token da loja (Dados fiscais) ou o cadastro da empresa na Focus.', status, json.codigo);
    }
    if (status >= 500 || status === 429) throw new FocusError(`A Focus NFe está fora do ar agora (${status}). Tente de novo em instantes.`, status, json.codigo);
  }

  async emit(req: EmitRequest): Promise<EmitResult> {
    const ref = encodeURIComponent(req.ref);
    const { status, json } = await this.call('POST', `/v2/nfce?ref=${ref}`, focusBody(req.body, req.issuedAt));
    this.guard(status, json);
    if (status >= 400) {
      // Referência já usada (ex.: a resposta anterior se perdeu): pega a situação da nota que já existe.
      if (json.codigo === 'already_processed' || json.codigo === 'nfe_autorizada' || status === 409) {
        const prev = await this.consult(req.ref);
        if (prev) return prev;
      }
      const errs = json.erros?.map((e) => e.mensagem).filter(Boolean).join('; ');
      return { status: 'REJECTED', message: `Focus NFe: ${errs || json.mensagem || `erro ${status}`}` };
    }
    return mapFocus(json, this.baseUrl);
  }

  async consult(refRaw: string): Promise<EmitResult | null> {
    const { status, json } = await this.call('GET', `/v2/nfce/${encodeURIComponent(refRaw)}`);
    if (status === 404) return null;
    this.guard(status, json);
    if (status >= 400) throw new FocusError(`Focus NFe: ${json.mensagem ?? `erro ${status}`}`, status, json.codigo);
    return mapFocus(json, this.baseUrl);
  }

  async cancel(req: { ref: string; accessKey: string; reason: string }) {
    const { status, json } = await this.call('DELETE', `/v2/nfce/${encodeURIComponent(req.ref)}`, { justificativa: req.reason });
    this.guard(status, json);
    const message = [json.status_sefaz, json.mensagem_sefaz].filter(Boolean).join(' - ') || json.mensagem;
    if (status < 400 && json.status === 'cancelado') return { ok: true, protocol: json.protocolo, message: message || 'NFC-e cancelada na SEFAZ' };
    return { ok: false, message: `Focus NFe: ${message || `não cancelou (${json.status ?? status})`}` };
  }
}
