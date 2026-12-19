import { NextResponse, type NextRequest } from 'next/server';
import { CRISP_DM_SPEC, pythonSortirToOutcome } from '@/lib/ai/crisp-dm';
import { callPythonAi } from '@/lib/ai/python-bridge';
import { clientIp, createDeadline, readJsonBody } from '@/lib/ai/request';
import { analyzeSortirVision, analyzeTextOnlySortir } from '@/lib/ai/sortir-llm';
import { IMAGE_FORMAT_MSG, IMAGE_TOO_LARGE_MSG, MAX_IMAGE_DATA_URL_CHARS, SortirRequestSchema } from '@/lib/ai/sortir-schema';
import { hasAnyTextLlmKey, rotatedVision } from '@/lib/clients/text-router';
import { createRateLimiter } from '@/lib/rate-limit';
import type { SortirOutcome } from '@/types/ai';

/** Batas eksekusi platform (detik); tenggat internal di bawah ini supaya selalu sempat membalas. */
export const maxDuration = 30;

const RATE_LIMIT = 15;
const RATE_WINDOW_MS = 60_000;
/** Data URL foto maksimum + ruang untuk deskripsi dan pembungkus JSON. */
const MAX_BODY_BYTES = MAX_IMAGE_DATA_URL_CHARS + 8_000;
/** Tenggat total satu permintaan (Python + Groq Vision + Gemini Vision). */
const REQUEST_DEADLINE_MS = 25_000;
/** Bila Python lambat, sisakan waktu ini untuk jalur Vision TypeScript. */
const TS_FALLBACK_RESERVE_MS = 6_500;
/** Di atas budget internal python_ai (15 dtk) supaya Python sempat membalas 504-nya sendiri. */
const PYTHON_MAX_MS = 18_000;
/** Ruang untuk menyusun dan mengirim balasan setelah panggilan Vision. */
const RESPONSE_MARGIN_MS = 500;

const takeToken = createRateLimiter(RATE_LIMIT, RATE_WINDOW_MS);

const PY_CLIENT_MSG: Record<number, string> = {
  413: IMAGE_TOO_LARGE_MSG,
  415: IMAGE_FORMAT_MSG,
  422: 'Foto ini tidak dapat diproses. Pastikan foto jelas dan berformat JPG, PNG, atau WebP.',
  429: 'Layanan analisis sedang sibuk. Tunggu sebentar lalu coba lagi.',
};

function log(event: string, detail: Record<string, string | number | undefined> = {}) {
  console.info(JSON.stringify({ scope: 'sortir', v: CRISP_DM_SPEC.version, event, ...detail }));
}

const errorOutcome = (errMsg: string, status: number) => NextResponse.json<SortirOutcome>({ status: 'error', errMsg }, { status });

export async function POST(request: NextRequest) {
  const started = Date.now();
  const deadline = createDeadline(REQUEST_DEADLINE_MS);
  const limit = takeToken(clientIp(request), started);
  if (!limit.ok) {
    log('rate_limited');
    return NextResponse.json<SortirOutcome>(
      { status: 'error', errMsg: 'Terlalu banyak permintaan analisis. Tunggu sebentar lalu coba lagi.' },
      { status: 429, headers: { 'Retry-After': String(limit.retryAfterSec) } },
    );
  }

  const body = await readJsonBody(request, MAX_BODY_BYTES);
  if (!body.ok) {
    log('bad_request', { reason: body.reason });
    return body.reason === 'too_large'
      ? errorOutcome(IMAGE_TOO_LARGE_MSG, 413)
      : errorOutcome('Masukkan foto barang atau deskripsi yang valid terlebih dahulu.', 400);
  }
  const parsed = SortirRequestSchema.safeParse(body.body);
  if (!parsed.success) {
    const imageIssue = parsed.error.issues.find((i) => i.path[0] === 'imageDataUrl')?.message;
    log('bad_request', { reason: imageIssue ? 'image' : 'schema' });
    if (imageIssue === IMAGE_TOO_LARGE_MSG) return errorOutcome(imageIssue, 413);
    return errorOutcome(imageIssue || 'Masukkan foto barang atau deskripsi yang valid terlebih dahulu.', 400);
  }

  const req = parsed.data;

  // 1. Backend Python (bila PYTHON_AI_URL diisi). 4xx = jawaban final; jaringan/5xx/timeout → jalur TS.
  const py = await callPythonAi(
    '/api/sortir',
    { imageDataUrl: req.imageDataUrl, description: req.description },
    Math.min(PYTHON_MAX_MS, deadline.remainingMs() - TS_FALLBACK_RESERVE_MS),
  );
  if (py.kind === 'client_error') {
    log('reply', { path: 'python_crispdm', status: 'error', http: py.status, ms: Date.now() - started });
    return errorOutcome(py.message || PY_CLIENT_MSG[py.status] || 'Permintaan analisis tidak valid.', py.status);
  }
  if (py.kind === 'ok') {
    const outcome = pythonSortirToOutcome(py.json, req.description || '');
    if (outcome) {
      log('reply', { path: 'python_crispdm', status: outcome.status, ms: Date.now() - started });
      return NextResponse.json<SortirOutcome>(outcome);
    }
    log('python_unmapped');
  } else if (py.kind === 'unavailable') {
    log('python_unavailable', { reason: py.reason, ms: Date.now() - started });
  }

  // 2. Input FOTO → Groq Vision utama dengan Gemini Vision sebagai cadangan otomatis.
  if (req.imageDataUrl) {
    if (!hasAnyTextLlmKey()) {
      log('vision_no_key', { ms: Date.now() - started });
      return NextResponse.json<SortirOutcome>({
        status: 'uploadChoice',
        choiceReason:
          'Layanan Vision API (Groq Vision / Gemini Vision) belum aktif — isi GROQ_API_KEY atau GEMINI_API_KEY di .env.local. Anda dapat memilih kategori material secara manual di bawah.',
        canRetry: true,
      });
    }

    try {
      const res = await analyzeSortirVision(
        { imageDataUrl: req.imageDataUrl, description: req.description },
        rotatedVision,
        { timeoutMs: Math.max(0, deadline.remainingMs() - RESPONSE_MARGIN_MS) },
      );
      const custom = res.outcome.status === 'done' ? res.outcome.customScenario : null;
      log('reply', {
        path: 'vision_api',
        provider: custom?.visionProvider || undefined,
        model: custom?.visionBackbone || undefined,
        category: custom?.cat,
        confidence: custom?.conf ?? undefined,
        status: res.outcome.status,
        ms: Date.now() - started,
      });
      return NextResponse.json<SortirOutcome>(res.outcome);
    } catch (err) {
      log('vision_error', {
        reason: err instanceof Error ? err.message.slice(0, 140) : 'vision_failed',
        ms: Date.now() - started,
      });
      return NextResponse.json<SortirOutcome>({
        status: 'uploadChoice',
        choiceReason:
          'Semua Vision API (Groq Vision dan Gemini Vision) gagal memproses foto ini atau waktunya habis. Anda dapat mencoba ulang atau memilih kategori material secara manual di bawah.',
        canRetry: true,
      });
    }
  }

  // 3. Hanya deskripsi teks: Safety Gate lalu pengguna memilih material secara manual.
  const textOnlyOutcome = analyzeTextOnlySortir(req.description || '');
  log('reply', { path: 'text_only_manual_review', status: textOnlyOutcome.status, ms: Date.now() - started });
  return NextResponse.json<SortirOutcome>(textOnlyOutcome);
}
