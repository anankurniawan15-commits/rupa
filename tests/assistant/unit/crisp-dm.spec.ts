import { expect, test } from '@playwright/test';
import {
  applySortirConfidenceGate,
  CRISP_DM_SPEC,
  pythonListingToResponse,
  pythonSortirToOutcome,
} from '@/lib/ai/crisp-dm';
import { buildScenarioFromLlm } from '@/lib/ai/sortir-schema';
import type { SortirOutcome } from '@/types/ai';

test('CRISP-DM gate: confidence >= 60 & cocok tidak wajib manual review; < 60 atau beda pendapat wajib review', () => {
  const base = buildScenarioFromLlm(
    {
      supported: true,
      item_name: 'Celana jeans',
      material_category: 'Tekstil',
      composition_estimate: 'Katun denim',
      visible_conditions: ['Pudar'],
      limitations: [],
      upcycle_ideas: [],
      marketplace_search_terms: ['denim'],
    },
    'jeans bekas',
    'llm',
  ).scenario!;

  const highMatch = applySortirConfidenceGate(base, { label: 'Tekstil', confidence: 84.3 });
  expect(highMatch.conf).toBe(84);
  expect(highMatch.needsManualReview).toBe(false);

  const lowMatch = applySortirConfidenceGate(base, { label: 'Tekstil', confidence: 52.1 });
  expect(lowMatch.conf).toBe(52);
  expect(lowMatch.needsManualReview).toBe(true);

  const mismatch = applySortirConfidenceGate(base, { label: 'Plastik', confidence: 91 });
  expect(mismatch.conf).toBeLessThan(CRISP_DM_SPEC.confidenceThreshold);
  expect(mismatch.needsManualReview).toBe(true);

  const noClassifier = applySortirConfidenceGate(base, null);
  expect(noClassifier.conf).toBeNull();
  expect(noClassifier.needsManualReview).toBe(true);
});

test('CRISP-DM bridge: pythonSortirToOutcome memetakan respons FastAPI ke SortirOutcome termasuk provider & text-only warnings', () => {
  const outcome = pythonSortirToOutcome(
    {
      supported: true,
      item_name: 'Toples kaca',
      material_category: 'Kaca',
      composition_estimate: 'Kaca bening',
      detected_objects: ['toples kaca', 'tutup logam'],
      visible_conditions: ['Utuh'],
      limitations: ['Ketebalan kaca tidak dapat dipastikan'],
      confidence: 78.4,
      classifier_prediction: 'Kaca',
      vision_provider: 'Groq',
      vision_backbone: 'qwen/qwen3.8-27b',
      needs_manual_review: false,
      crisp_dm_version: '1.0-crispdm',
    },
    'toples kaca',
  );
  expect(outcome?.status).toBe('done');
  const S = (outcome as Extract<SortirOutcome, { status: 'done' }>).customScenario!;
  expect(S.cat).toBe('Kaca');
  expect(S.conf).toBe(78);
  expect(S.needsManualReview).toBe(false);
  expect(S.visionProvider).toBe('Groq');
  expect(S.visionBackbone).toBe('qwen/qwen3.8-27b');
  expect(S.detectedObjects).toEqual(['toples kaca', 'tutup logam']);
  // Confidence Python = estimasi Vision LLM, tidak pernah "terkalibrasi" atau "CV" tanpa klaim eksplisit.
  expect(S.confLabel).toBe('Sedang (estimasi Vision LLM)');
  expect(S.confLabel).not.toMatch(/CV|Akurasi|terkalibrasi/);

  const textOnly = pythonSortirToOutcome(
    {
      supported: true,
      item_name: 'Barang berdasarkan deskripsi pengguna',
      material_category: 'unknown',
      composition_estimate: 'Material belum dapat dipastikan karena tidak terdapat gambar.',
      visible_conditions: ['pecahan kaca tajam'],
      limitations: ['Tidak ada gambar yang dianalisis menggunakan Vision API.'],
      warnings: ['Benda tajam: periksa retakan terlebih dahulu.'],
      confidence: null,
      needs_manual_review: true,
    },
    'pecahan kaca tajam',
  );
  expect(textOnly?.status).toBe('done');
  const low = textOnly as Extract<SortirOutcome, { status: 'done' }>;
  expect(low.low).toBe(true);
  expect(low.warnings?.some((w) => w.includes('Benda tajam'))).toBe(true);
  expect(low.noteText).toContain('tidak terdapat gambar');
});

test('CRISP-DM bridge: respons Python baru (tanpa classifier_prediction, confidence_source vision_llm) & teks panjang dipotong', () => {
  const outcome = pythonSortirToOutcome(
    {
      supported: true,
      item_name: 'Kemeja katun ' + 'panjang '.repeat(60),
      material_category: 'Tekstil',
      composition_estimate: 'Katun',
      visible_conditions: ['Pudar'],
      limitations: [],
      warnings: [],
      confidence: 91,
      calibrated: false,
      confidence_source: 'vision_llm',
      vision_provider: 'Gemini',
      vision_backbone: 'gemini-3.8-flash',
      needs_manual_review: false,
    },
    '',
  );
  expect(outcome?.status).toBe('done');
  const S = (outcome as Extract<SortirOutcome, { status: 'done' }>).customScenario!;
  expect(S.item.length).toBeLessThanOrEqual(120);
  expect(S.conf).toBe(91);
  expect(S.rec).toBe('diy');
  expect(S.confLabel).toBe('Tinggi (estimasi Vision LLM)');

  // material_category unknown walau ada foto → alur pilih material manual.
  const unknown = pythonSortirToOutcome({ supported: true, material_category: 'unknown', confidence: 40, calibrated: false }, '');
  expect(unknown?.status).toBe('done');
  expect((unknown as Extract<SortirOutcome, { status: 'done' }>).low).toBe(true);

  // Ambang memakai VISION_CONFIDENCE_THRESHOLD.
  const prev = process.env.VISION_CONFIDENCE_THRESHOLD;
  process.env.VISION_CONFIDENCE_THRESHOLD = '80';
  try {
    const gated = pythonSortirToOutcome({ supported: true, material_category: 'Kaca', confidence: 75, calibrated: false }, '');
    expect((gated as Extract<SortirOutcome, { status: 'done' }>).customScenario!.needsManualReview).toBe(true);
  } finally {
    if (prev === undefined) delete process.env.VISION_CONFIDENCE_THRESHOLD;
    else process.env.VISION_CONFIDENCE_THRESHOLD = prev;
  }
});

test('CRISP-DM Listing bridge: pemetaan respons Python, judul kepanjangan dipotong ke 70 karakter', () => {
  const mapped = pythonListingToResponse(
    {
      title: 'Tote Bag Denim Bekas',
      titles: ['Tote Bag Denim Bekas', 'Tas Saku Jeans', 'Tote Kanvas Denim ' + 'x'.repeat(100)],
      category: 'Tas dan Dompet',
      material_tags: ['denim bekas'],
      safety_warnings: [],
      claim_warnings: [],
      needs_claim_review: false,
      price_comparisons: [],
      price_reference_status: 'Membutuhkan minimal 3 listing pembanding valid.',
      text_provider: 'Groq',
      text_model: 'qwen/qwen3.8-27b',
      crisp_dm_version: '1.0-crispdm',
    },
    { task: 'titles', draft: 'tote denim bekas', matOrigin: 'denim', tags: [] },
  );
  expect(mapped?.task).toBe('titles');
  if (mapped?.task !== 'titles') throw new Error('task salah');
  expect(mapped.data.title).toBe('Tote Bag Denim Bekas');
  expect(mapped.data.recCat).toBe('Tas dan Dompet');
  expect(mapped.data.text_provider).toBe('Groq');
  expect(mapped.data.price_reference_status).toContain('minimal 3');
  expect(mapped.data.titles.every((t) => t.length <= 70)).toBe(true);
});
