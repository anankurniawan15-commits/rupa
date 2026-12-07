import { expect, test } from '@playwright/test';
import {
  classifyHttpStatusForRotation,
  collectKeysFromEnv,
  executeWithKeyRotation,
  parseDurationMs,
  parseRetryAfterFromText,
  RotatingKeyPool,
} from '@/lib/ai/key-rotation';

test('collectKeysFromEnv menggabungkan key pool, key tunggal, dan key bernomor tanpa duplikasi', () => {
  const keys = collectKeysFromEnv(
    {
      GROQ_API_KEYS: 'k1, k2\nk3',
      GROQ_API_KEY: 'k2;k4',
      GROQ_API_KEY_1: 'k5',
      GROQ_API_KEY_2: 'k1',
    },
    'GROQ',
  );
  expect(keys).toEqual(['k1', 'k2', 'k3', 'k4', 'k5']);
});

test('RotatingKeyPool & executeWithKeyRotation memutar round-robin dan melewati key yang terkena 429/402/413', async () => {
  const pool = new RotatingKeyPool(60_000);
  let now = 1_000_000;
  const keys = ['keyA', 'keyB', 'keyC'];

  expect(pool.orderKeys(keys, now)[0]).toBe('keyA');
  expect(pool.orderKeys(keys, now)[0]).toBe('keyB');
  expect(pool.orderKeys(keys, now)[0]).toBe('keyC');
  expect(pool.hasHealthyKey(keys, now)).toBe(true);

  const tried: string[] = [];
  const res = await executeWithKeyRotation(
    keys,
    pool,
    async (k) => {
      tried.push(k);
      if (k === 'keyA') {
        throw { status: 429, detail: 'Rate limit reached: tokens per day (TPD)' };
      }
      if (k === 'keyB') {
        throw { status: 413, detail: 'tokens per minute limit exceeded' };
      }
      return `ok-${k}`;
    },
    (err) => {
      const e = err as { status?: number; detail?: string };
      return classifyHttpStatusForRotation(e.status, undefined, e.detail);
    },
    () => now,
  );

  expect(res).toBe('ok-keyC');
  expect(tried).toEqual(['keyA', 'keyB', 'keyC']);
  expect(pool.isCoolingDown('keyA', now)).toBe(true);
  expect(pool.isCoolingDown('keyB', now)).toBe(true);
  expect(pool.isCoolingDown('keyC', now)).toBe(false);
  expect(pool.hasHealthyKey(keys, now)).toBe(true);

  // Panggilan berikutnya memprioritaskan key sehat ('keyC') lebih dulu selama cooldown belum habis
  expect(pool.orderKeys(keys, now + 5_000)[0]).toBe('keyC');

  // keyA kena TPD (300s), sedangkan keyB kena TPM (60s)
  expect(pool.isCoolingDown('keyA', now + 120_000)).toBe(true);
  expect(pool.isCoolingDown('keyB', now + 120_000)).toBe(false);

  // Setelah cooldown 305 detik berlalu, semua key sehat kembali
  now += 305_000;
  expect(pool.isCoolingDown('keyA', now)).toBe(false);
});

test('parseRetryAfterFromText & classifyHttpStatusForRotation mengenali batas token, quota, dan waktu tunggu', () => {
  expect(parseRetryAfterFromText('Please try again in 1m15s.')).toBe(75_000);
  expect(parseRetryAfterFromText('retryDelay: 25.5s')).toBe(25_500);

  const tpm = classifyHttpStatusForRotation(429, undefined, 'Please try again in 45s');
  expect(tpm.rotate).toBe(true);
  expect(tpm.cooldownMs).toBe(45_000);

  const geminiQuota = classifyHttpStatusForRotation(undefined, undefined, 'RESOURCE_EXHAUSTED: insufficient_quota');
  expect(geminiQuota.rotate).toBe(true);
  expect(geminiQuota.cooldownMs).toBe(300_000);

  const badReq = classifyHttpStatusForRotation(400, undefined, 'invalid parameter');
  expect(badReq.rotate).toBe(false);
});

test('parseRetryAfterFromText: "520ms" = 520 ms (bukan 520 menit), plus format menit/detik', () => {
  expect(parseRetryAfterFromText('Please try again in 520ms')).toBe(520);
  expect(parseRetryAfterFromText('Please try again in 520ms.')).toBe(520);
  expect(parseRetryAfterFromText('Please try again in 7.66s. Visit https://x')).toBe(7_660);
  expect(parseRetryAfterFromText('Please try again in 2m59.56s')).toBe(179_560);
  expect(parseRetryAfterFromText('"retryDelay": "30s"')).toBe(30_000);
  expect(parseRetryAfterFromText('retry after 5 minutes')).toBe(300_000);
  expect(parseRetryAfterFromText('no hint here, 500ms later')).toBeUndefined();
});

test('parseDurationMs: header x-ratelimit-reset-* ("7.66s", "2m59.56s", "520ms") dan retry-after (detik)', () => {
  expect(parseDurationMs('7.66s')).toBe(7_660);
  expect(parseDurationMs('2m59.56s')).toBe(179_560);
  expect(parseDurationMs('520ms')).toBe(520);
  expect(parseDurationMs('1h2m')).toBe(3_720_000);
  expect(parseDurationMs('12')).toBe(12_000);
  expect(parseDurationMs('')).toBeUndefined();
  expect(parseDurationMs(null)).toBeUndefined();
  expect(parseDurationMs('Wed, 21 Oct 2015 07:28:00 GMT')).toBeUndefined();
});

test('classifyHttpStatusForRotation: context_length_exceeded (400) dan gambar 413 tidak memutar key; 413 TPM memutar', () => {
  const ctx = classifyHttpStatusForRotation(400, undefined, 'context_length_exceeded: maximum context length is exceeded');
  expect(ctx).toEqual({ rotate: false, cooldownMs: 0, reason: 'client_400' });

  // 400 tidak pernah kuota walau pesannya menyebut rate limit.
  expect(classifyHttpStatusForRotation(400, undefined, 'rate limit wording in a bad request').rotate).toBe(false);

  const bigImage = classifyHttpStatusForRotation(413, undefined, 'request_too_large: Request Entity Too Large (image exceeds 4MB)');
  expect(bigImage.rotate).toBe(false);
  expect(bigImage.cooldownMs).toBe(0);

  const tpm413 = classifyHttpStatusForRotation(413, undefined, 'Request too large for model: Limit 6000, Requested 9000 tokens per minute (TPM)');
  expect(tpm413.rotate).toBe(true);
  expect(tpm413.reason).toBe('quota_413');

  // "exceeded" polos bukan kuota.
  expect(classifyHttpStatusForRotation(422, undefined, 'max image size exceeded').rotate).toBe(false);
  expect(classifyHttpStatusForRotation(404, undefined, 'model_not_found').rotate).toBe(false);
  expect(classifyHttpStatusForRotation(503).rotate).toBe(true);
});

test('executeWithKeyRotation: hasil "budget" (waktu habis) tidak meng-cooldown key dan meneruskan galat key sebelumnya', async () => {
  const pool = new RotatingKeyPool(60_000);
  const keys = ['k1', 'k2', 'k3'];
  const tried: string[] = [];
  const err = await executeWithKeyRotation(
    keys,
    pool,
    async (k, idx) => {
      tried.push(k);
      if (idx === 0) throw { reason: 'timeout' };
      throw { reason: 'budget' };
    },
    (e) => {
      const r = (e as { reason: string }).reason;
      return r === 'budget' ? { rotate: false, cooldownMs: 0, reason: 'budget' } : { rotate: true, cooldownMs: 0, reason: r };
    },
    () => 1_000,
  ).catch((e: unknown) => e);
  expect(err).toEqual({ reason: 'timeout' });
  expect(tried).toEqual(['k1', 'k2']);
  for (const k of keys) expect(pool.isCoolingDown(k, 1_000)).toBe(false);
});
