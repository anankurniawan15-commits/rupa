import 'server-only';
import { gemini, GeminiClientError, getGeminiKeys } from './gemini';
import { groq, GroqError, getGroqKeys, type ChatOptions, type GroqMessage } from './groq';

/**
 * Router LLM dengan rotasi antar-key dan failover otomatis lintas provider (Groq <-> Gemini).
 * Digunakan untuk:
 *  - Groq Vision → Gemini Vision pada AI Sortir (/api/sortir)
 *  - Asisten Rupa (/api/assistant)
 *  - Asisten Listing (/api/listing-assist)
 *
 * `opts.timeoutMs` adalah batas waktu TOTAL lintas provider: sisa waktu dihitung ulang sebelum
 * provider kedua dicoba. `opts.validate` dijalankan di dalam loop, jadi balasan yang rusak
 * (JSON/skema tidak valid) dari provider pertama otomatis jatuh ke provider berikutnya.
 */

type ProviderName = 'groq' | 'gemini';

const globalForProviderCursor = globalThis as typeof globalThis & { __rupaProviderCursor?: number };

export function hasAnyTextLlmKey(): boolean {
  return getGroqKeys().length > 0 || getGeminiKeys().length > 0;
}

function prioritizeHealthyProviders(order: ProviderName[]): ProviderName[] {
  if (order.length <= 1) return order;
  const isHealthy = (p: ProviderName) => (p === 'groq' ? groq.hasHealthyKey() : gemini.hasHealthyKey());
  const healthy = order.filter(isHealthy);
  const cooling = order.filter((p) => !isHealthy(p));
  return [...healthy, ...cooling];
}

function resolveProviderOrder(): ProviderName[] {
  const groqCount = getGroqKeys().length;
  const geminiCount = getGeminiKeys().length;
  const available: ProviderName[] = [];
  if (groqCount > 0) available.push('groq');
  if (geminiCount > 0) available.push('gemini');
  if (available.length <= 1) return available;

  const explicit = (process.env.TEXT_PROVIDER_ORDER || '').trim().toLowerCase();
  if (explicit.startsWith('gemini')) return prioritizeHealthyProviders(['gemini', 'groq']);
  if (explicit.startsWith('groq')) return prioritizeHealthyProviders(['groq', 'gemini']);

  // Mode default: rotasi bergantian (round-robin) antara Groq dan Gemini agar pemakaian token seimbang.
  const idx = (globalForProviderCursor.__rupaProviderCursor ?? 0) % 2;
  globalForProviderCursor.__rupaProviderCursor = idx + 1;
  return prioritizeHealthyProviders(idx === 0 ? ['groq', 'gemini'] : ['gemini', 'groq']);
}

function resolveGroqFirstOrder(): ProviderName[] {
  const base: ProviderName[] = [];
  if (getGroqKeys().length > 0) base.push('groq');
  if (getGeminiKeys().length > 0) base.push('gemini');
  return prioritizeHealthyProviders(base);
}

export function isRotatedAuthError(err: unknown): boolean {
  if (err instanceof GroqError) return err.status === 401 || err.status === 403;
  if (err instanceof GeminiClientError) return err.status === 401 || err.status === 403;
  return false;
}

/** Provider kedua hanya dicoba bila sisa waktu masih ≥ ini. */
const MIN_PROVIDER_BUDGET_MS = 1_500;

type Meta = { text: string; provider: 'Groq' | 'Gemini'; model: string };

async function runProviders(
  providers: ProviderName[],
  opts: ChatOptions,
  call: (provider: ProviderName, opts: ChatOptions) => Promise<Meta>,
): Promise<Meta> {
  if (!providers.length) throw new GroqError('config');
  const deadline = opts.timeoutMs !== undefined ? Date.now() + opts.timeoutMs : undefined;
  let lastError: unknown;
  for (let i = 0; i < providers.length; i++) {
    let callOpts = opts;
    if (deadline !== undefined) {
      const remaining = deadline - Date.now();
      if (i > 0 && remaining < MIN_PROVIDER_BUDGET_MS) break;
      callOpts = { ...opts, timeoutMs: Math.max(0, remaining) };
    }
    try {
      const res = await call(providers[i], callOpts);
      opts.validate?.(res.text);
      return res;
    } catch (err) {
      lastError = err;
    }
  }
  throw lastError ?? new GroqError('budget');
}

export async function rotatedTextChat(messages: GroqMessage[], opts: ChatOptions = {}): Promise<string> {
  const res = await runProviders(resolveProviderOrder(), opts, (p, o) =>
    p === 'groq' ? groq.chatWithMeta(messages, o) : gemini.chatWithMeta(messages, o),
  );
  return res.text;
}

/**
 * Groq menjadi provider utama dan Gemini cadangan otomatis
 * (Gemini didahulukan sementara bila seluruh key Groq sedang cooldown karena token habis).
 */
export function groqFirstTextChatWithMeta(messages: GroqMessage[], opts: ChatOptions = {}): Promise<Meta> {
  return runProviders(resolveGroqFirstOrder(), opts, (p, o) =>
    p === 'groq' ? groq.chatWithMeta(messages, o) : gemini.chatWithMeta(messages, o),
  );
}

/**
 * Groq Vision menjadi provider utama dan Gemini Vision cadangan otomatis
 * (Gemini didahulukan sementara bila seluruh key Groq sedang cooldown karena token habis).
 */
export function rotatedVision(imageDataUrl: string, prompt: string, opts: ChatOptions = {}): Promise<Meta> {
  return runProviders(resolveGroqFirstOrder(), opts, (p, o) =>
    p === 'groq' ? groq.vision(imageDataUrl, prompt, o) : gemini.vision(imageDataUrl, prompt, o),
  );
}
