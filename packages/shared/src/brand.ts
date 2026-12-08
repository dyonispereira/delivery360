/**
 * Marca do produto. Mudou o nome comercial? Troque só aqui (e recompile o shared).
 * O repositório, os pacotes (@delivery360/...) e as variáveis de ambiente continuam com o nome antigo
 * de propósito: trocar isso quebraria o deploy sem o cliente ver diferença.
 */
export const BRAND_NAME = 'Restora360';
/** Empresa dona do produto. */
export const BRAND_COMPANY = 'GestorPec';
/** Assinatura do rodapé de cupons, recibos e relatórios. */
export const BRAND_SIGNATURE = `${BRAND_NAME} · uma solução ${BRAND_COMPANY}`;
