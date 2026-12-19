import { expect, test } from '@playwright/test';
import { callPythonAi, isPythonCircuitOpen, resetPythonCircuit } from '@/lib/ai/python-bridge';
import { clientIp, readJsonBody } from '@/lib/ai/request';

const withHeaders = (h: Record<string, string>) => ({ headers: new Headers(h) });

test('clientIp: hop TERAKHIR x-forwarded-for (entri pertama bisa dipalsukan), x-vercel-forwarded-for hanya di Vercel', () => {
  expect(clientIp(withHeaders({ 'x-forwarded-for': '6.6.6.6, 10.0.0.1, 203.0.113.7' }), {})).toBe('203.0.113.7');
  expect(clientIp(withHeaders({ 'x-forwarded-for': 'test-ip-a' }), {})).toBe('test-ip-a');
  expect(clientIp(withHeaders({ 'x-real-ip': '198.51.100.2' }), {})).toBe('198.51.100.2');
  expect(clientIp(withHeaders({}), {})).toBe('unknown');
  const vercel = withHeaders({ 'x-vercel-forwarded-for': '192.0.2.9', 'x-forwarded-for': '6.6.6.6' });
  expect(clientIp(vercel, { VERCEL: '1' })).toBe('192.0.2.9');
  expect(clientIp(vercel, {})).toBe('6.6.6.6');
});

/** Body chunked tanpa content-length. */
function streamRequest(chunks: string[]): Request {
  const enc = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    start(c) {
      for (const ch of chunks) c.enqueue(enc.encode(ch));
      c.close();
    },
  });
  return new Request('http://localhost/api/x', { method: 'POST', body, duplex: 'half' } as RequestInit);
}

test('readJsonBody: batas byte berlaku juga untuk body chunked tanpa content-length', async () => {
  expect(await readJsonBody(streamRequest(['{"a":', '1}']), 100)).toEqual({ ok: true, body: { a: 1 } });
  expect(await readJsonBody(streamRequest(['{"a":"', 'x'.repeat(80), '", "b":"', 'y'.repeat(80), '"}']), 100)).toEqual({
    ok: false,
    reason: 'too_large',
  });
  expect(await readJsonBody(streamRequest(['{"a": ']), 100)).toEqual({ ok: false, reason: 'invalid_json' });
  const declared = new Request('http://localhost/api/x', { method: 'POST', body: 'x'.repeat(10), headers: { 'content-length': '999999' } });
  expect(await readJsonBody(declared, 100)).toEqual({ ok: false, reason: 'too_large' });
});

test.describe('callPythonAi', () => {
  const realFetch = globalThis.fetch;
  test.afterEach(() => {
    globalThis.fetch = realFetch;
    resetPythonCircuit();
  });

  test('tanpa PYTHON_AI_URL → disabled; token dikirim sebagai X-Rupa-AI-Token', async () => {
    expect(await callPythonAi('/api/sortir', {}, 5_000, {})).toEqual({ kind: 'disabled' });
    let seen: Headers | undefined;
    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
      seen = new Headers(init?.headers);
      return new Response(JSON.stringify({ ok: 1 }), { status: 200 });
    }) as typeof fetch;
    const res = await callPythonAi('/api/sortir', {}, 5_000, { PYTHON_AI_URL: 'http://py.test/', PYTHON_AI_TOKEN: 'rahasia-uji' });
    expect(res).toEqual({ kind: 'ok', json: { ok: 1 } });
    expect(seen?.get('x-rupa-ai-token')).toBe('rahasia-uji');
  });

  test('4xx permintaan = jawaban final; 401/5xx = unavailable (jatuh ke jalur TS)', async () => {
    const env = { PYTHON_AI_URL: 'http://py.test' };
    const reply = (status: number, body: unknown) => {
      globalThis.fetch = (async () => new Response(JSON.stringify(body), { status })) as typeof fetch;
    };
    reply(422, { detail: 'Foto tidak valid.' });
    expect(await callPythonAi('/api/sortir', {}, 5_000, env)).toEqual({ kind: 'client_error', status: 422, message: 'Foto tidak valid.' });
    reply(413, { detail: [{ msg: 'too big' }] });
    expect(await callPythonAi('/api/sortir', {}, 5_000, env)).toEqual({ kind: 'client_error', status: 413, message: '' });
    reply(401, { detail: 'token' });
    expect((await callPythonAi('/api/sortir', {}, 5_000, env)).kind).toBe('unavailable');
    reply(503, { detail: 'semua provider gagal' });
    expect(await callPythonAi('/api/sortir', {}, 5_000, env)).toEqual({ kind: 'unavailable', reason: 'http_503' });
    globalThis.fetch = (async () => new Response('<html>oops</html>', { status: 200 })) as typeof fetch;
    expect(await callPythonAi('/api/sortir', {}, 5_000, env)).toEqual({ kind: 'unavailable', reason: 'bad_json' });
  });

  test('koneksi ditolak → circuit breaker ~60 dtk, panggilan berikutnya tidak menyentuh jaringan', async () => {
    let calls = 0;
    globalThis.fetch = (async () => {
      calls += 1;
      throw new TypeError('fetch failed', { cause: Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }) });
    }) as typeof fetch;
    const env = { PYTHON_AI_URL: 'http://127.0.0.1:1' };
    expect(await callPythonAi('/api/sortir', {}, 5_000, env)).toEqual({ kind: 'unavailable', reason: 'unreachable' });
    expect(isPythonCircuitOpen()).toBe(true);
    expect(await callPythonAi('/api/sortir', {}, 5_000, env)).toEqual({ kind: 'unavailable', reason: 'circuit_open' });
    expect(calls).toBe(1);
  });

  test('timeout → unavailable tanpa membuka circuit', async () => {
    globalThis.fetch = ((_u: unknown, init?: RequestInit) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
      })) as typeof fetch;
    expect(await callPythonAi('/api/sortir', {}, 600, { PYTHON_AI_URL: 'http://py.test' })).toEqual({ kind: 'unavailable', reason: 'timeout' });
    expect(isPythonCircuitOpen()).toBe(false);
  });
});
