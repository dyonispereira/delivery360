'use client';

const API_URL = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:3333';
const TOKEN_KEY = 'd360.token';
const TENANT_KEY = 'd360.tenant';
const DEVICE_KEY = 'd360.aparelho';

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

/** O servidor respondeu que não: nada foi gravado. Sem resposta ou com erro dele, pode ter sido. */
export const wasRefused = (e: unknown) => e instanceof ApiError && e.status >= 400 && e.status < 500;

function safeGet(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}
function safeSet(key: string, value: string | null) {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    /* navegador sem storage: sessão dura só até recarregar */
  }
}

export const session = {
  getToken: () => safeGet(TOKEN_KEY),
  setToken: (t: string | null) => safeSet(TOKEN_KEY, t),
  getTenantId: () => safeGet(TENANT_KEY),
  setTenantId: (id: string | null) => safeSet(TENANT_KEY, id),
  /** Chave de "não pedir o código neste aparelho". Fica depois de sair: só pula o código, nunca a senha. */
  getDevice: () => safeGet(DEVICE_KEY),
  setDevice: (t: string | null) => safeSet(DEVICE_KEY, t),
  clear: () => {
    safeSet(TOKEN_KEY, null);
    safeSet(TENANT_KEY, null);
  },
};

interface RequestOptions {
  method?: string;
  body?: unknown;
  /** Envia o restaurante atual no cabeçalho x-tenant-id. */
  tenant?: boolean | string;
  /** Cabeçalhos extras (ex.: x-customer-token do cliente que confirmou o WhatsApp). */
  headers?: Record<string, string>;
  /** Sem o login da equipe (telas públicas como a do motoboy): não manda o token nem desloga em 401. */
  anonymous?: boolean;
}

export async function api<T>(path: string, opts: RequestOptions = {}): Promise<T> {
  const headers: Record<string, string> = { ...(opts.headers ?? {}) };
  const token = opts.anonymous ? null : session.getToken();
  if (token) headers.Authorization = `Bearer ${token}`;
  if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
  if (opts.tenant) {
    const tenantId = typeof opts.tenant === 'string' ? opts.tenant : session.getTenantId();
    if (tenantId) headers['x-tenant-id'] = tenantId;
  }

  let res: Response;
  try {
    res = await fetch(`${API_URL}${path}`, {
      method: opts.method ?? 'GET',
      headers,
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
    });
  } catch {
    throw new ApiError(0, 'Não foi possível conectar ao servidor.');
  }

  let data: { message?: string | string[] } | null = null;
  try {
    const text = await res.text();
    data = text ? JSON.parse(text) : null;
  } catch {
    if (res.ok) throw new ApiError(res.status, 'O servidor retornou uma resposta inválida.');
    // Proxies podem devolver texto ou HTML. Preserve o status e trate o erro abaixo.
  }
  if (!res.ok) {
    const raw = data?.message;
    const message = Array.isArray(raw) ? raw.join(' ') : raw ||
      (res.status >= 500 ? 'O servidor não conseguiu responder. Verifique a operação antes de tentar de novo.' : 'Erro inesperado.');
    if (res.status === 401 && token) {
      session.clear();
      if (typeof window !== 'undefined' && !window.location.pathname.startsWith('/login')) {
        // O app do dono tem a própria tela de entrar.
        window.location.href = window.location.pathname.startsWith('/dono') ? '/dono/app' : '/login';
      }
    }
    throw new ApiError(res.status, message);
  }
  return data as T;
}

/** Baixa um arquivo da API com o login (ex.: cupom em PDF) e devolve um endereço local para abrir. */
/** Baixa um arquivo da API (PDF, imagem). Com `body`, faz POST com JSON. */
export async function apiBlobUrl(path: string, body?: unknown): Promise<string> {
  const headers: Record<string, string> = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const token = session.getToken();
  if (token) headers.Authorization = `Bearer ${token}`;
  const tenantId = session.getTenantId();
  if (tenantId) headers['x-tenant-id'] = tenantId;
  let res: Response;
  try {
    res = await fetch(`${API_URL}${path}`, body === undefined ? { headers } : { method: 'POST', headers, body: JSON.stringify(body) });
  } catch {
    throw new ApiError(0, 'Não foi possível conectar ao servidor.');
  }
  if (!res.ok) {
    const data = await res.json().catch(() => null);
    const msg = Array.isArray(data?.message) ? data.message.join(' ') : data?.message;
    throw new ApiError(res.status, msg || 'Não foi possível abrir o arquivo.');
  }
  return URL.createObjectURL(await res.blob());
}
