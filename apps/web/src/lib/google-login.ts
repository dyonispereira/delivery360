'use client';

import { api } from './api';

/**
 * Ida e volta do Google (/login/google). O segredo (`verifier`) fica só nesta aba: quem receber o endereço de volta
 * em outro navegador não consegue terminar o login.
 */
const KEY = 'd360.google';
const base64url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

/** Leva para o Google. `link` = pessoa já logada ligando o Google à conta. A promessa só termina em erro. */
export async function goToGoogle(purpose: 'login' | 'link'): Promise<never> {
  const verifier = base64url(crypto.getRandomValues(new Uint8Array(32)));
  const challenge = base64url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))));
  const { url } = await api<{ url: string }>(purpose === 'link' ? '/auth/google/link/start' : '/auth/google/start', { method: 'POST', anonymous: purpose === 'login', body: { challenge } });
  sessionStorage.setItem(KEY, JSON.stringify({ verifier, purpose }));
  window.location.assign(url);
  return new Promise<never>(() => undefined);
}

/** Lê a volta do Google uma vez só. Null = a pessoa cancelou, ou o endereço não veio de um pedido desta aba. */
export function readGoogleReturn() {
  const params = new URLSearchParams(window.location.search);
  const saved = sessionStorage.getItem(KEY);
  sessionStorage.removeItem(KEY);
  // Tira o código do endereço (histórico e botão voltar).
  window.history.replaceState(null, '', window.location.pathname);
  const code = params.get('code');
  const state = params.get('state');
  if (!code || !state || !saved) return null;
  const { verifier, purpose } = JSON.parse(saved) as { verifier: string; purpose: 'login' | 'link' };
  return { purpose, back: { code, state, verifier } };
}
