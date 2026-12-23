/**
 * Conferência das variáveis de ambiente na hora de ligar a API.
 * Nenhuma senha ou chave fica no código: tudo vem do ambiente (Render > Environment, ou .env local).
 * Em produção (NODE_ENV=production) a API se recusa a subir com segredo faltando, fraco ou de exemplo.
 * Fora de produção, os mesmos problemas viram só aviso, para não travar o desenvolvimento.
 */

/** Valores de exemplo que nunca podem ir para produção. */
const PLACEHOLDERS = ['troque-esta-chave-em-producao', 'troque-por-uma-senha-longa', 'ci-secret', 'changeme', 'secret'];
/** Tamanho mínimo de um segredo (32 caracteres = chave forte gerada pelo Render ou por `openssl rand -base64 48`). */
export const MIN_SECRET_LENGTH = 32;

export type EnvCheck = { errors: string[]; warnings: string[] };
type Env = Record<string, string | undefined>;

export const isProduction = (env: Env = process.env) => env.NODE_ENV === 'production';

function weak(value: string | undefined) {
  if (!value) return 'não foi definida';
  if (PLACEHOLDERS.includes(value.trim().toLowerCase())) return 'ainda está com o valor de exemplo';
  if (value.length < MIN_SECRET_LENGTH) return `é curta demais (mínimo ${MIN_SECRET_LENGTH} caracteres)`;
  return null;
}

/** Regra pura: lista o que está errado no ambiente. */
export function checkEnv(env: Env = process.env): EnvCheck {
  const prod = isProduction(env);
  const errors: string[] = [];
  const warnings: string[] = [];
  const problem = (msg: string) => (prod ? errors : warnings).push(msg);

  // Sem estes a API não funciona em nenhum ambiente.
  if (!env.DATABASE_URL) errors.push('DATABASE_URL não foi definida (endereço do banco).');
  if (!env.JWT_SECRET) errors.push('JWT_SECRET não foi definida (chave que assina o login).');
  else {
    const w = weak(env.JWT_SECRET);
    if (w) problem(`JWT_SECRET ${w}.`);
  }

  // Chave que cifra as chaves do Asaas no banco. Sem ela usa JWT_SECRET (funciona, mas mistura duas funções).
  if (!env.PAYMENTS_SECRET) warnings.push('PAYMENTS_SECRET não foi definida: as chaves do Asaas serão cifradas com JWT_SECRET.');
  else {
    const w = weak(env.PAYMENTS_SECRET);
    if (w) problem(`PAYMENTS_SECRET ${w}.`);
  }

  // Carteira da Restora360 no Asaas que recebe a comissão (split). Sem ela, nenhuma comissão é cobrada.
  const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  for (const name of ['ASAAS_PLATFORM_WALLET_ID', 'ASAAS_PLATFORM_WALLET_ID_SANDBOX'] as const) {
    const v = env[name]?.trim();
    if (v && !UUID_RE.test(v)) problem(`${name} não parece um walletId do Asaas (formato xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx).`);
  }
  // Asaas da própria Restora360: emite a fatura mensal da comissão das vendas fora do Asaas.
  if (env.ASAAS_PLATFORM_API_KEY && !env.ASAAS_PLATFORM_WEBHOOK_TOKEN) {
    warnings.push('ASAAS_PLATFORM_API_KEY sem ASAAS_PLATFORM_WEBHOOK_TOKEN: a baixa das faturas só acontece pelo botão "Atualizar pagamentos".');
  }
  if (env.ASAAS_PLATFORM_WEBHOOK_TOKEN) {
    const w = weak(env.ASAAS_PLATFORM_WEBHOOK_TOKEN);
    if (w) problem(`ASAAS_PLATFORM_WEBHOOK_TOKEN ${w}.`);
  }
  if (!!env.MERCADOPAGO_CLIENT_ID?.trim() !== !!env.MERCADOPAGO_CLIENT_SECRET?.trim()) {
    warnings.push('MERCADOPAGO_CLIENT_ID e MERCADOPAGO_CLIENT_SECRET andam juntas: sem uma delas a loja não conecta o Mercado Pago.');
  }
  if (!!env.GOOGLE_CLIENT_ID?.trim() !== !!env.GOOGLE_CLIENT_SECRET?.trim()) {
    warnings.push('GOOGLE_CLIENT_ID e GOOGLE_CLIENT_SECRET andam juntas: sem uma delas o login pelo Google fica desligado.');
  }
  if (env.MERCADOPAGO_CLIENT_ID && !env.MERCADOPAGO_WEBHOOK_SECRET) warnings.push('MERCADOPAGO_WEBHOOK_SECRET não foi definida: a assinatura dos avisos do Mercado Pago não será conferida.');
  if (prod && !env.RESEND_API_KEY?.trim()) warnings.push('RESEND_API_KEY não foi definida: o PDF do contrato ficará disponível para download e o envio por e-mail ficará pendente.');
  if (prod && !env.ASAAS_PLATFORM_WALLET_ID) warnings.push('ASAAS_PLATFORM_WALLET_ID não foi definida: a comissão da Restora360 não será cobrada nas vendas online.');

  if (env.WHATSAPP_API_URL && !env.WHATSAPP_API_KEY) problem('WHATSAPP_API_URL foi definida sem WHATSAPP_API_KEY.');
  if (env.WHATSAPP_PILOT_WEBHOOK_TOKEN) {
    const w = weak(env.WHATSAPP_PILOT_WEBHOOK_TOKEN);
    if (w) problem(`WHATSAPP_PILOT_WEBHOOK_TOKEN ${w}.`);
  }
  if (env.IFOOD_WEBHOOK_SECRET) {
    const w = weak(env.IFOOD_WEBHOOK_SECRET);
    if (w) problem(`IFOOD_WEBHOOK_SECRET ${w}.`);
  }

  // Atrás do Render, TRUST_PROXY=true sozinho deixa o cliente escolher o próprio IP (X-Forwarded-For) e furar o limite de tentativas.
  if (prod && env.TRUST_PROXY === 'true' && !env.CLIENT_IP_HEADER?.trim()) {
    warnings.push('TRUST_PROXY=true sem CLIENT_IP_HEADER: o limite de tentativas por IP pode ser burlado. Use CLIENT_IP_HEADER=cf-connecting-ip,true-client-ip no Render.');
  }

  if (prod) {
    // Simuladores abrem atalhos (ex.: marcar um pedido como pago sem pagar). Nunca em produção.
    if (env.PAYMENTS_FAKE_ENABLED === 'true') errors.push('PAYMENTS_FAKE_ENABLED=true em produção: qualquer pessoa poderia marcar pedido como pago.');
    if (env.WHATSAPP_FAKE_ENABLED === 'true') errors.push('WHATSAPP_FAKE_ENABLED=true em produção.');
    if (!env.CORS_ORIGIN) errors.push('CORS_ORIGIN não foi definida (endereço do site que pode chamar a API).');
    else if (env.CORS_ORIGIN.split(',').some((o) => o.trim() === '*')) errors.push('CORS_ORIGIN não pode ser "*" em produção.');
  }
  return { errors, warnings };
}

/** Roda na inicialização: avisa no log e, se houver erro, para a API antes de abrir a porta. */
export function assertEnv(env: Env = process.env, log: Pick<Console, 'warn' | 'error'> = console) {
  const { errors, warnings } = checkEnv(env);
  for (const w of warnings) log.warn(`[configuração] Atenção: ${w}`);
  if (errors.length) {
    for (const e of errors) log.error(`[configuração] Erro: ${e}`);
    throw new Error('Configuração insegura ou incompleta. Corrija as variáveis de ambiente acima (veja SEGURANCA.md).');
  }
}

/**
 * Senha de usuário criado pelo seed (admin, lojas de demonstração).
 * Em desenvolvimento e testes usa a senha padrão conhecida; em produção a variável é obrigatória.
 */
export function seedPassword(name: string, devDefault: string, env: Env = process.env) {
  const value = env[name];
  if (value) {
    if (isProduction(env) && value.length < 12) throw new Error(`${name} precisa ter pelo menos 12 caracteres em produção.`);
    return value;
  }
  if (isProduction(env)) throw new Error(`Defina ${name} (em produção não existe senha padrão).`);
  return devDefault;
}
