// Camada de rede. Replica o comportamento padrão do `requests` do Python:
// segue redirects apenas dentro de *.ufsc.br (as URLs *.paginas.ufsc.br respondem
// 301 http→https) e usa um User-Agent de browser (alguns sites da UFSC variam a
// resposta por UA).

import { isIP } from 'node:net';

const BROWSER_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';

// Sites da UFSC podem ser lentos a partir dos runners do GitHub (EUA) — timeout
// limitado a 60s com retry e backoff para absorver instabilidade transitória.
export const TIMEOUT_MS = 60_000;
const TENTATIVAS = 4;
export const MAX_REDIRECTS = 5;
export const MAX_HTML_BYTES = 2 * 1024 * 1024; // 2 MB
export const MAX_PDF_BYTES = 15 * 1024 * 1024; // 15 MB

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

class NonRetryableError extends Error {}

export function isUfscHost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  if (!host || host.startsWith('.') || host.includes('..')) return false;
  // Rejeita literais IPv4/IPv6 (ex.: 127.0.0.1, [::1]).
  if (isIP(host.replace(/^\[|\]$/g, '')) !== 0) return false;
  return host === 'ufsc.br' || (host.endsWith('.ufsc.br') && host.length > '.ufsc.br'.length);
}

export interface ValidarUrlUfscOptions {
  baseUrl?: string;
  upgradeHttp?: boolean;
}

/** Valida que a URL aponta para https://*.ufsc.br (opcionalmente promovendo http: → https:). */
export function validarUrlUfsc(rawUrl: string, opts: ValidarUrlUfscOptions = {}): string {
  let parsed: URL;
  try {
    parsed = opts.baseUrl ? new URL(rawUrl, opts.baseUrl) : new URL(rawUrl);
  } catch {
    throw new NonRetryableError(`URL inválida: ${rawUrl}`);
  }
  if (parsed.username || parsed.password) {
    throw new NonRetryableError(`URL com credenciais não permitida: ${parsed.origin}`);
  }
  if (!isUfscHost(parsed.hostname)) {
    throw new NonRetryableError(`Host fora da allowlist *.ufsc.br: ${parsed.hostname}`);
  }
  if (parsed.protocol === 'http:' && opts.upgradeHttp) {
    parsed.protocol = 'https:';
    if (parsed.port === '80') parsed.port = '';
  }
  if (parsed.protocol !== 'https:') {
    throw new NonRetryableError(`Protocolo não permitido (${parsed.protocol}): ${rawUrl}`);
  }
  return parsed.toString();
}

export async function readBodyWithLimit(res: Response, maxBytes: number): Promise<Uint8Array> {
  const cl = res.headers.get('content-length');
  if (cl !== null) {
    const len = Number(cl);
    if (Number.isFinite(len) && len > maxBytes) {
      await res.body?.cancel();
      throw new NonRetryableError(`Resposta excede o limite de ${maxBytes} bytes (Content-Length: ${len})`);
    }
  }
  if (!res.body) return new Uint8Array(0);
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        throw new NonRetryableError(`Resposta excede o limite de ${maxBytes} bytes`);
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

async function fetchComRedirects(initialUrl: string): Promise<Response> {
  let currentUrl = validarUrlUfsc(initialUrl, { upgradeHttp: true });
  for (let hops = 0; hops <= MAX_REDIRECTS; hops++) {
    const res = await fetch(currentUrl, {
      headers: { 'User-Agent': BROWSER_UA, 'Accept-Language': 'pt-BR,pt;q=0.9' },
      redirect: 'manual',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (REDIRECT_STATUSES.has(res.status)) {
      await res.body?.cancel();
      if (hops >= MAX_REDIRECTS) {
        throw new NonRetryableError(`Muitos redirecionamentos (>${MAX_REDIRECTS}) em ${initialUrl}`);
      }
      const location = res.headers.get('location');
      if (!location) {
        throw new NonRetryableError(`Redirect HTTP ${res.status} sem cabeçalho Location em ${currentUrl}`);
      }
      currentUrl = validarUrlUfsc(location, { baseUrl: currentUrl, upgradeHttp: true });
      continue;
    }
    return res;
  }
  throw new NonRetryableError(`Muitos redirecionamentos (>${MAX_REDIRECTS}) em ${initialUrl}`);
}

async function request(url: string): Promise<Response> {
  let ultimoErro: unknown;
  for (let tentativa = 1; tentativa <= TENTATIVAS; tentativa++) {
    try {
      const res = await fetchComRedirects(url);
      if (res.ok) return res;
      await res.body?.cancel();
      // 5xx/429 valem retry; 4xx não vai melhorar.
      if (res.status < 500 && res.status !== 429) {
        throw new NonRetryableError(`GET ${url} -> HTTP ${res.status}`);
      }
      ultimoErro = new Error(`GET ${url} -> HTTP ${res.status}`);
    } catch (e) {
      if (e instanceof NonRetryableError) throw e;
      ultimoErro = e;
    }
    if (tentativa < TENTATIVAS) {
      console.error(`⚠ Tentativa ${tentativa}/${TENTATIVAS} falhou para ${url}; aguardando…`);
      await new Promise((r) => setTimeout(r, 5_000 * tentativa));
    }
  }
  throw ultimoErro instanceof Error ? ultimoErro : new Error(String(ultimoErro));
}

/** Baixa uma página HTML como texto (fetch já descomprime gzip/br). */
export async function fetchHtml(url: string): Promise<string> {
  const res = await request(url);
  const bytes = await readBodyWithLimit(res, MAX_HTML_BYTES);
  return new TextDecoder().decode(bytes);
}

/** Baixa um binário (PDF/imagem) como Uint8Array, pronto para o pdf.js. */
export async function fetchBinary(url: string): Promise<Uint8Array> {
  const res = await request(url);
  return readBodyWithLimit(res, MAX_PDF_BYTES);
}
