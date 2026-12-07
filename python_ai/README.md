# RUPA AI — Layanan Python (AI Sortir & AI Listing) + Pipeline CRISP-DM offline

Folder ini berisi dua hal yang terpisah:

1. **Server API** (`server.py`, `sortir.py`, `listing.py`, `llm.py`, `materials.py`, `safety.py`, `config.py`)
   yang dipanggil Next.js lewat `PYTHON_AI_URL`.
   - **AI Sortir** memperkirakan material dari foto memakai **Vision LLM**: Groq Vision (utama) lalu
     Gemini Vision (cadangan). **Tidak ada classifier Computer Vision lokal yang dipakai saat inferensi.**
     Confidence adalah estimasi yang dilaporkan sendiri oleh model (`calibrated: false`,
     `confidence_source: "vision_llm"`), bukan probabilitas terkalibrasi. Hasil dengan confidence
     di bawah ambang (default 60%) atau kategori campuran/tidak dikenal ditandai `needs_manual_review`.
   - **AI Listing** membuat judul / deskripsi / kata kunci (sesuai `task`) memakai Groq Text lalu
     Gemini Text, dengan Safety Gate, Claim Review Gate, dan Price Comparables Gate (tanpa referensi harga otomatis).
2. **Pipeline CRISP-DM offline** (`crisp_dm_pipeline.py`, `classifier.py`) untuk eksperimen melatih
   classifier CV (EfficientNetV2-S default) dengan Temperature Scaling. Artefaknya **belum** disambungkan ke server.

## Persyaratan

- **Python >= 3.10**
- Server: `pip install -r python_ai/requirements.txt`
- Training (opsional, berat): `pip install -r python_ai/requirements-train.txt`

## Menjalankan server

```bash
python -m venv .venv
# Windows:
.venv\Scripts\activate
# macOS/Linux:
source .venv/bin/activate
pip install -r python_ai/requirements.txt

# dari root repo
uvicorn python_ai.server:app --host 127.0.0.1 --port 8000
```

Biarkan bind ke `127.0.0.1` kecuali server dilindungi token dan jaringan.

## Konfigurasi (`.env.local` / `.env` di root repo)

Urutan prioritas sama seperti Next.js: environment proses > `.env.local` > `.env`
(file dibaca dari root repo, tidak bergantung direktori kerja).

```env
PYTHON_AI_URL=http://127.0.0.1:8000
# Opsional tapi disarankan: shared secret. Bila diisi, semua endpoint kecuali /health
# mewajibkan header X-Rupa-AI-Token dengan nilai yang sama (Next.js harus mengirimnya).
PYTHON_AI_TOKEN=

GROQ_API_KEYS=kunci_groq_1,kunci_groq_2      # atau GROQ_API_KEY / GROQ_API_KEY_1..20
GEMINI_API_KEYS=kunci_gemini_1,kunci_gemini_2  # atau GEMINI_API_KEY / GEMINI_API_KEY_1..20

GROQ_CHAT_MODEL=openai/gpt-oss-120b     # teks (AI Listing)
GROQ_VISION_MODEL=qwen/qwen3.8-27b      # vision (AI Sortir)
GEMINI_TEXT_MODEL=gemini-3.8-flash
GEMINI_VISION_MODEL=gemini-3.8-flash

VISION_CONFIDENCE_THRESHOLD=60           # 0..1 juga diterima (dianggap pecahan)

# Anggaran waktu total per request (lintas semua key & provider), di bawah deadline Next.js
# (/api/sortir abort ~18 s, /api/listing-assist abort ~10 s).
SORTIR_TIME_BUDGET_SEC=15
LISTING_TIME_BUDGET_SEC=8
VISION_CALL_TIMEOUT_SEC=10               # maks per panggilan provider vision
TEXT_CALL_TIMEOUT_SEC=6                  # maks per panggilan provider teks
PYTHON_AI_MAX_BODY_BYTES=8388608         # body lebih besar ditolak 413
```

Rotasi key: round-robin; key yang terkena rate limit/quota (HTTP 429/402/413 atau pesan quota spesifik)
atau auth error di-cooldown sementara. SDK tidak melakukan retry otomatis.

## Endpoint

| Method | Path | Keterangan |
|---|---|---|
| GET | `/health` | Status, `classifier_used: false`, provider yang terkonfigurasi (tanpa token) |
| POST | `/api/sortir` | `{imageDataUrl?, description?}` → hasil sesuai `SortirLlmRawSchema` (`lib/ai/sortir-schema.ts`) |
| POST | `/api/listing-assist` | `{task: "titles"\|"description"\|"keywords", title?, draft?, matOrigin?, cond?, process?, dims?, tags?, price?}` |
| GET | `/crisp-dm/report` | Laporan pipeline offline (jika sudah dilatih) |

Kode status: 400 input kosong, 401 token salah, 413 body terlalu besar, 422 gambar/base64/body tidak valid,
503 semua provider gagal, 504 anggaran waktu habis. Pesan error ke klien bersifat umum; detail hanya di log server.

## Pipeline CRISP-DM offline (opsional)

1. Siapkan dataset di `python_ai/data/materials/<NamaKelas>/*.jpg` (atau set `MATERIALS_DIR`).
   Nama folder dipetakan ke kategori API: `Tekstil`, `Plastik`, `Kertas`, `Kaca`, `Logam`, `Kayu`,
   `Karet`, `Lainnya - Campuran` (→ `Lainnya / Campuran`).
2. `pip install -r python_ai/requirements-train.txt`
3. `python -m python_ai.crisp_dm_pipeline`
   - Split: StratifiedGroupKFold bertingkat → Train ~64% / Val ~16% / Test ~20% (bebas duplikat lintas split).
   - Backbone: `VISION_BACKBONE` (default `efficientnet_v2_s`; opsi `efficientnet_b0`, `convnext_tiny`,
     `resnet50`, `mobilenet_v3_large`).
   - Artefak & laporan ditulis ke `python_ai/models/` (atau `MODEL_DIR`).

Link dataset: https://drive.google.com/file/d/1uxPrY0X-I5PyGgIQWgpX26C0XiXwJf5j/view?usp=sharing
