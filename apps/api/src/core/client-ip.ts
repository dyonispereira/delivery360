import { createParamDecorator, type ExecutionContext } from '@nestjs/common';
import { isIP } from 'node:net';

type Req = { headers: Record<string, string | string[] | undefined>; ip?: string; socket?: { remoteAddress?: string } };

let warned = false;

/**
 * IP real de quem chamou a API, usado no limite de tentativas (login, código do WhatsApp, cartão)
 * e no antifraude do Asaas.
 *
 * Por que não usar só o X-Forwarded-For: no Render, o proxy ACRESCENTA o IP real no fim da lista
 * e mantém o que o próprio cliente mandou no começo. Com TRUST_PROXY=true o Express pega o primeiro
 * da lista, que o cliente escolhe à vontade: bastava trocar esse cabeçalho a cada tentativa para
 * nunca cair no limite.
 *
 * CLIENT_IP_HEADER (ex.: "cf-connecting-ip,true-client-ip") diz qual cabeçalho a borda do Render
 * (Cloudflare) preenche com o IP real. A borda sobrescreve esses cabeçalhos, então o cliente não
 * consegue forjá-los. Sem a variável, vale o req.ip do Express (desenvolvimento e testes).
 */
export function clientIp(req: Req, env: Record<string, string | undefined> = process.env): string {
  const names = (env.CLIENT_IP_HEADER ?? '')
    .split(',')
    .map((n) => n.trim().toLowerCase())
    .filter(Boolean);
  for (const name of names) {
    const raw = req.headers[name];
    const value = (Array.isArray(raw) ? raw[0] : raw)?.split(',')[0]?.trim();
    if (value && isIP(value)) return value;
  }
  if (names.length && !warned) {
    warned = true;
    console.warn(`[ip] Nenhum dos cabeçalhos ${names.join(', ')} chegou na requisição; usando o IP do Express. Confira CLIENT_IP_HEADER.`);
  }
  return (req.ip ?? req.socket?.remoteAddress ?? '').replace(/^::ffff:/, '');
}

/** Parâmetro de rota com o IP real (troca o @Ip() do Nest, que confia no X-Forwarded-For). */
export const ClientIp = createParamDecorator((_: unknown, ctx: ExecutionContext): string => {
  return clientIp(ctx.switchToHttp().getRequest<Req>()) || '127.0.0.1';
});
