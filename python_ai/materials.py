"""Normalisasi nama kategori material ke daftar kanonik RUPA (tanpa dependensi berat).

Dipakai oleh sortir.py (output Vision LLM) dan crisp_dm_pipeline.py (nama folder dataset,
mis. "Lainnya - Campuran" karena "/" tidak boleh dipakai di nama folder).
"""
from __future__ import annotations

import re

from python_ai.config import settings

UNKNOWN = "unknown"
MIXED = "Lainnya / Campuran"

_SYNONYMS: dict[str, tuple[str, ...]] = {
    "Tekstil": (
        "tekstil", "textile", "textiles", "fabric", "kain", "cloth", "clothing", "pakaian",
        "baju", "katun", "cotton", "denim", "jeans", "wol", "wool", "polyester", "perca",
    ),
    "Plastik": (
        "plastik", "plastic", "plastics", "pet", "hdpe", "ldpe", "pp", "pvc", "polypropylene",
        "polyethylene", "polietilena", "akrilik", "acrylic", "styrofoam",
    ),
    "Kertas": ("kertas", "paper", "kardus", "cardboard", "karton", "carton", "koran", "newspaper"),
    "Kaca": ("kaca", "glass", "beling"),
    "Logam": (
        "logam", "metal", "metals", "besi", "iron", "steel", "baja", "aluminium", "aluminum",
        "kaleng", "tin", "tembaga", "copper", "kuningan", "brass", "seng", "stainless",
    ),
    "Kayu": ("kayu", "wood", "wooden", "timber", "bambu", "bamboo", "rotan", "rattan", "triplek", "plywood"),
    "Karet": ("karet", "rubber", "ban", "tire", "tyre", "lateks", "latex"),
    MIXED: (
        "lainnya", "campuran", "campur", "mixed", "mix", "other", "others", "composite",
        "komposit", "lain lain", "lain",
    ),
}

_UNKNOWN_PHRASES = ("unknown", "tidak diketahui", "belum diketahui", "tidak jelas", "n a", "none")


def _fold(text: str) -> str:
    return re.sub(r"[^a-z0-9]+", " ", (text or "").casefold()).strip()


_CANONICAL_BY_FOLD = {_fold(c): c for c in settings.material_categories}


def normalize_material_category(raw: object) -> str:
    """Kembalikan salah satu ``settings.material_categories`` atau ``"unknown"``.

    Aturan: cocok persis (abaikan huruf besar/kecil & tanda baca) → sinonim per token.
    Bila sinonim lebih dari satu kategori terdeteksi (mis. "plastik dan logam") → "Lainnya / Campuran".
    """
    if not isinstance(raw, str):
        return UNKNOWN
    folded = _fold(raw)
    if not folded:
        return UNKNOWN
    if folded in _CANONICAL_BY_FOLD:
        return _CANONICAL_BY_FOLD[folded]
    if any(folded == p or folded.startswith(p + " ") for p in _UNKNOWN_PHRASES):
        return UNKNOWN

    padded = f" {folded} "
    hits = {cat for cat, words in _SYNONYMS.items() if any(f" {w} " in padded for w in words)}
    if not hits:
        return UNKNOWN
    if len(hits) == 1:
        return next(iter(hits))
    return MIXED
