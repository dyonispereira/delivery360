import { createHash } from 'node:crypto';
import { publicWebUrl } from '../whatsapp/order-messages';

/**
 * Login pelo Google por redirecionamento (OAuth 2.0 com PKCE). A tela não carrega nenhum script do Google.
 * GOOGLE_CLIENT_ID e GOOGLE_CLIENT_SECRET vazios = o botão não aparece. Guia: docs/login-google.md.
 */
const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';

export interface GoogleProfile {
  sub: string;
  email: string;
  /** O Google responde por este e-mail (Gmail ou empresa no Google Workspace). Nos outros, o dono pode ter mudado. */
  trustedEmail: boolean;
}

const credentials = () => {
  const id = process.env.GOOGLE_CLIENT_ID?.trim();
  const secret = process.env.GOOGLE_CLIENT_SECRET?.trim();
  return id && secret ? { id, secret } : null;
};
export const googleEnabled = () => !!credentials();
/** Precisa ser igual ao "URI de redirecionamento autorizado" cadastrado no Google. */
export const googleRedirectUri = () => `${publicWebUrl() ?? 'http://localhost:3000'}/login/google`;
export const pkceChallenge = (verifier: string) => createHash('sha256').update(verifier).digest('base64url');

export function googleAuthUrl(state: string, challenge: string) {
  const params = new URLSearchParams({
    client_id: credentials()!.id,
    redirect_uri: googleRedirectUri(),
    response_type: 'code',
    scope: 'openid email',
    prompt: 'select_account',
    state,
    nonce: challenge,
    code_challenge: challenge,
    code_challenge_method: 'S256',
  });
  return `${AUTH_URL}?${params}`;
}

/** Confere o que veio no id_token. Ele chega direto do Google por HTTPS, então a origem já está garantida. */
export function readIdToken(idToken: string, clientId: string, nonce: string, now = Date.now()): GoogleProfile | null {
  let c: Record<string, unknown>;
  try {
    c = JSON.parse(Buffer.from(idToken.split('.')[1], 'base64url').toString('utf8'));
  } catch {
    return null;
  }
  const issuerOk = c.iss === 'https://accounts.google.com' || c.iss === 'accounts.google.com';
  if (!issuerOk || c.aud !== clientId || c.nonce !== nonce || !(Number(c.exp) * 1000 > now)) return null;
  if (typeof c.sub !== 'string' || !c.sub || typeof c.email !== 'string') return null;
  const email = c.email.trim().toLowerCase();
  return { sub: c.sub, email, trustedEmail: c.email_verified === true && (email.endsWith('@gmail.com') || !!c.hd) };
}

/** Troca o código que voltou do Google pelo perfil. Null = o Google recusou ou os dados não batem. */
export async function fetchGoogleProfile(code: string, verifier: string): Promise<GoogleProfile | null> {
  const { id, secret } = credentials()!;
  const res = await fetch(TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      code,
      client_id: id,
      client_secret: secret,
      redirect_uri: googleRedirectUri(),
      grant_type: 'authorization_code',
      code_verifier: verifier,
    }).toString(),
    signal: AbortSignal.timeout(10_000),
  }).catch(() => null);
  if (!res?.ok) return null;
  const data = (await res.json().catch(() => null)) as { id_token?: string } | null;
  return data?.id_token ? readIdToken(data.id_token, id, pkceChallenge(verifier)) : null;
}
