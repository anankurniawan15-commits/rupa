/**
 * Manajemen pool & rotasi API Key (Round-Robin + Cooldown saat limit/token habis).
 * Dipakai di server oleh klien Groq & Gemini teks agar layanan saran pengolahan material
 * tetap berjalan meski salah satu key terkena rate limit (429) atau kuota habis.
 */

export interface KeyCooldownEntry {
  until: number;
  reason: string;
}

export interface KeyAttemptOutcome {
  ok: boolean;
  /** Apakah kesalahan bersifat fatal terhadap key ini (429/402/401/403/5xx) sehingga perlu rotasi ke key berikutnya. */
  rotate?: boolean;
  /** Lama cooldown dalam ms bila key harus diistirahatkan sementara. */
  cooldownMs?: number;
  reason?: string;
}

/**
 * Ekstrak daftar API key unik dari variabel lingkungan:
 *  - `<PREFIX>_API_KEYS` (dipisah koma, titik koma, spasi, atau baris baru)
 *  - `<PREFIX>_API_KEY` (satu key atau dipisah koma/baris baru)
 *  - `<PREFIX>_API_KEY_1` s.d. `<PREFIX>_API_KEY_20`
 */
export function collectKeysFromEnv(
  env: Record<string, string | undefined>,
  prefix: 'GROQ' | 'GEMINI',
): string[] {
  const seen = new Set<string>();
  const keys: string[] = [];

  const pushRaw = (raw: string | undefined) => {
    if (!raw) return;
    for (const part of raw.split(/[\s,;]+/)) {
      const k = part.trim();
      if (k && !seen.has(k)) {
        seen.add(k);
        keys.push(k);
      }
    }
  };

  pushRaw(env[`${prefix}_API_KEYS`]);
  pushRaw(env[`${prefix}_API_KEY`]);
  for (let i = 1; i <= 20; i++) {
    pushRaw(env[`${prefix}_API_KEY_${i}`]);
  }
  return keys;
}

export class RotatingKeyPool {
  private cursor = 0;
  private cooldowns = new Map<string, KeyCooldownEntry>();

  constructor(private readonly defaultCooldownMs = 60_000) {}

  /** Pilih key yang aktif dalam urutan round-robin: key sehat didahulukan, lalu key cooldown paling cepat pulih. */
  orderKeys(keys: readonly string[], now = Date.now()): string[] {
    if (keys.length <= 1) return [...keys];

    const start = this.cursor % keys.length;
    this.cursor = (this.cursor + 1) % keys.length;

    const rotated: string[] = [];
    for (let i = 0; i < keys.length; i++) {
      rotated.push(keys[(start + i) % keys.length]);
    }

    const healthy: string[] = [];
    const cooling: { key: string; until: number }[] = [];

    for (const key of rotated) {
      const cd = this.cooldowns.get(key);
      if (cd && cd.until > now) {
        cooling.push({ key, until: cd.until });
      } else {
        if (cd && cd.until <= now) this.cooldowns.delete(key);
        healthy.push(key);
      }
    }

    cooling.sort((a, b) => a.until - b.until);
    return [...healthy, ...cooling.map((c) => c.key)];
  }

  markCooldown(key: string, durationMs?: number, reason = 'rate_limit', now = Date.now()): void {
    const ms = Math.max(1_000, durationMs ?? this.defaultCooldownMs);
    this.cooldowns.set(key, { until: now + ms, reason });
  }

  clearCooldown(key: string): void {
    this.cooldowns.delete(key);
  }

  isCoolingDown(key: string, now = Date.now()): boolean {
    const cd = this.cooldowns.get(key);
    if (!cd) return false;
    if (cd.until <= now) {
      this.cooldowns.delete(key);
      return false;
    }
    return true;
  }

  hasHealthyKey(keys: readonly string[], now = Date.now()): boolean {
    return keys.some((k) => !this.isCoolingDown(k, now));
  }

  getCooldownInfo(key: string, now = Date.now()): KeyCooldownEntry | null {
    if (!this.isCoolingDown(key, now)) return null;
    return this.cooldowns.get(key) ?? null;
  }

  activeCooldownCount(keys: readonly string[], now = Date.now()): number {
    return keys.filter((k) => this.isCoolingDown(k, now)).length;
  }

  reset(): void {
    this.cursor = 0;
    this.cooldowns.clear();
  }
}

export interface KeyErrorClassification {
  rotate: boolean;
  cooldownMs: number;
  reason: string;
}

/**
 * Pesan yang menandakan rate limit / kuota habis. Sengaja TIDAK memuat kata generik seperti
 * "exceeded" atau "limit reached" (mis. `context_length_exceeded` bukan masalah kuota) dan tidak
 * memuat 413 polos (gambar/permintaan terlalu besar bukan alasan untuk mengganti key).
 */
const TOKEN_QUOTA_REGEX =
  /(429|402|tpd|tpm|rpd|rpm)|rate[_ -]?limit|insufficient[_ -]?quota|quota|resource[_ -]?exhausted|tokens?\s+per\s+(day|minute|hour)|too\s+many\s+requests|credit\s+balance/i;

const DAILY_QUOTA_REGEX =
  /tokens?\s+per\s+day|requests?\s+per\s+day|tpd|rpd|daily\s+limit|insufficient[_ -]?quota|credit\s+balance/i;

/** 413 hanya dianggap kuota bila jelas menyebut batas token per menit (Groq: "Request too large … tokens per minute (TPM)"). */
const TPM_413_REGEX = /tokens?\s+per\s+minute|tpm/i;

export function isTokenOrQuotaMessage(message?: string): boolean {
  return Boolean(message && TOKEN_QUOTA_REGEX.test(message));
}

export function isDailyQuotaMessage(message?: string): boolean {
  return Boolean(message && DAILY_QUOTA_REGEX.test(message));
}

/** Satuan diurutkan supaya `ms` dan `min` dicoba sebelum `m`/`s` (cegah "520ms" terbaca 520 menit). */
const DURATION_PART_RE = /(\d+(?:\.\d+)?)\s*(ms|milliseconds?|h(?:ours?)?|min(?:utes?)?|m|sec(?:onds?)?|s)(?![a-z])/gi;
const DURATION_UNIT_MS: Record<string, number> = { ms: 1, h: 3_600_000, min: 60_000, m: 60_000, sec: 1_000, s: 1_000 };

function unitMs(unit: string): number {
  const u = unit.toLowerCase();
  if (u === 'ms' || u.startsWith('millisecond')) return DURATION_UNIT_MS.ms;
  if (u.startsWith('h')) return DURATION_UNIT_MS.h;
  if (u.startsWith('min')) return DURATION_UNIT_MS.min;
  if (u === 'm') return DURATION_UNIT_MS.m;
  return DURATION_UNIT_MS.s;
}

/**
 * Durasi gaya Go/Groq ("7.66s", "2m59.56s", "520ms", "1h2m") atau angka polos (detik) → ms.
 * Dipakai untuk header `retry-after` dan `x-ratelimit-reset-*`.
 */
export function parseDurationMs(value?: string | null): number | undefined {
  const v = (value || '').trim();
  if (!v) return undefined;
  if (/^\d+(?:\.\d+)?$/.test(v)) {
    const sec = Number(v);
    return Number.isFinite(sec) && sec >= 0 ? Math.round(sec * 1_000) : undefined;
  }
  const compact = v.replace(/\s+/g, '');
  const whole = /^(?:\d+(?:\.\d+)?(?:ms|h|m|s))+$/i;
  if (!whole.test(compact)) return undefined;
  let total = 0;
  for (const m of compact.matchAll(DURATION_PART_RE)) total += Number(m[1]) * unitMs(m[2]);
  return Number.isFinite(total) && total > 0 ? Math.round(total) : undefined;
}

/**
 * Ekstrak estimasi tunggu (ms) dari teks error seperti:
 * "Please try again in 42.5s", "try again in 2m10s", "try again in 520ms", atau "retryDelay": "30s".
 */
export function parseRetryAfterFromText(message?: string): number | undefined {
  if (!message) return undefined;
  const lead = /(?:try again in|retry[- ]?after|retry in|retryDelay)[:\s"']*/i.exec(message);
  if (!lead) return undefined;
  const rest = message.slice(lead.index + lead[0].length);
  let total = 0;
  let consumed = 0;
  DURATION_PART_RE.lastIndex = 0;
  for (const m of rest.matchAll(DURATION_PART_RE)) {
    // Hanya potongan yang bersambung dari awal ("2m10s"), bukan angka lain di kalimat berikutnya.
    if (m.index !== consumed && rest.slice(consumed, m.index).trim() !== '') break;
    total += Number(m[1]) * unitMs(m[2]);
    consumed = (m.index ?? 0) + m[0].length;
  }
  return Number.isFinite(total) && total > 0 ? Math.round(total) : undefined;
}

export function classifyHttpStatusForRotation(
  status?: number,
  retryAfterMs?: number,
  errorMessage?: string,
): KeyErrorClassification {
  // 400 tidak pernah dianggap kuota (mis. context_length_exceeded, gambar rusak);
  // 413 hanya kuota bila pesannya menyebut batas token per menit.
  const quotaHit =
    status === 400
      ? false
      : status === 413
        ? TPM_413_REGEX.test(errorMessage || '')
        : status === 402 || status === 429 || isTokenOrQuotaMessage(errorMessage);

  if ((status === 401 || status === 403) && !quotaHit) {
    return { rotate: true, cooldownMs: 300_000, reason: `auth_${status}` };
  }

  if (quotaHit) {
    const parsedWait = retryAfterMs ?? parseRetryAfterFromText(errorMessage);
    const defaultWait = isDailyQuotaMessage(errorMessage) ? 300_000 : 60_000;
    const wait =
      parsedWait && parsedWait > 0
        ? Math.min(600_000, Math.max(15_000, parsedWait))
        : defaultWait;
    return { rotate: true, cooldownMs: wait, reason: `quota_${status ?? 'limit'}` };
  }

  if (status && status >= 500) {
    return { rotate: true, cooldownMs: 15_000, reason: `server_${status}` };
  }
  // Galat klien lain (400, 404, 413 gambar terlalu besar, 422, …) sama untuk semua key: jangan rotasi.
  if (status && status >= 400 && status < 500 && status !== 408) {
    return { rotate: false, cooldownMs: 0, reason: `client_${status}` };
  }
  return { rotate: true, cooldownMs: 20_000, reason: 'transient' };
}

/** Klasifikasi ini berarti key terkena rate limit/kuota (bukan galat permintaan). */
export const isQuotaClassification = (c: KeyErrorClassification) => c.reason.startsWith('quota_');

/**
 * Jalankan pemanggilan dengan rotasi otomatis ke semua key di `keys`.
 * Jika satu key terkena limit/token/auth/5xx, key diistirahatkan di `pool` lalu langsung mencoba key berikutnya.
 */
export async function executeWithKeyRotation<T>(
  keys: readonly string[],
  pool: RotatingKeyPool,
  fn: (key: string, attemptIndex: number) => Promise<T>,
  classifyError: (err: unknown) => KeyErrorClassification,
  nowFn: () => number = () => Date.now(),
): Promise<T> {
  if (!keys.length) {
    throw new Error('no_keys_configured');
  }
  const ordered = pool.orderKeys(keys, nowFn());
  let lastError: unknown;

  for (let i = 0; i < ordered.length; i++) {
    const key = ordered[i];
    try {
      const result = await fn(key, i);
      pool.clearCooldown(key);
      return result;
    } catch (err) {
      const cls = classifyError(err);
      // Waktu habis sebelum key ini sempat dipakai: key tidak bersalah (tanpa cooldown) dan
      // galat yang lebih informatif dari key sebelumnya yang diteruskan.
      if (cls.reason === 'budget') throw lastError ?? err;
      lastError = err;
      if (cls.cooldownMs > 0) {
        pool.markCooldown(key, cls.cooldownMs, cls.reason, nowFn());
      }
      if (!cls.rotate || i === ordered.length - 1) {
        throw err;
      }
    }
  }

  throw lastError;
}
