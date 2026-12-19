import { NextResponse, type NextRequest } from 'next/server';
import { groqFirstTextChatWithMeta, hasAnyTextLlmKey, rotatedTextChat } from '@/lib/clients/text-router';
import { CRISP_DM_SPEC, pythonListingToResponse } from '@/lib/ai/crisp-dm';
import { ListingAssistRequestSchema, runListingAssistWithLlm } from '@/lib/ai/listing-llm';
import { callPythonAi } from '@/lib/ai/python-bridge';
import { clientIp, createDeadline, readJsonBody } from '@/lib/ai/request';
import { createRateLimiter } from '@/lib/rate-limit';

/** Batas eksekusi platform (detik); tenggat internal 15 detik. */
export const maxDuration = 20;

const RATE_LIMIT = 25;
const RATE_WINDOW_MS = 60_000;
const MAX_BODY_BYTES = 24_000;
/** Tenggat total satu permintaan (Python + Groq + Gemini). */
const REQUEST_DEADLINE_MS = 15_000;
/** Bila Python lambat, sisakan waktu ini untuk jalur LLM TypeScript. */
const TS_FALLBACK_RESERVE_MS = 4_500;
/** Di atas budget internal python_ai listing (8 dtk). */
const PYTHON_MAX_MS = 10_000;
const RESPONSE_MARGIN_MS = 300;

const takeToken = createRateLimiter(RATE_LIMIT, RATE_WINDOW_MS);

const log = (detail: Record<string, string | number | undefined>) =>
  console.info(JSON.stringify({ scope: 'listing-assist', v: CRISP_DM_SPEC.version, ...detail }));

export async function POST(request: NextRequest) {
  const started = Date.now();
  const deadline = createDeadline(REQUEST_DEADLINE_MS);
  const limit = takeToken(clientIp(request), started);
  if (!limit.ok) {
    return NextResponse.json(
      { error: 'Terlalu banyak permintaan. Tunggu sebentar lalu coba lagi.' },
      { status: 429, headers: { 'Retry-After': String(limit.retryAfterSec) } },
    );
  }

  const body = await readJsonBody(request, MAX_BODY_BYTES);
  if (!body.ok) {
    return NextResponse.json(
      { error: body.reason === 'too_large' ? 'Data listing terlalu panjang.' : 'Data listing tidak valid.' },
      { status: body.reason === 'too_large' ? 413 : 400 },
    );
  }
  const parsed = ListingAssistRequestSchema.safeParse(body.body);
  if (!parsed.success) {
    return NextResponse.json({ error: 'Data listing tidak valid.' }, { status: 400 });
  }

  // Backend Python (opsional): kirim seluruh field tervalidasi (task, draft, tags, price, dims, cond, process, …).
  // 4xx = jawaban final; 401/jaringan/5xx/timeout → jalur TS.
  const py = await callPythonAi(
    '/api/listing-assist',
    parsed.data,
    Math.min(PYTHON_MAX_MS, deadline.remainingMs() - TS_FALLBACK_RESERVE_MS),
  );
  if (py.kind === 'client_error') {
    log({ task: parsed.data.task, path: 'python_crispdm', http: py.status, ms: Date.now() - started });
    return NextResponse.json({ error: py.message || 'Data listing tidak dapat diproses.' }, { status: py.status });
  }
  if (py.kind === 'ok') {
    const pyResult = pythonListingToResponse(py.json, parsed.data);
    if (pyResult) {
      log({ task: pyResult.task, path: pyResult.path, ms: Date.now() - started });
      return NextResponse.json(pyResult);
    }
  } else if (py.kind === 'unavailable') {
    log({ event: 'python_unavailable', reason: py.reason, ms: Date.now() - started });
  }

  const hasKeys = hasAnyTextLlmKey();
  const chat = hasKeys
    ? rotatedTextChat
    : async () => {
        throw new Error('no_key');
      };
  const chatWithMeta = hasKeys ? groqFirstTextChatWithMeta : undefined;

  const result = await runListingAssistWithLlm(
    parsed.data,
    { chat, chatWithMeta },
    { timeoutMs: Math.max(0, deadline.remainingMs() - RESPONSE_MARGIN_MS) },
  );
  log({ task: result.task, path: result.path, ms: Date.now() - started });
  return NextResponse.json(result);
}
