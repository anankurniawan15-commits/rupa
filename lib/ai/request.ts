/**
 * Helper bersama untuk route AI (/api/assistant, /api/sortir, /api/listing-assist):
 * identitas klien untuk rate limit dan pembacaan body dengan batas byte.
 *
 * ASUMSI PROXY TEPERCAYA: aplikasi berjalan langsung (dev) atau di belakang tepat satu reverse
 * proxy tepercaya (Vercel, nginx, Caddy, load balancer) yang MENAMBAHKAN alamat klien di akhir
 * `X-Forwarded-For`. Entri pertama header itu bisa diisi bebas oleh klien, jadi yang dipakai adalah
 * entri TERAKHIR (hop yang ditulis proxy kita sendiri). Di Vercel, `x-vercel-forwarded-for`
 * ditulis ulang oleh platform sehingga didahulukan. Bila ada lebih dari satu proxy di depan
 * aplikasi, sesuaikan fungsi ini (mis. ambil hop ke-N dari belakang).
 */

type HeaderSource = { headers: Headers };

const lastHop = (value: string | null): string => {
  if (!value) return '';
  const parts = value.split(',').map((p) => p.trim()).filter(Boolean);
  return parts[parts.length - 1] || '';
};

export function clientIp(request: HeaderSource, env: Record<string, string | undefined> = process.env): string {
  const h = request.headers;
  if (env.VERCEL) {
    const platform = lastHop(h.get('x-vercel-forwarded-for'));
    if (platform) return platform;
  }
  return lastHop(h.get('x-forwarded-for')) || h.get('x-real-ip')?.trim() || 'unknown';
}

export type JsonBodyResult =
  | { ok: true; body: unknown }
  | { ok: false; reason: 'too_large' | 'invalid_json' | 'read_error' };

/**
 * Baca body JSON secara streaming dan berhenti begitu melewati `maxBytes`.
 * `content-length` diperiksa lebih dulu, tetapi body chunked tanpa header itu tetap dibatasi
 * karena hitungan dilakukan per potongan yang benar-benar diterima.
 */
export async function readJsonBody(request: Request, maxBytes: number): Promise<JsonBodyResult> {
  const declared = Number(request.headers.get('content-length') || 0);
  if (Number.isFinite(declared) && declared > maxBytes) return { ok: false, reason: 'too_large' };
  if (!request.body) return { ok: false, reason: 'invalid_json' };

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined);
        return { ok: false, reason: 'too_large' };
      }
      chunks.push(value);
    }
  } catch {
    return { ok: false, reason: 'read_error' };
  }

  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    bytes.set(c, offset);
    offset += c.byteLength;
  }
  try {
    return { ok: true, body: JSON.parse(new TextDecoder().decode(bytes)) };
  } catch {
    return { ok: false, reason: 'invalid_json' };
  }
}

/** Tenggat per permintaan: sisa waktu dihitung ulang setiap kali dibutuhkan. */
export function createDeadline(totalMs: number, now: () => number = Date.now) {
  const end = now() + totalMs;
  return {
    end,
    remainingMs: () => Math.max(0, end - now()),
  };
}
