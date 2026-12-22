import { Injectable, Logger } from '@nestjs/common';
import { checkCompanyOwner, OWNER_UNKNOWN, type CompanyRecord, type OwnerCheck } from '@delivery360/shared';

/** Consultas públicas e gratuitas da base da Receita, no mesmo formato. Só o CNPJ sai daqui, nunca o CPF. */
const SOURCES = ['https://minhareceita.org/', 'https://brasilapi.com.br/api/cnpj/v1/'];
const TIMEOUT_MS = 5_000;
const CACHE_MS = 30 * 60_000;
const CACHE_MAX = 500;

/** Confere se o CPF do responsável é do dono do CNPJ. Consulta fora do ar nunca trava a venda. */
@Injectable()
export class CompanyLookupService {
  private readonly log = new Logger(CompanyLookupService.name);
  private readonly cache = new Map<string, { at: number; record: CompanyRecord }>();
  /** Troca nos testes (sem troca, o teste não sai para a internet). */
  fetchImpl: typeof fetch | null = process.env.NODE_ENV === 'test' ? null : fetch;

  async checkOwner(cnpj: string, cpf: string, responsibleName: string): Promise<OwnerCheck> {
    const record = await this.find(cnpj);
    return record ? checkCompanyOwner(record, cpf, responsibleName) : OWNER_UNKNOWN;
  }

  private async find(cnpj: string): Promise<CompanyRecord | null> {
    const hit = this.cache.get(cnpj);
    if (hit && Date.now() - hit.at < CACHE_MS) return hit.record;
    if (!this.fetchImpl) return null;
    for (const source of SOURCES) {
      try {
        const response = await this.fetchImpl(source + cnpj, {
          signal: AbortSignal.timeout(TIMEOUT_MS),
          headers: { accept: 'application/json', 'user-agent': 'Restora360/1.0' },
        });
        // 404 = empresa ainda fora da base (a cópia pública é atualizada de tempos em tempos).
        if (response.status === 404) return null;
        if (!response.ok) throw new Error(`resposta ${response.status}`);
        const record = (await response.json()) as CompanyRecord;
        if (typeof record?.razao_social !== 'string') throw new Error('resposta sem razão social');
        if (this.cache.size >= CACHE_MAX) this.cache.delete(this.cache.keys().next().value!);
        this.cache.set(cnpj, { at: Date.now(), record });
        return record;
      } catch (e) {
        this.log.warn(`Consulta de CNPJ falhou em ${new URL(source).host}: ${e instanceof Error ? e.message : e}`);
      }
    }
    return null;
  }
}
