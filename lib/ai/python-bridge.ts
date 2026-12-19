/**
 * Jembatan ke layanan Python opsional (`python_ai/`, FastAPI) di `PYTHON_AI_URL`.
 *
 * Kontrak:
 *  - `PYTHON_AI_URL` kosong → layanan dianggap tidak dipakai (`disabled`).
 *  - Bila `PYTHON_AI_TOKEN` terisi, setiap panggilan membawa header `X-Rupa-AI-Token`.
 *  - 2xx → JSON dikembalikan apa adanya untuk dipetakan route.
 *  - 4xx "permintaan" (400/411/413/415/422/429) → jawaban final untuk pengguna; route TIDAK mengulang
 *    panggilan Vision berbayar di jalur TypeScript.
 *  - Galat jaringan, 5xx (503 semua provider gagal, 504 budget habis), timeout, atau 401/403/404
 *    (token/URL salah konfigurasi — dicatat di log route) → `unavailable`, route
 *    jatuh ke jalur TypeScript.
 *  - Koneksi ditolak / host tidak ditemukan → layanan ditandai mati selama ~60 detik (circuit
 *    breaker sederhana di memori), jadi permintaan berikutnya tidak menunggu timeout lagi.
 */

export const PYTHON_CIRCUIT_OPEN_MS = 60_000;
const FINAL_CLIENT_STATUSES = new Set([400, 411, 413, 415, 422, 429]);

export type PythonCallResult =
  | { kind: 'disabled' }
  | { kind: 'ok'; json: unknown }
  | { kind: 'client_error'; status: number; message: string }
  | { kind: 'unavailable'; reason: string };

const circuit = globalThis as typeof globalThis & { __rupaPythonDownUntil?: number };

export function isPythonCircuitOpen(now = Date.now()): boolean {
  return (circuit.__rupaPythonDownUntil ?? 0) > now;
}

export function markPythonDown(now = Date.now()): void {
  circuit.__rupaPythonDownUntil = now + PYTHON_CIRCUIT_OPEN_MS;
}

export function resetPythonCircuit(): void {
  circuit.__rupaPythonDownUntil = 0;
}

/** Galat jaringan yang menandakan layanan tidak bisa dihubungi sama sekali (bukan lambat). */
function isUnreachable(err: unknown): boolean {
  const seen = new Set<unknown>();
  let node: unknown = err;
  while (node && typeof node === 'object' && !seen.has(node)) {
    seen.add(node);
    const code = (node as { code?: unknown }).code;
    if (typeof code === 'string' && /ECONNREFUSED|ENOTFOUND|EAI_AGAIN|EHOSTUNREACH|ECONNRESET|UND_ERR_SOCKET/.test(code)) {
      return true;
    }
    node = (node as { cause?: unknown }).cause;
  }
  return err instanceof TypeError; // undici: "fetch failed" tanpa kode yang dikenali
}

function messageFromBody(body: unknown): string {
  if (!body || typeof body !== 'object') return '';
  const b = body as Record<string, unknown>;
  for (const key of ['errMsg', 'detail', 'error', 'message']) {
    const v = b[key];
    if (typeof v === 'string' && v.trim()) return v.trim().slice(0, 300);
  }
  return '';
}

export async function callPythonAi(
  path: string,
  payload: unknown,
  timeoutMs: number,
  env: Record<string, string | undefined> = process.env,
): Promise<PythonCallResult> {
  const baseUrl = env.PYTHON_AI_URL?.trim();
  if (!baseUrl) return { kind: 'disabled' };
  if (isPythonCircuitOpen()) return { kind: 'unavailable', reason: 'circuit_open' };
  if (timeoutMs < 500) return { kind: 'unavailable', reason: 'no_time' };

  const token = env.PYTHON_AI_TOKEN?.trim();
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(baseUrl.replace(/\/+$/, '') + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(token ? { 'X-Rupa-AI-Token': token } : {}) },
      body: JSON.stringify(payload),
      signal: ctrl.signal,
    });
    const body: unknown = await res.json().catch(() => undefined);
    if (res.ok) {
      return body === undefined ? { kind: 'unavailable', reason: 'bad_json' } : { kind: 'ok', json: body };
    }
    if (FINAL_CLIENT_STATUSES.has(res.status)) {
      return { kind: 'client_error', status: res.status, message: messageFromBody(body) };
    }
    return { kind: 'unavailable', reason: 'http_' + res.status };
  } catch (err) {
    if (ctrl.signal.aborted) return { kind: 'unavailable', reason: 'timeout' };
    if (isUnreachable(err)) {
      markPythonDown();
      return { kind: 'unavailable', reason: 'unreachable' };
    }
    return { kind: 'unavailable', reason: 'network' };
  } finally {
    clearTimeout(timer);
  }
}
