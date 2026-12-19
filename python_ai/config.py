"""Konfigurasi RUPA AI + Definisi Phase 1 CRISP-DM (Business Understanding).

Urutan prioritas variabel lingkungan mengikuti Next.js:
  environment proses  >  .env.local  >  .env
Kedua file dibaca dari root repo (bukan dari direktori kerja saat server dijalankan).
"""
from __future__ import annotations

import os
from pathlib import Path

from dotenv import load_dotenv

PACKAGE_DIR = Path(__file__).resolve().parent
REPO_ROOT = PACKAGE_DIR.parent

# override=False: nilai yang sudah ada tidak ditimpa. Karena .env.local dimuat lebih dulu,
# .env.local menang atas .env, dan variabel environment proses menang atas keduanya.
load_dotenv(REPO_ROOT / ".env.local", override=False)
load_dotenv(REPO_ROOT / ".env", override=False)


def _env_str(name: str, default: str) -> str:
    return (os.getenv(name) or "").strip() or default


def _env_float(name: str, default: float) -> float:
    try:
        return float(_env_str(name, str(default)))
    except ValueError:
        return default


def _env_path(name: str, default: Path) -> Path:
    """Path dari env (relatif terhadap root repo) atau default (absolut, di bawah python_ai/)."""
    raw = (os.getenv(name) or "").strip()
    if not raw:
        return default
    p = Path(raw)
    return p if p.is_absolute() else (REPO_ROOT / p)


def _percent(value: float) -> float:
    """Ambang 0..1 (mis. 0.75) diperlakukan sebagai pecahan dan diubah ke persen."""
    return value * 100.0 if 0 < value <= 1 else value


class Settings:
    # ==========================================================
    # CRISP-DM PHASE 1: BUSINESS UNDERSTANDING & SUCCESS CRITERIA
    # ==========================================================
    crisp_dm_version: str = "1.0-crispdm"
    confidence_threshold: float = _percent(_env_float("CONFIDENCE_THRESHOLD", 60.0))
    vision_confidence_threshold: float = _percent(
        _env_float("VISION_CONFIDENCE_THRESHOLD", confidence_threshold)
    )
    min_macro_f1_target: float = 0.70
    max_ece_target: float = 0.12
    min_price_comparables: int = 3

    # ==========================================================
    # BATAS WAKTU (harus di bawah deadline pemanggil Next.js:
    # /api/sortir abort ~18 s, /api/listing-assist abort ~10 s)
    # ==========================================================
    sortir_time_budget_sec: float = _env_float("SORTIR_TIME_BUDGET_SEC", 15.0)
    listing_time_budget_sec: float = _env_float("LISTING_TIME_BUDGET_SEC", 8.0)
    vision_call_timeout_sec: float = _env_float("VISION_CALL_TIMEOUT_SEC", 10.0)
    text_call_timeout_sec: float = _env_float("TEXT_CALL_TIMEOUT_SEC", 6.0)

    # ==========================================================
    # KEAMANAN SERVER
    # ==========================================================
    # Jika diisi, semua endpoint kecuali /health mewajibkan header X-Rupa-AI-Token.
    ai_token: str = (os.getenv("PYTHON_AI_TOKEN") or "").strip()
    max_body_bytes: int = int(_env_float("PYTHON_AI_MAX_BODY_BYTES", 8 * 1024 * 1024))

    # ==========================================================
    # MODEL LLM (nama env sama dengan .env.example di root repo)
    # ==========================================================
    groq_chat_model: str = _env_str("GROQ_CHAT_MODEL", "openai/gpt-oss-120b")
    groq_vision_model: str = _env_str("GROQ_VISION_MODEL", "qwen/qwen3.8-27b")
    gemini_text_model: str = _env_str("GEMINI_TEXT_MODEL", "gemini-3.8-flash")
    gemini_vision_model: str = _env_str("GEMINI_VISION_MODEL", "gemini-3.8-flash")

    # ==========================================================
    # MODEL COMPUTER VISION (HANYA UNTUK PIPELINE TRAINING OFFLINE)
    # ==========================================================
    # Pilihan backbone: efficientnet_v2_s (default), efficientnet_b0,
    # convnext_tiny, resnet50, mobilenet_v3_large
    vision_backbone: str = _env_str("VISION_BACKBONE", "efficientnet_v2_s").lower()

    @staticmethod
    def _collect_keys(prefix: str) -> list[str]:
        seen: set[str] = set()
        out: list[str] = []
        raw_sources = [os.getenv(f"{prefix}_API_KEY", ""), os.getenv(f"{prefix}_API_KEYS", "")]
        raw_sources.extend(os.getenv(f"{prefix}_API_KEY_{i}", "") for i in range(1, 21))
        for raw in raw_sources:
            for part in (raw or "").replace(",", " ").replace(";", " ").split():
                k = part.strip()
                if k and k not in seen:
                    seen.add(k)
                    out.append(k)
        return out

    @property
    def groq_api_keys(self) -> list[str]:
        return self._collect_keys("GROQ")

    @property
    def gemini_api_keys(self) -> list[str]:
        return self._collect_keys("GEMINI")

    # ==========================================================
    # KONFIGURASI ARTIFACT MODEL & DATA (PHASE 2-6, TRAINING OFFLINE)
    # Default di bawah python_ai/; nilai env relatif dihitung dari root repo.
    # ==========================================================
    materials_dir: Path = _env_path("MATERIALS_DIR", PACKAGE_DIR / "data" / "materials")
    model_dir: Path = _env_path("MODEL_DIR", PACKAGE_DIR / "models")
    model_path: Path = _env_path("CLASSIFIER_PATH", model_dir / "material_classifier.pt")
    labels_path: Path = _env_path("LABELS_PATH", model_dir / "material_labels.json")
    metadata_path: Path = _env_path("METADATA_PATH", model_dir / "model_metadata.json")
    data_report_path: Path = model_dir / "crisp_dm_data_report.json"
    eval_report_path: Path = model_dir / "evaluation_report.json"

    # Kategori material kanonik (sama dengan SORTIR_MATERIAL_CATEGORIES di lib/ai/sortir-schema.ts).
    material_categories: tuple[str, ...] = (
        "Tekstil",
        "Plastik",
        "Kertas",
        "Kaca",
        "Logam",
        "Kayu",
        "Karet",
        "Lainnya / Campuran",
    )

    # Sama dengan SELL_CATEGORIES di lib/data/index.ts.
    sell_categories: tuple[str, ...] = (
        "Tas dan Dompet",
        "Pakaian",
        "Aksesori",
        "Dekorasi Rumah",
        "Furnitur",
        "Organizer dan Alat Tulis",
        "Bahan dan Material",
    )


settings = Settings()
