import { randomInt } from 'node:crypto';
import { accessKey, consultUrl, qrCodeUrl } from './nfce';
import { FocusNfceProvider } from './focus-nfe';

export interface EmitRequest {
  ref: string;
  environment: 'HOMOLOGACAO' | 'PRODUCAO';
  uf: string;
  cnpj: string;
  series: number;
  number: number;
  issuedAt: Date;
  cscId: string;
  csc: string;
  body: Record<string, unknown>;
}

export interface EmitResult {
  status: 'AUTHORIZED' | 'REJECTED' | 'PROCESSING' | 'CANCELLED';
  accessKey?: string;
  protocol?: string;
  qrCodeUrl?: string;
  consultUrl?: string;
  danfeUrl?: string;
  message?: string;
  authorizedAt?: Date;
}

/**
 * Emissor de NFC-e (o serviço que assina com o certificado A1 e fala com a SEFAZ).
 * Para ligar um emissor real (Focus NFe, Nuvem Fiscal, PlugNotas...) basta outra classe com esta interface.
 */
export interface NfceProvider {
  readonly name: string;
  emit(req: EmitRequest): Promise<EmitResult>;
  /** Situação de uma nota já mandada (null = o emissor não conhece essa referência). */
  consult(ref: string): Promise<EmitResult | null>;
  cancel(req: { ref: string; accessKey: string; reason: string }): Promise<{ ok: boolean; protocol?: string; message?: string }>;
}

/**
 * Emissor simulado: autoriza na hora, com chave de acesso e QR Code no formato oficial, mas sem mandar nada à SEFAZ.
 * Serve para o restaurante testar o PDV e o cupom antes de contratar o emissor.
 */
export class SimulatedNfceProvider implements NfceProvider {
  readonly name = 'simulado';

  async emit(req: EmitRequest): Promise<EmitResult> {
    const key = accessKey({ uf: req.uf, issuedAt: req.issuedAt, cnpj: req.cnpj, series: req.series, number: req.number, code: randomInt(1, 99_999_999) });
    return {
      status: 'AUTHORIZED',
      accessKey: key,
      protocol: `${key.slice(0, 2)}${Date.now().toString().slice(-13)}`,
      qrCodeUrl: qrCodeUrl({ key, environment: req.environment, cscId: req.cscId, csc: req.csc || 'SIMULADO', uf: req.uf }),
      consultUrl: consultUrl(req.uf, req.environment),
      message: 'Autorizado o uso da NFC-e (simulado, sem envio à SEFAZ)',
      authorizedAt: new Date(),
    };
  }

  async consult() {
    return null;
  }

  async cancel() {
    return { ok: true, protocol: `CANC${Date.now().toString().slice(-11)}`, message: 'Cancelamento homologado (simulado)' };
  }
}

export const PROVIDERS = ['simulado', 'focus'] as const;
export type ProviderName = (typeof PROVIDERS)[number];

/**
 * Lojas que podem emitir em PRODUÇÃO com o token geral (variável FOCUS_NFE_SHARED_TENANTS, ids separados por vírgula).
 * O token geral é de uma empresa da conta GestorPec: liberar para qualquer loja permitiria emitir nota real
 * no CNPJ e com o certificado dessa empresa.
 */
export function sharedProdTenants(): Set<string> {
  return new Set((process.env.FOCUS_NFE_SHARED_TENANTS ?? '').split(',').map((s) => s.trim()).filter(Boolean));
}

/**
 * Token geral da Focus NFe por ambiente (conta GestorPec), usado quando a loja não tem token próprio.
 * Homologação (sem valor fiscal) vale para todas; produção só para as lojas de FOCUS_NFE_SHARED_TENANTS.
 */
export function focusEnvToken(environment: 'HOMOLOGACAO' | 'PRODUCAO', tenantId: string) {
  if (environment === 'PRODUCAO' && !sharedProdTenants().has(tenantId)) return null;
  const v = environment === 'PRODUCAO' ? process.env.FOCUS_NFE_TOKEN_PROD : process.env.FOCUS_NFE_TOKEN_HOMOLOG;
  return v?.trim() || null;
}

export function providerFor(name: string, ctx: { environment: 'HOMOLOGACAO' | 'PRODUCAO'; tenantId: string; token?: string | null }): NfceProvider {
  switch (name) {
    case 'focus': {
      const token = ctx.token || focusEnvToken(ctx.environment, ctx.tenantId);
      if (!token) throw new Error('Falta o token da Focus NFe para este ambiente.');
      return new FocusNfceProvider({ token, environment: ctx.environment });
    }
    case 'simulado':
    default:
      return new SimulatedNfceProvider();
  }
}
