import { expect, test } from '@playwright/test';
import { safetyWarnings } from '@/lib/ai/safety';
import { validateFile } from '@/lib/ai/sortir-engine';
import { analyzeSortirVision, analyzeTextOnlySortir, parseSortirVisionReply, type SortirVisionProviderFn } from '@/lib/ai/sortir-llm';
import {
  applyManualMaterialSelection,
  IMAGE_FORMAT_MSG,
  IMAGE_TOO_LARGE_MSG,
  MAX_IMAGE_BYTES,
  normalizeMaterialCategory,
  SortirRequestSchema,
  validateImageDataUrl,
} from '@/lib/ai/sortir-schema';
import { runListingAssistWithLlm } from '@/lib/ai/listing-llm';
import type { SortirOutcome, SortirScenario } from '@/types/ai';

const IMG = 'data:image/jpeg;base64,/9j/4AAQ';

/** Vision palsu yang membalas JSON tetap (satu provider). */
const visionReply = (body: Record<string, unknown>, provider: 'Groq' | 'Gemini' = 'Groq', model = 'model-uji'): SortirVisionProviderFn =>
  async () => ({ provider, model, text: JSON.stringify(body) });

/** Ambil skenario dari outcome 'done' non-low; gagal keras bila bentuknya lain. */
function scenarioOf(outcome: SortirOutcome): SortirScenario {
  expect(outcome.status).toBe('done');
  const done = outcome as Extract<SortirOutcome, { status: 'done' }>;
  expect(done.low).toBe(false);
  expect(done.customScenario).toBeTruthy();
  return done.customScenario!;
}

test('safetyWarnings mendeteksi kata kunci berbahaya dari safety.py', () => {
  expect(safetyWarnings('botol kaca pecah dengan pecahan kaca tajam')).toEqual(
    expect.arrayContaining([expect.stringContaining('Benda tajam')]),
  );
  expect(safetyWarnings('kaleng bekas oli dan baterai bocor')).toEqual(
    expect.arrayContaining([
      expect.stringContaining('Bahan kimia'),
      expect.stringContaining('Komponen listrik'),
    ]),
  );
});

test('analyzeSortirVision: struktur sortir.py (Groq/Gemini Vision, detected_objects, Safety Gate, ambang 60)', async () => {
  const res = await analyzeSortirVision(
    { imageDataUrl: IMG, description: 'pecah di tepi bawah' },
    visionReply(
      {
        supported: true,
        item_name: 'Gelas kaca bening',
        material_category: 'Kaca',
        composition_estimate: 'Kaca bening (perkiraan visual)',
        detected_objects: ['gelas kaca', 'pecahan kaca'],
        visible_conditions: ['Retak memanjang di bagian tepi'],
        confidence: 86,
        warnings: [],
      },
      'Groq',
      'qwen/qwen3.8-27b',
    ),
  );

  expect(res.path).toBe('llm');
  const S = scenarioOf(res.outcome);
  expect(S.cat).toBe('Kaca');
  expect(S.conf).toBe(86);
  expect(S.visionProvider).toBe('Groq');
  expect(S.visionBackbone).toBe('qwen/qwen3.8-27b');
  expect(S.detectedObjects).toEqual(['gelas kaca', 'pecahan kaca']);
  expect(S.needsManualReview).toBe(false);
  expect(S.warnings.some((w) => w.includes('Benda tajam'))).toBe(true);
  expect(S.cond.some((c) => c.includes('Catatan pengguna: pecah di tepi bawah'))).toBe(true);
});

test('analyzeSortirVision: langkah disarankan berasal dari tabel material (Tekstil→diy, Kayu→repair), bukan kalimat tetap', async () => {
  const cases: [string, number, string][] = [
    ['Tekstil', 88, 'diy'],
    ['Kayu', 85, 'repair'],
    ['Logam', 90, 'creator'],
    ['Plastik', 80, 'recycle'],
  ];
  for (const [cat, conf, rec] of cases) {
    const res = await analyzeSortirVision(
      { imageDataUrl: IMG },
      visionReply({ supported: true, item_name: 'barang ' + cat, material_category: cat, confidence: conf }),
    );
    const S = scenarioOf(res.outcome);
    expect(S.rec, cat).toBe(rec);
    expect(S.actions[S.rec][0]).toBe('rec');
    // Teks kartu aksi = teks bawaan material, bukan kalimat generik "Periksa kondisi fisik…".
    expect(S.actions[S.rec][1]).not.toMatch(/Periksa kondisi fisik dan potensi risiko/);
    expect(S.sub).not.toMatch(/Confidence berada di bawah ambang/);
  }
});

test('analyzeSortirVision: confidence rendah tetap memakai langkah bawaan material; catatan verifikasi masuk confNote/limitations', async () => {
  const low = await analyzeSortirVision(
    { imageDataUrl: IMG },
    visionReply(
      { supported: true, item_name: 'Kain perca', material_category: 'Tekstil', visible_conditions: ['Foto agak buram'], confidence: 48 },
      'Gemini',
      'gemini-3.8-flash',
    ),
  );
  const S = scenarioOf(low.outcome);
  expect(S.conf).toBe(48);
  expect(S.visionProvider).toBe('Gemini');
  expect(S.needsManualReview).toBe(true);
  expect(S.rec).toBe('diy');
  expect(S.confNote).toContain('verifikasi material secara manual');
  expect(S.limitations?.some((l) => l.includes('di bawah ambang 60%'))).toBe(true);
  for (const [, body] of Object.values(S.actions)) expect(body).not.toMatch(/di bawah ambang/);
});

test('analyzeSortirVision: supported=false → unsupported; kategori unknown → alur pilih material manual', async () => {
  const unsup = await analyzeSortirVision({ imageDataUrl: IMG }, visionReply({ supported: false, warnings: ['Bukan barang fisik'] }));
  expect(unsup.outcome.status).toBe('unsupported');

  const unknown = await analyzeSortirVision({ imageDataUrl: IMG }, visionReply({ supported: true, material_category: 'unknown', confidence: 30 }));
  expect(unknown.outcome.status).toBe('done');
  const done = unknown.outcome as Extract<SortirOutcome, { status: 'done' }>;
  expect(done.low).toBe(true);
  expect(done.customScenario).toBeNull();
});

test('analyzeSortirVision: string LLM yang kepanjangan dipotong, bukan menolak seluruh jawaban', async () => {
  const long = 'x'.repeat(5_000);
  const res = await analyzeSortirVision(
    { imageDataUrl: IMG },
    visionReply({
      supported: true,
      item_name: long,
      material_category: 'Kaca',
      composition_estimate: long,
      detected_objects: Array.from({ length: 20 }, (_, i) => 'obj' + i + long),
      visible_conditions: [long],
      confidence: 81,
      warnings: [long],
    }),
  );
  const S = scenarioOf(res.outcome);
  expect(S.item.length).toBeLessThanOrEqual(120);
  expect(S.comp.length).toBeLessThanOrEqual(300);
  expect(S.detectedObjects!.length).toBeLessThanOrEqual(8);
  expect(S.detectedObjects!.every((o) => o.length <= 120)).toBe(true);
});

test('analyzeSortirVision: validasi berjalan di dalam loop provider sehingga balasan Groq rusak jatuh ke Gemini', async () => {
  const replies: { provider: 'Groq' | 'Gemini'; text: string }[] = [
    { provider: 'Groq', text: 'maaf, saya tidak bisa {' },
    { provider: 'Gemini', text: JSON.stringify({ supported: true, item_name: 'Jaket', material_category: 'Tekstil', confidence: 77 }) },
  ];
  const tried: string[] = [];
  // Tiruan rotatedVision: panggil validate per provider, lanjut ke provider berikutnya bila melempar.
  const router: SortirVisionProviderFn = async (_img, _prompt, opts) => {
    let last: unknown;
    for (const r of replies) {
      tried.push(r.provider);
      try {
        opts?.validate?.(r.text);
        return { ...r, model: 'm' };
      } catch (e) {
        last = e;
      }
    }
    throw last;
  };
  const res = await analyzeSortirVision({ imageDataUrl: IMG }, router);
  expect(tried).toEqual(['Groq', 'Gemini']);
  expect(scenarioOf(res.outcome).visionProvider).toBe('Gemini');

  expect(() => parseSortirVisionReply('bukan json')).toThrow();
  // Didukung + kategori dikenal tapi tanpa confidence → tidak valid (coba provider lain).
  expect(() => parseSortirVisionReply(JSON.stringify({ supported: true, material_category: 'Kaca' }))).toThrow();
});

test('analyzeTextOnlySortir: menjalankan Safety Gate lalu meminta pilih material manual', () => {
  const res = analyzeTextOnlySortir('gelas kaca pecah tajam');
  expect(res.status).toBe('done');
  const done = res as Extract<SortirOutcome, { status: 'done' }>;
  expect(done.low).toBe(true);
  expect(done.customScenario).toBeNull();
  expect(done.warnings?.some((w) => w.includes('Benda tajam'))).toBe(true);
  expect(done.limitations?.length).toBeGreaterThanOrEqual(2);
});

test('normalizeMaterialCategory mencocokkan kata utuh (karpet ≠ PET, bantal ≠ ban)', () => {
  expect(normalizeMaterialCategory('logam aluminium')).toBe('Logam');
  expect(normalizeMaterialCategory('Plastik')).toBe('Plastik');
  expect(normalizeMaterialCategory('botol PET')).toBe('Plastik');
  expect(normalizeMaterialCategory('ban dalam bekas')).toBe('Karet');
  expect(normalizeMaterialCategory('Lainnya / Campuran')).toBe('Lainnya / Campuran');
  expect(normalizeMaterialCategory('karpet')).toBe('unknown');
  expect(normalizeMaterialCategory('bantal')).toBe('unknown');
  expect(normalizeMaterialCategory('karpet kain')).toBe('Tekstil');
  expect(normalizeMaterialCategory('bantal karet')).toBe('Karet');
  expect(normalizeMaterialCategory('tidak diketahui')).toBe('unknown');
});

test('applyManualMaterialSelection bekerja untuk semua kategori tanpa mencampur produk/ide lain', () => {
  const logam = applyManualMaterialSelection('Logam');
  expect(logam.cat).toBe('Logam');
  expect(logam.conf).toBe(100);
  expect(logam.needsManualReview).toBe(false);
  expect(logam.similar).toEqual(['p11']);
  expect(logam.creators).toEqual(['kaleng']);
  expect(logam.rec).toBe('creator');

  const kaca = applyManualMaterialSelection('Kaca');
  expect(kaca.cat).toBe('Kaca');
  expect(kaca.conf).toBe(100);
  expect(kaca.mat).toBeNull();
  expect(kaca.similar).toEqual([]);
  expect(kaca.creators).toEqual([]);
  expect(kaca.rec).toBe('recycle');
  expect(kaca.ideas.every((i) => !/tote|patchwork|kain/i.test(i.name))).toBe(true);
  expect(kaca.ideas.every((i) => i.rel === '')).toBe(true);
  expect(kaca.ideas.every((i) => typeof i.matchScore === 'number')).toBe(true);

  const kertas = applyManualMaterialSelection('Kertas');
  expect(kertas.mat).toBeNull();
  expect(kertas.similar).toEqual([]);
  expect(kertas.creators).toEqual([]);

  const switchedToTekstil = applyManualMaterialSelection('Tekstil', kaca);
  expect(switchedToTekstil.cat).toBe('Tekstil');
  expect(switchedToTekstil.rec).toBe('diy');
  expect(switchedToTekstil.item).not.toContain('kaca');
});

test('imageDataUrl: hanya JPEG/PNG/WebP base64 dan ≤ 4 MB setelah decode, dengan pesan berbahasa Indonesia', () => {
  expect(validateImageDataUrl(IMG)).toBe('');
  expect(validateImageDataUrl('data:image/png;base64,iVBORw0KGgo=')).toBe('');
  expect(validateImageDataUrl('data:image/gif;base64,R0lGODlh')).toBe(IMAGE_FORMAT_MSG);
  expect(validateImageDataUrl('data:image/jpeg;base64,<script>')).toBe(IMAGE_FORMAT_MSG);
  expect(validateImageDataUrl('https://contoh.test/foto.jpg')).toBe(IMAGE_FORMAT_MSG);
  const big = 'data:image/jpeg;base64,' + 'A'.repeat(Math.ceil((MAX_IMAGE_BYTES + 10) / 3) * 4);
  expect(validateImageDataUrl(big)).toBe(IMAGE_TOO_LARGE_MSG);

  const bad = SortirRequestSchema.safeParse({ imageDataUrl: 'data:image/svg+xml;base64,PHN2Zz4=' });
  expect(bad.success).toBe(false);
  expect(bad.error?.issues[0].message).toBe(IMAGE_FORMAT_MSG);
  expect(SortirRequestSchema.safeParse({ imageDataUrl: '', description: 'kaos bekas' }).success).toBe(true);
  expect(SortirRequestSchema.safeParse({ imageDataUrl: '' }).success).toBe(false);
});

test('validateFile menerima gambar unduhan web (AVIF, JFIF, WebP) dan menolak non-gambar', () => {
  expect(validateFile({ type: 'image/avif', size: 1024, name: 'download.avif' })).toBe('');
  expect(validateFile({ type: '', size: 1024, name: 'photo.jfif' })).toBe('');
  expect(validateFile({ type: 'application/pdf', size: 1024, name: 'doc.pdf' })).not.toBe('');
});

test('runListingAssistWithLlm membersihkan klaim absolut, memetakan kategori, serta mengisi Gate & metadata provider', async () => {
  const out = await runListingAssistWithLlm(
    { task: 'titles', draft: 'tote bag dari jeans bekas sangat kuat', matOrigin: 'jeans bekas', tags: [], price: '85000' },
    {
      chat: async () => '',
      chatWithMeta: async () => ({
        provider: 'Groq',
        model: 'qwen/qwen3.8-27b',
        text: JSON.stringify({
          title: 'Tote Bag Denim Bekas 100% Ramah Lingkungan',
          titles: ['Tote Bag Denim Bekas 100% Ramah Lingkungan', 'Tas Tote Saku Jeans Upcycle', 'Tote Kanvas & Denim Daur Ulang'],
          category: 'Tas dan Dompet',
          material_tags: ['denim bekas', 'katun'],
        }),
      }),
    },
  );
  expect(out.path).toBe('llm');
  expect(out.task).toBe('titles');
  if (out.task !== 'titles') throw new Error('task salah');
  expect(out.data.title).toBeDefined();
  expect(out.data.recCat).toBe('Tas dan Dompet');
  expect(out.data.titles[0]).not.toMatch(/100\s*%\s*ramah lingkungan/i);
  expect(out.data.text_provider).toBe('Groq');
  expect(out.data.text_model).toBe('qwen/qwen3.8-27b');
  expect(out.data.price_comparisons).toEqual([]);
  expect(out.data.price_reference_status).toContain('minimal 3');
});

test('runListingAssistWithLlm: judul > 70 karakter dipotong (bukan fallback), tag kepanjangan dipangkas, timeout & validate diteruskan', async () => {
  const longTitle = 'Tas Tote Denim Upcycle Ukuran Besar dengan Saku Depan dan Tali Kanvas Tebal Buatan Tangan';
  let seenOpts: { timeoutMs?: number; validate?: (t: string) => void } | undefined;
  const text = JSON.stringify({
    title: longTitle,
    titles: [longTitle, 'ok', 'Tote Jeans Bekas'],
    category: 'Tas dan Dompet',
    material_tags: ['denim bekas', 'x'.repeat(200)],
  });
  const out = await runListingAssistWithLlm(
    { task: 'titles', draft: 'tote bag dari jeans bekas', matOrigin: 'jeans bekas', tags: [] },
    {
      chat: async () => '',
      chatWithMeta: async (_m, opts) => {
        seenOpts = opts;
        return { provider: 'Gemini', model: 'gemini-3.8-flash', text };
      },
    },
    { timeoutMs: 4_321 },
  );
  expect(out.path).toBe('llm');
  if (out.task !== 'titles') throw new Error('task salah');
  expect((out.data.title ?? '').length).toBeLessThanOrEqual(70);
  expect((out.data.title ?? '').startsWith('Tas Tote Denim Upcycle')).toBe(true);
  expect(out.data.titles.every((t) => t.length <= 70 && t.length >= 3)).toBe(true);
  expect(out.data.tags.every((t) => t.length <= 36)).toBe(true);
  expect(seenOpts?.timeoutMs).toBe(4_321);
  expect(() => seenOpts?.validate?.(text)).not.toThrow();
  expect(() => seenOpts?.validate?.('{"titles": []}')).toThrow();
});
