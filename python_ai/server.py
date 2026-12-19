"""FastAPI server yang menjembatani AI Sortir (Vision LLM) & AI Listing (Text LLM) ke Next.js RUPA.

Keamanan:
- Bind default 127.0.0.1 (lihat README).
- Bila env ``PYTHON_AI_TOKEN`` diisi, semua endpoint kecuali ``/health`` mewajibkan header
  ``X-Rupa-AI-Token`` yang sama (dibandingkan constant-time).
- Body lebih besar dari ``settings.max_body_bytes`` (default 8 MB) ditolak 413 sebelum dibaca.
- Detail error internal hanya dicatat di log server; klien menerima pesan umum.
"""
from __future__ import annotations

import base64
import binascii
import hmac
import json
import logging
from typing import Literal, Optional, Union

from fastapi import FastAPI, HTTPException, Request
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from PIL import Image, UnidentifiedImageError
from pydantic import BaseModel, Field

from python_ai.config import settings
from python_ai.listing import generate_listing
from python_ai.llm import BudgetExhausted, ProviderError, redact
from python_ai.sortir import analyze_item

logger = logging.getLogger("python_ai")
if not logger.handlers:
    _handler = logging.StreamHandler()
    _handler.setFormatter(logging.Formatter("%(asctime)s %(levelname)s %(name)s: %(message)s"))
    logger.addHandler(_handler)
    logger.setLevel(logging.INFO)

TOKEN_HEADER = "X-Rupa-AI-Token"
PUBLIC_PATHS = {"/health"}

MSG_BAD_IMAGE = "Gambar tidak valid atau rusak. Unggah foto JPG, PNG, atau WebP lain."
MSG_BAD_REQUEST = "Data permintaan tidak valid."
MSG_PROVIDER_FAILED = "Layanan AI sedang tidak tersedia. Coba lagi nanti."
MSG_TIMEOUT = "Analisis AI melebihi batas waktu. Coba lagi nanti."
MSG_INTERNAL = "Terjadi kesalahan pada layanan AI."

app = FastAPI(title="RUPA AI Service", version=settings.crisp_dm_version)
app.add_middleware(
    CORSMiddleware,
    allow_origins=["http://localhost:3000", "http://127.0.0.1:3000"],
    allow_methods=["GET", "POST"],
    allow_headers=["Content-Type", TOKEN_HEADER],
)


@app.middleware("http")
async def auth_and_size_guard(request: Request, call_next):
    if request.url.path not in PUBLIC_PATHS and request.method != "OPTIONS":
        if settings.ai_token:
            supplied = request.headers.get(TOKEN_HEADER, "")
            if not hmac.compare_digest(supplied.encode("utf-8"), settings.ai_token.encode("utf-8")):
                return JSONResponse(status_code=401, content={"detail": "Token layanan AI tidak valid."})

        if request.method in ("POST", "PUT", "PATCH"):
            length = request.headers.get("content-length")
            if length is None:
                if "chunked" in request.headers.get("transfer-encoding", "").lower():
                    return JSONResponse(status_code=411, content={"detail": "Header Content-Length wajib diisi."})
            else:
                try:
                    too_big = int(length) > settings.max_body_bytes
                except ValueError:
                    return JSONResponse(status_code=400, content={"detail": MSG_BAD_REQUEST})
                if too_big:
                    return JSONResponse(status_code=413, content={"detail": "Ukuran permintaan terlalu besar."})
    return await call_next(request)


@app.exception_handler(RequestValidationError)
async def validation_error_handler(request: Request, exc: RequestValidationError):
    # Jangan memantulkan input (bisa berisi data URL gambar berukuran MB) ke klien.
    logger.info("Validasi request gagal di %s: %d error", request.url.path, len(exc.errors()))
    return JSONResponse(status_code=422, content={"detail": MSG_BAD_REQUEST})


class SortirBody(BaseModel):
    imageDataUrl: Optional[str] = Field(default=None, max_length=8_000_000)
    description: Optional[str] = Field(default=None, max_length=2000)


class ListingBody(BaseModel):
    task: Literal["titles", "description", "keywords"] = "titles"
    title: Optional[str] = Field(default="", max_length=300)
    draft: Optional[str] = Field(default="", max_length=2000)
    matOrigin: Optional[str] = Field(default="", max_length=600)
    cond: Optional[str] = Field(default="", max_length=200)
    process: Optional[str] = Field(default="", max_length=1200)
    dims: Optional[str] = Field(default="", max_length=300)
    tags: list[str] = Field(default_factory=list, max_length=20)
    price: Optional[Union[str, int, float]] = None


def _decode_data_url(data_url: str) -> bytes:
    raw = data_url.split(",", 1)[1] if "," in data_url else data_url
    raw = "".join(raw.split())
    if not raw:
        raise ValueError("Data gambar kosong.")
    return base64.b64decode(raw, validate=True)


@app.get("/health")
def health():
    return {
        "status": "ok",
        "crisp_dm_version": settings.crisp_dm_version,
        # Server memakai Vision LLM (Groq -> Gemini); classifier CV lokal tidak dipakai saat inferensi.
        "classifier_used": False,
        "sortir_mode": "vision_llm",
        "vision_providers_configured": {
            "groq": bool(settings.groq_api_keys),
            "gemini": bool(settings.gemini_api_keys),
        },
        "auth_required": bool(settings.ai_token),
    }


@app.get("/crisp-dm/report")
def crisp_dm_report():
    if not settings.eval_report_path.exists():
        return {
            "status": "not_trained",
            "message": "Jalankan `python -m python_ai.crisp_dm_pipeline` untuk menghasilkan laporan CRISP-DM.",
        }
    return json.loads(settings.eval_report_path.read_text(encoding="utf-8"))


def _provider_http_error(exc: Exception) -> HTTPException:
    if isinstance(exc, BudgetExhausted):
        return HTTPException(status_code=504, detail=MSG_TIMEOUT)
    return HTTPException(status_code=503, detail=MSG_PROVIDER_FAILED)


@app.post("/api/sortir")
def api_sortir(body: SortirBody):
    if not (body.imageDataUrl or "").strip() and not (body.description or "").strip():
        raise HTTPException(status_code=400, detail="Masukkan gambar atau deskripsi barang.")
    try:
        image_bytes = _decode_data_url(body.imageDataUrl) if (body.imageDataUrl or "").strip() else None
        return analyze_item(image_bytes=image_bytes, description=body.description)
    except ProviderError as exc:
        logger.warning("Sortir: provider gagal (%s)", type(exc).__name__)
        raise _provider_http_error(exc) from exc
    except (ValueError, binascii.Error, UnidentifiedImageError, Image.DecompressionBombError) as exc:
        logger.info("Sortir: gambar/input ditolak (%s: %s)", type(exc).__name__, redact(str(exc), 160))
        raise HTTPException(status_code=422, detail=MSG_BAD_IMAGE) from exc
    except Exception as exc:  # noqa: BLE001
        logger.exception("Sortir: kesalahan tak terduga (%s)", type(exc).__name__)
        raise HTTPException(status_code=500, detail=MSG_INTERNAL) from exc


@app.post("/api/listing-assist")
def api_listing_assist(body: ListingBody):
    fields = body.model_dump(exclude={"task"})
    if not any(_s.strip() for _s in (body.title or "", body.draft or "", body.matOrigin or "")):
        raise HTTPException(status_code=400, detail="Isi judul, draf, atau asal material terlebih dahulu.")
    try:
        return generate_listing(body.task, fields)
    except ProviderError as exc:
        logger.warning("Listing: provider gagal (%s)", type(exc).__name__)
        raise _provider_http_error(exc) from exc
    except Exception as exc:  # noqa: BLE001
        logger.exception("Listing: kesalahan tak terduga (%s)", type(exc).__name__)
        raise HTTPException(status_code=500, detail=MSG_INTERNAL) from exc
