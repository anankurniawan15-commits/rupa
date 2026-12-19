import type { ChatOptions } from '@/lib/clients/groq';
import { CRISP_DM_SPEC } from './crisp-dm';
import { extractJsonObject } from './json';
import { safetyWarnings } from './safety';
import {
  buildScenarioFromLlm,
  normalizeMaterialCategory,
  SORTIR_MATERIAL_CATEGORIES,
  SortirLlmRawSchema,
  visionConfidenceThreshold,
  type SortirLlmRaw,
} from './sortir-schema';
import type { SortirOutcome } from '@/types/ai';

export interface SortirAnalyzeResult {
  outcome: SortirOutcome;
  path: 'llm';
}

export type SortirVisionProviderFn = (
  imageDataUrl: string,
  prompt: string,
  opts?: ChatOptions,
) => Promise<{ text: string; provider: 'Groq' | 'Gemini'; model: string }>;

/** Prompt AI Sortir Vision — diselaraskan dengan `build_vision_prompt` di `sortir.py` terbaru (tanpa rekomendasi DIY/upcycle). */
export function buildSortirVisionPrompt(description?: string | null): string {
  const note = description && description.trim() ? description.trim() : 'Tidak ada catatan.';
  return `Anda adalah sistem AI Sortir Barang untuk RUPA,
platform pemanfaatan dan upcycle barang bekas.

Tugas Anda adalah menganalisis gambar barang yang diberikan.

KATEGORI MATERIAL:

${JSON.stringify(SORTIR_MATERIAL_CATEGORIES)}

ANALISIS YANG HARUS DILAKUKAN:

1. Identifikasi nama atau jenis barang.
2. Identifikasi material utama barang.
3. Identifikasi material tambahan jika terlihat.
4. Perkirakan komposisi material berdasarkan ciri visual.
5. Identifikasi kondisi fisik yang benar-benar terlihat.
6. Berikan estimasi confidence dari 0 sampai 100.

ATURAN ANALISIS:

- Pilih satu kategori material utama dari daftar.
- Gunakan "Lainnya / Campuran" jika barang memiliki beberapa material atau material tidak dapat dipastikan.
- Jangan menganggap jenis barang sama dengan materialnya.
- Contoh: sepatu dapat terdiri dari tekstil, karet, kulit sintetis, dan logam.
- Contoh: tas dapat terdiri dari kain, kulit sintetis, plastik, dan logam.
- Contoh: furnitur dapat terdiri dari kayu, logam, plastik, atau material gabungan.
- Jangan menyatakan komposisi kimia secara pasti hanya berdasarkan gambar.
- Jangan mengarang kondisi yang tidak terlihat.
- Jika gambar bukan barang fisik, set supported menjadi false.
- Jika gambar buram atau objek tidak jelas, berikan confidence yang rendah.
- Confidence merupakan estimasi keyakinan visual, bukan probabilitas statistik yang sudah dikalibrasi.
- Jangan menghasilkan rekomendasi upcycle atau ide DIY.

CATATAN PENGGUNA:

${note}

FORMAT OUTPUT:

Kembalikan hanya JSON valid dengan struktur berikut:

{
  "supported": true,
  "item_name": "nama barang",
  "material_category": "kategori material",
  "composition_estimate": "perkiraan material",
  "detected_objects": [
    "objek yang teridentifikasi"
  ],
  "visible_conditions": [
    "kondisi yang terlihat"
  ],
  "confidence": 85,
  "warnings": []
}`;
}

/**
 * Sesuai Section B `sortir.py` terbaru:
 * Jika hanya terdapat deskripsi teks tanpa gambar, jalankan Safety Gate lalu minta pengguna memilih material manual.
 */
export function analyzeTextOnlySortir(description: string): SortirOutcome {
  const trimmed = (description || '').trim();
  const warnings = safetyWarnings(trimmed);
  return {
    status: 'done',
    scen: null,
    customScenario: null,
    low: true,
    warnings,
    limitations: [
      'Tidak ada gambar yang dianalisis menggunakan Vision API.',
      'Identifikasi material perlu dilakukan secara manual.',
    ],
    noteText: 'Material belum dapat dipastikan karena tidak terdapat gambar.',
  };
}

/**
 * Parse + validasi balasan Vision. Melempar bila JSON rusak atau confidence tidak ada pada hasil
 * yang didukung — dipakai sebagai `validate` di router sehingga Gemini dicoba bila Groq membalas rusak.
 */
export function parseSortirVisionReply(text: string): SortirLlmRaw {
  const json = extractJsonObject(text);
  if (json === undefined || typeof json !== 'object' || json === null || Array.isArray(json)) {
    throw new Error('vision_invalid_json');
  }
  const d = SortirLlmRawSchema.parse(json);
  if (d.supported && normalizeMaterialCategory(d.material_category) !== 'unknown' && d.confidence === null) {
    throw new Error('vision_missing_confidence');
  }
  return d;
}

/**
 * Sesuai Section A `sortir.py`:
 * Groq Vision API utama -> Gemini Vision API fallback, dengan Safety Gate & ambang confidence
 * (VISION_CONFIDENCE_THRESHOLD, default 60). Tidak menghasilkan rekomendasi DIY/upcycle dari LLM;
 * langkah yang disarankan berasal dari tabel bawaan material.
 */
export async function analyzeSortirVision(
  req: { imageDataUrl: string; description?: string },
  visionFn: SortirVisionProviderFn,
  opts: { timeoutMs?: number } = {},
): Promise<SortirAnalyzeResult> {
  const note = (req.description || '').trim();
  const prompt = buildSortirVisionPrompt(note);
  const res = await visionFn(req.imageDataUrl, prompt, {
    json: true,
    temperature: 0.2,
    maxTokens: 1200,
    ...(opts.timeoutMs !== undefined ? { timeoutMs: opts.timeoutMs } : {}),
    validate: (text) => void parseSortirVisionReply(text),
  });

  const d = parseSortirVisionReply(res.text);
  if (!d.supported) {
    return {
      outcome: {
        status: 'unsupported',
        warnings: d.warnings,
        reason: d.composition_estimate || 'Gambar tidak menunjukkan barang fisik yang dapat dianalisis.',
      },
      path: 'llm',
    };
  }

  const normalizedCat = normalizeMaterialCategory(d.material_category);
  const detectedObjects = d.detected_objects;
  const visibleConditions = [...d.visible_conditions];
  if (note) visibleConditions.push(`Catatan pengguna: ${note}`);

  const evidence = [note, d.item_name, normalizedCat, d.composition_estimate, ...detectedObjects, ...visibleConditions].join(' ');
  const warnings = Array.from(new Set([...d.warnings, ...safetyWarnings(evidence)]));

  if (normalizedCat === 'unknown') {
    return {
      outcome: {
        status: 'done',
        scen: null,
        customScenario: null,
        low: true,
        warnings,
        limitations: [
          `Klasifikasi gambar dilakukan menggunakan ${res.provider} Vision (${res.model}).`,
          'Material belum dapat dipastikan dari gambar; silakan pilih kategori material secara manual.',
        ],
        noteText: d.composition_estimate || 'Kategori material belum dapat dipastikan dari foto.',
      },
      path: 'llm',
    };
  }

  const threshold = visionConfidenceThreshold();
  const roundedConf = Math.round(d.confidence ?? 0);
  const lowConfidence = roundedConf < threshold;
  const mixed = normalizedCat === 'Lainnya / Campuran';
  const needsManualReview = lowConfidence || mixed;

  const reviewNote = lowConfidence
    ? `Confidence ${roundedConf}% berada di bawah ambang ${threshold}% — verifikasi material secara manual sebelum dipilah atau dijual.`
    : mixed
      ? 'Material campuran — verifikasi komponen bahan secara manual sebelum dipilah atau dijual.'
      : '';
  const limitations = [
    `Klasifikasi gambar dilakukan menggunakan ${res.provider} Vision (${res.model}).`,
    'Confidence merupakan estimasi keyakinan model dan belum dikalibrasi secara statistik.',
    'Komposisi kimia, ketebalan, kebersihan, dan kekuatan struktur barang tidak dapat dipastikan hanya melalui foto.',
    ...(reviewNote ? [reviewNote] : []),
  ];
  const confNote =
    'Confidence merupakan estimasi keyakinan visual dari Vision API dan bukan probabilitas yang telah dikalibrasi secara statistik.' +
    (reviewNote ? ' ' + reviewNote : '');

  const built = buildScenarioFromLlm(
    {
      supported: true,
      item_name: d.item_name || 'Barang tidak teridentifikasi secara spesifik',
      material_category: normalizedCat,
      composition_estimate: d.composition_estimate || 'Komposisi material belum dapat dipastikan.',
      detected_objects: detectedObjects,
      visible_conditions: visibleConditions.length ? visibleConditions : ['Perlu pemeriksaan kondisi fisik secara langsung'],
      limitations,
      confidence: roundedConf,
      confidence_note: confNote,
      warnings,
      vision_provider: res.provider,
      vision_backbone: res.model,
      needs_manual_review: needsManualReview,
      crisp_dm_version: CRISP_DM_SPEC.version,
      upcycle_ideas: [],
      marketplace_search_terms: [],
    },
    note,
    'llm',
  );
  if (built.low || !built.scenario) {
    return { outcome: { status: 'done', scen: null, customScenario: null, low: true, warnings, limitations }, path: 'llm' };
  }

  return {
    outcome: { status: 'done', scen: null, customScenario: built.scenario, low: false },
    path: 'llm',
  };
}
