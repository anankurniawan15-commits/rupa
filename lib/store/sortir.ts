'use client';
import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { safeStorage } from './storage';
import { SEED_PROFILE } from '@/lib/data';
import type { ActionKey, ScenarioKey, SortirScenario, SortirSource } from '@/types/ai';
import type { SavedAnalysis } from '@/types/user';

export type SortirStatus = 'idle' | 'preview' | 'loading' | 'unsupported' | 'error' | 'uploadChoice' | 'done';

export interface SortirFlow {
  step: number;
  maxStep: number;
  status: SortirStatus;
  src: SortirSource | null;
  scen: ScenarioKey | null;
  customScenario: SortirScenario | null;
  low: boolean;
  lowWarnings: string[];
  lowLimitations: string[];
  lowNote: string;
  unsupportedWarnings: string[];
  unsupportedReason: string;
  /** Material dipilih manual oleh pengguna (bukan hasil analisis). */
  picked: boolean;
  fileErr: string;
  errMsg: string;
  choiceReason: string;
  canRetry: boolean;
  manual: string;
  manualErr: string;
  loadIdx: number;
  action: ActionKey | null;
  openIdea: number;
  correcting: boolean;
}

export const sortirInit = (): SortirFlow => ({
  step: 1, maxStep: 1, status: 'idle', src: null, scen: null, customScenario: null, low: false,
  lowWarnings: [], lowLimitations: [], lowNote: '', unsupportedWarnings: [], unsupportedReason: '',
  picked: false, fileErr: '', errMsg: '', choiceReason: '', canRetry: false, manual: '', manualErr: '',
  loadIdx: 0, action: null, openIdea: 0, correcting: false,
});

interface SortirState {
  flow: SortirFlow;
  /** Hasil tersimpan (tanpa foto) — persisted. */
  saved: SavedAnalysis[];
  setFlow: (p: Partial<SortirFlow> | ((f: SortirFlow) => Partial<SortirFlow>)) => void;
  resetFlow: (keep?: Partial<SortirFlow>) => void;
  setSaved: (saved: SavedAnalysis[]) => void;
}

const ACTION_KEYS = ['diy', 'repair', 'sell', 'creator', 'recycle'] as const;
const isStrArr = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === 'string');

/** Skenario tersimpan dari versi lama masih bisa dibuka? (field wajib yang dibaca UI). */
function isUsableScenario(v: unknown): v is SortirScenario {
  if (!v || typeof v !== 'object') return false;
  const s = v as Partial<SortirScenario>;
  return (
    typeof s.item === 'string' &&
    typeof s.cat === 'string' &&
    typeof s.catLabel === 'string' &&
    isStrArr(s.cond) &&
    Array.isArray(s.ideas) &&
    typeof s.actions === 'object' &&
    s.actions !== null &&
    ACTION_KEYS.every((k) => Array.isArray(s.actions?.[k])) &&
    typeof s.rec === 'string'
  );
}

/** Normalisasi hasil tersimpan versi lama: entri rusak dibuang, skenario lama dilengkapi field baru. */
export function migrateSaved(raw: unknown): SavedAnalysis[] {
  if (!Array.isArray(raw)) return [];
  const out: SavedAnalysis[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const e = item as Partial<SavedAnalysis> & { customScenario?: unknown };
    if (typeof e.id !== 'string' || typeof e.title !== 'string') continue;
    const entry: SavedAnalysis = {
      id: e.id,
      title: e.title,
      date: typeof e.date === 'string' ? e.date : 'Disimpan sebelumnya',
      scen: typeof e.scen === 'string' ? e.scen : 'custom',
    };
    if (isUsableScenario(e.customScenario)) {
      const s = e.customScenario;
      entry.customScenario = {
        ...s,
        conf: typeof s.conf === 'number' && Number.isFinite(s.conf) ? s.conf : null,
        confLabel: typeof s.confLabel === 'string' ? s.confLabel : '',
        confNote: typeof s.confNote === 'string' ? s.confNote : '',
        warnings: isStrArr(s.warnings) ? s.warnings : [],
        similar: isStrArr(s.similar) ? s.similar : [],
        creators: isStrArr(s.creators) ? s.creators : [],
        tags: isStrArr(s.tags) ? s.tags : [],
        sellMat: typeof s.sellMat === 'string' ? s.sellMat : s.cat,
        sellDraft: typeof s.sellDraft === 'string' ? s.sellDraft : s.item,
      };
    }
    out.push(entry);
  }
  return out;
}

/** Naikkan bila bentuk `saved` berubah; `migrateSaved` menjaga entri lama tetap terbaca. */
const SORTIR_STORE_VERSION = 1;

export const useSortir = create<SortirState>()(
  persist(
    (set) => ({
      flow: sortirInit(),
      saved: SEED_PROFILE.saved,
      setFlow: (p) => set((s) => ({ flow: { ...s.flow, ...(typeof p === 'function' ? p(s.flow) : p) } })),
      resetFlow: (keep) => set({ flow: { ...sortirInit(), ...keep } }),
      setSaved: (saved) => set({ saved }),
    }),
    {
      name: 'rupa-sortir',
      storage: safeStorage,
      skipHydration: true,
      version: SORTIR_STORE_VERSION,
      partialize: (s) => ({ saved: s.saved }),
      migrate: (persisted) => {
        const saved = (persisted as { saved?: unknown } | null)?.saved;
        return { saved: saved === undefined ? SEED_PROFILE.saved : migrateSaved(saved) } as unknown as SortirState;
      },
      merge: (persisted, current) => ({
        ...current,
        saved: migrateSaved((persisted as { saved?: unknown } | null)?.saved ?? current.saved),
      }),
    },
  ),
);
