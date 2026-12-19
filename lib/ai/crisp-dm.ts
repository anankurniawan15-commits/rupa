import { z } from 'zod';
import { SELL_CATEGORIES } from '@/lib/data';
import { safetyWarnings } from './safety';
import { buildScenarioFromLlm, SortirLlmRawSchema, visionConfidenceThreshold } from './sortir-schema';
import type { ListingAssistRequest } from './listing-llm';
import type { SortirOutcome, SortirScenario, TitleSuggestion } from '@/types/ai';

/**
 * Spesifikasi Deployment & Evaluasi CRISP-DM untuk RUPA AI.
 * Menyelaraskan fase Business Understanding (1), Evaluation (5), dan Deployment (6)
 * antara pipeline Python (`python_ai/`) dan Next.js API Routes.
 */
export const CRISP_DM_SPEC = {
  version: '1.0-crispdm',
  /** Nilai bawaan; nilai efektif dibaca dari VISION_CONFIDENCE_THRESHOLD lewat `visionConfidenceThreshold()`. */
  confidenceThreshold: 60,
  minMacroF1Target: 0.7,
  maxEceTarget: 0.12,
  minPriceComparables: 3,
  maxRequestLatencyMs: 15_000,
} as const;

export interface ClassifierPrediction {
  label: string;
  confidence: number;
  backbone?: string;
  calibrated?: boolean;
}

export { visionConfidenceThreshold };

/**
 * Phase 5/6 Deployment Gate untuk AI Sortir:
 *  - Skor berasal dari estimasi keyakinan Vision LLM (Groq/Gemini), bukan classifier CV terkalibrasi,
 *    kecuali `calibrated === true` dinyatakan eksplisit.
 *  - Bila label prediksi berbeda dengan kategori skenario, atau skor < ambang
 *    (VISION_CONFIDENCE_THRESHOLD, default 60), wajibkan verifikasi manual.
 *  - Tanpa skor sama sekali → `conf: null` dan verifikasi manual.
 */
export function applySortirConfidenceGate(
  scenario: SortirScenario,
  classifierPrediction?: ClassifierPrediction | null,
): SortirScenario {
  if (!classifierPrediction || !Number.isFinite(classifierPrediction.confidence)) {
    return {
      ...scenario,
      conf: null,
      needsManualReview: true,
    };
  }

  const threshold = visionConfidenceThreshold();
  const rawScore = Math.max(0, Math.min(100, Math.round(classifierPrediction.confidence)));
  const modelName = classifierPrediction.backbone?.trim() || 'Vision LLM';
  const isCalibrated = classifierPrediction.calibrated === true;
  const matches = classifierPrediction.label.trim().toLowerCase() === scenario.cat.trim().toLowerCase();

  if (matches) {
    const needsManualReview = rawScore < threshold;
    const syncedIdeas = scenario.ideas.map((idea, idx) => ({
      ...idea,
      matchScore: Math.max(68, Math.min(96, Math.round(rawScore * 0.35 + 62 - idx * 5))),
    }));
    if (!isCalibrated) {
      return {
        ...scenario,
        ideas: syncedIdeas,
        conf: rawScore,
        confLabel:
          rawScore >= 80
            ? 'Tinggi (estimasi Vision LLM)'
            : rawScore >= threshold
              ? 'Sedang (estimasi Vision LLM)'
              : 'Rendah — periksa manual',
        confNote: needsManualReview
          ? `Estimasi keyakinan ${modelName} (${rawScore}%) di bawah ambang ${threshold}% — periksa atau koreksi material secara manual.`
          : `Estimasi keyakinan visual dari ${modelName} (${rawScore}%), bukan probabilitas terkalibrasi. Tetap periksa kondisi fisik barang secara langsung.`,
        needsManualReview,
      };
    }

    return {
      ...scenario,
      ideas: syncedIdeas,
      conf: rawScore,
      confLabel: rawScore >= 80 ? 'Tinggi (terkalibrasi)' : rawScore >= threshold ? 'Sedang (terkalibrasi)' : 'Rendah',
      confNote: needsManualReview
        ? `Skor ${modelName} terkalibrasi (${rawScore}%) di bawah ambang ${threshold}% — perlu verifikasi manual.`
        : `Skor berasal dari model ${modelName} yang dinyatakan terkalibrasi.`,
      needsManualReview,
    };
  }

  const capped = Math.min(rawScore, threshold - 1);
  return {
    ...scenario,
    conf: capped,
    confLabel: 'Perlu verifikasi manual',
    confNote: `Prediksi (${scenario.cat}) dan ${modelName} (${classifierPrediction.label}) berbeda; silakan periksa atau koreksi material.`,
    needsManualReview: true,
  };
}

/**
 * Respons FastAPI `/api/sortir` (python_ai). Skema dasar sudah longgar (teks dipotong, bukan ditolak);
 * Tanpa `classifier_prediction`, confidence Python diperlakukan sebagai estimasi Vision LLM (tidak terkalibrasi).
 */
const PythonSortirResponseSchema = SortirLlmRawSchema.extend({
  calibrated: z.boolean().optional().catch(undefined),
  /** "vision_llm" pada python_ai terbaru. */
  confidence_source: z.string().optional().catch(undefined),
  /** Hanya ada bila classifier terpisah dipakai; bila ada dan berbeda kategori → gate verifikasi manual. */
  classifier_prediction: z.string().optional().catch(undefined),
});

export function pythonSortirToOutcome(rawJson: unknown, evidenceText: string): SortirOutcome | null {
  if (typeof rawJson !== 'object' || rawJson === null || Array.isArray(rawJson)) return null;
  const parsed = PythonSortirResponseSchema.safeParse(rawJson);
  if (!parsed.success) return null;
  const d = parsed.data;
  if (!d.supported) {
    return {
      status: 'unsupported',
      warnings: d.warnings,
      reason: d.composition_estimate,
    };
  }

  const built = buildScenarioFromLlm(d, evidenceText, 'llm');
  if (built.low || !built.scenario) {
    const mergedWarnings = Array.from(new Set([...d.warnings, ...safetyWarnings(evidenceText)]));
    return {
      status: 'done',
      scen: null,
      customScenario: null,
      low: true,
      warnings: mergedWarnings,
      limitations: d.limitations,
      noteText: d.composition_estimate,
    };
  }

  const mergedWarnings = Array.from(new Set([...(built.scenario.warnings || []), ...d.warnings]));
  const pred: ClassifierPrediction | null =
    typeof d.confidence === 'number'
      ? {
          label: d.classifier_prediction || built.scenario.cat,
          confidence: d.confidence,
          backbone: d.vision_backbone ? `${d.vision_provider ? d.vision_provider + ' ' : ''}${d.vision_backbone}` : undefined,
          calibrated: d.calibrated === true,
        }
      : null;

  const gated = applySortirConfidenceGate({ ...built.scenario, warnings: mergedWarnings }, pred);
  if (d.needs_manual_review === true) gated.needsManualReview = true;
  gated.detectedObjects = d.detected_objects.length ? d.detected_objects : gated.detectedObjects || [];
  gated.visionProvider = d.vision_provider ?? gated.visionProvider ?? null;
  gated.visionBackbone = d.vision_backbone ?? gated.visionBackbone ?? null;
  gated.crispDmVersion = d.crisp_dm_version || CRISP_DM_SPEC.version;
  if (d.confidence_note) {
    gated.confNote = `${d.confidence_note} ${gated.confNote}`.trim();
  }

  return { status: 'done', scen: null, customScenario: gated, low: false };
}

const lenientStr = (max: number) => z.string().transform((v) => v.trim().slice(0, max)).optional().catch(undefined);
const lenientStrArr = (maxItems: number, maxLen: number) =>
  z
    .array(z.unknown())
    .transform((a) =>
      a
        .filter((x): x is string => typeof x === 'string')
        .map((x) => x.trim().slice(0, maxLen))
        .filter(Boolean)
        .slice(0, maxItems),
    )
    .optional()
    .catch(undefined);

const PythonListingResponseSchema = z.object({
  title: lenientStr(70),
  titles: lenientStrArr(5, 70),
  category: lenientStr(60),
  material_tags: lenientStrArr(8, 36),
  description: lenientStr(1200),
  keywords: lenientStrArr(10, 40),
  safety_warnings: lenientStrArr(10, 260),
  claim_warnings: z
    .array(z.object({ phrase: z.string(), why: z.string() }))
    .optional()
    .catch(undefined),
  needs_claim_review: z.boolean().optional().catch(undefined),
  price_comparisons: z.array(z.unknown()).optional().catch(undefined),
  price_reference_status: lenientStr(200),
  text_provider: lenientStr(60),
  text_model: lenientStr(120),
  crisp_dm_version: lenientStr(40),
});

export function pythonListingToResponse(
  rawJson: unknown,
  req: ListingAssistRequest,
):
  | { task: 'titles'; data: TitleSuggestion; path: 'python_crispdm' }
  | {
      task: 'description';
      description: string;
      path: 'python_crispdm';
      meta?: {
        safety_warnings?: string[];
        claim_warnings?: { phrase: string; why: string }[];
        needs_claim_review?: boolean;
        text_provider?: string;
        text_model?: string;
        crisp_dm_version?: string;
      };
    }
  | {
      task: 'keywords';
      keywords: string[];
      path: 'python_crispdm';
      meta?: {
        text_provider?: string;
        text_model?: string;
        crisp_dm_version?: string;
      };
    }
  | null {
  const parsed = PythonListingResponseSchema.safeParse(rawJson);
  if (!parsed.success) return null;
  const d = parsed.data;

  if (req.task === 'titles') {
    const titles = (d.titles?.length ? d.titles : d.title ? [d.title] : []).slice(0, 4);
    if (!titles.length) return null;
    const lowerCat = (d.category || '').toLowerCase();
    const recCat =
      SELL_CATEGORIES.find((c) => c.toLowerCase() === lowerCat) ||
      SELL_CATEGORIES.find((c) => lowerCat && c.toLowerCase().includes(lowerCat)) ||
      '';
    const existing = new Set(req.tags.map((t) => t.toLowerCase()));
    const tags = (d.material_tags || []).map((t) => t.trim().toLowerCase()).filter((t) => t && !existing.has(t));
    return {
      task: 'titles',
      data: {
        title: d.title?.trim() || titles[0],
        titles,
        recCat,
        tags,
        safety_warnings: d.safety_warnings || [],
        claim_warnings: d.claim_warnings || [],
        needs_claim_review: d.needs_claim_review ?? Boolean((d.claim_warnings || []).length || (d.safety_warnings || []).length),
        price_comparisons: d.price_comparisons || [],
        price_reference_status: d.price_reference_status,
        text_provider: d.text_provider,
        text_model: d.text_model,
        crisp_dm_version: d.crisp_dm_version,
      },
      path: 'python_crispdm',
    };
  }

  if (req.task === 'description') {
    if (!d.description?.trim()) return null;
    return {
      task: 'description',
      description: d.description.trim(),
      path: 'python_crispdm',
      meta: {
        safety_warnings: d.safety_warnings || [],
        claim_warnings: d.claim_warnings || [],
        needs_claim_review: d.needs_claim_review,
        text_provider: d.text_provider,
        text_model: d.text_model,
        crisp_dm_version: d.crisp_dm_version,
      },
    };
  }

  if (!d.keywords?.length) return null;
  return {
    task: 'keywords',
    keywords: d.keywords.slice(0, 8),
    path: 'python_crispdm',
    meta: {
      text_provider: d.text_provider,
      text_model: d.text_model,
      crisp_dm_version: d.crisp_dm_version,
    },
  };
}
