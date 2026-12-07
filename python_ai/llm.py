"""Klien Groq & Gemini bersama untuk sortir.py (vision) dan listing.py (teks).

Fitur:
- Rotasi API key round-robin + cooldown per key (quota / auth / error server).
- Timeout per panggilan dan satu anggaran waktu (``Deadline``) per request lintas semua
  key dan provider, agar respons selesai sebelum deadline pemanggil Next.js.
- Fallback provider Groq -> Gemini (Gemini didahulukan bila semua key Groq sedang cooldown).
- Tidak ada retry otomatis dari SDK (``max_retries=0`` untuk Groq; Gemini tanpa retry_options).
"""
from __future__ import annotations

import json
import logging
import re
import threading
import time
from dataclasses import dataclass
from typing import Any, Callable

from google import genai
from google.genai import types as genai_types
from groq import Groq

from python_ai.config import settings

logger = logging.getLogger("python_ai")

# Sisa waktu minimum agar sebuah percobaan panggilan provider masih layak dimulai.
MIN_ATTEMPT_SEC = 1.5


class ProviderError(RuntimeError):
    """Semua provider/key gagal atau tidak ada key yang terkonfigurasi."""


class BudgetExhausted(ProviderError):
    """Anggaran waktu request habis sebelum ada provider yang berhasil."""


class Deadline:
    """Satu anggaran waktu per request (monotonic)."""

    def __init__(self, seconds: float):
        self._end = time.monotonic() + max(0.0, float(seconds))

    def remaining(self) -> float:
        return max(0.0, self._end - time.monotonic())


# ==========================================================
# KLASIFIKASI ERROR -> DURASI COOLDOWN KEY
# ==========================================================

# Hanya frasa quota/rate-limit yang spesifik (bukan sembarang kata "exceeded"/"quota").
_QUOTA_RE = re.compile(
    r"rate[_ -]?limit|quota[_ ]?exceeded|exceeded\s+(?:your\s+)?(?:current\s+)?quota|"
    r"resource[_ ]?exhausted|insufficient[_ ]?quota|too\s+many\s+requests|"
    r"tokens?\s+per\s+(?:day|minute|hour)|requests?\s+per\s+(?:day|minute)|credit\s+balance",
    re.IGNORECASE,
)
_DAILY_QUOTA_RE = re.compile(
    r"tokens?\s+per\s+day|requests?\s+per\s+day|\btpd\b|\brpd\b|daily\s+limit|insufficient[_ -]?quota|credit\s+balance",
    re.IGNORECASE,
)
_AUTH_RE = re.compile(
    r"invalid[_ -]?api[_ -]?key|api[_ ]?key[_ ]?invalid|api\s+key\s+not\s+valid|"
    r"permission[_ ]?denied|unauthenticated|unauthorized",
    re.IGNORECASE,
)
_RETRY_MIN_SEC_RE = re.compile(
    r"(?:try again in|retry(?: after| in|Delay)?[:\s\"]*)\s*(\d+)\s*m(?:in(?:utes?)?)?\s*(\d+(?:\.\d+)?)?\s*s",
    re.IGNORECASE,
)
_RETRY_SEC_RE = re.compile(
    r"(?:try again in|retry(?: after| in|Delay)?[:\s\"]*)\s*(\d+(?:\.\d+)?)\s*(ms|s|sec|seconds?)\b",
    re.IGNORECASE,
)
_KEY_LIKE_RE = re.compile(r"(?:gsk_|AIza)[A-Za-z0-9_\-]{8,}")


def parse_retry_after_seconds(message: str | None = None, headers: Any = None) -> float | None:
    if headers:
        for hname in ("retry-after", "x-ratelimit-reset-tokens", "x-ratelimit-reset-requests"):
            try:
                val = headers.get(hname)
            except Exception:
                val = None
            if val is not None:
                sval = str(val).strip()
                try:
                    num = float(sval)
                    if num >= 0:
                        return num
                except ValueError:
                    parsed = parse_retry_after_seconds(sval, None)
                    if parsed is not None:
                        return parsed
    if not message:
        return None
    m_min = _RETRY_MIN_SEC_RE.search(message)
    if m_min:
        total = float(m_min.group(1) or 0) * 60.0 + float(m_min.group(2) or 0)
        if total > 0:
            return total
    m_sec = _RETRY_SEC_RE.search(message)
    if m_sec:
        val = float(m_sec.group(1))
        if val > 0:
            return val / 1000.0 if m_sec.group(2).lower() == "ms" else val
    return None


def _status_code(exc: Exception | None) -> int | None:
    if exc is None:
        return None
    for attr in ("status_code", "code"):
        val = getattr(exc, attr, None)
        if isinstance(val, int):
            return val
    return None


def _is_timeout(exc: Exception) -> bool:
    return isinstance(exc, TimeoutError) or "timeout" in type(exc).__name__.lower()


def classify_exception_cooldown(
    exc: Exception | None = None,
    status_code: int | None = None,
    message: str | None = None,
    headers: Any = None,
) -> float:
    """Durasi cooldown (detik) untuk sebuah API key. 0.0 berarti key tetap dianggap sehat."""
    msg = (message or (str(exc) if exc else ""))[:500]
    code = status_code if status_code is not None else _status_code(exc)
    if headers is None and exc is not None:
        headers = getattr(getattr(exc, "response", None), "headers", None)

    quota_hit = code in (402, 413, 429) or bool(_QUOTA_RE.search(msg))
    auth_hit = code in (401, 403) or bool(_AUTH_RE.search(msg))

    if auth_hit and not quota_hit:
        return 300.0
    if quota_hit:
        wait = parse_retry_after_seconds(msg, headers)
        if wait and wait > 0:
            return min(600.0, max(15.0, wait))
        return 300.0 if _DAILY_QUOTA_RE.search(msg) else 60.0
    if code is not None and code >= 500:
        return 15.0
    if code is not None and 400 <= code < 500:
        return 0.0  # kesalahan request/model, bukan masalah key
    if isinstance(exc, ValueError):
        return 0.0
    return 15.0  # error koneksi / tak dikenal


def redact(text: str, limit: int = 240) -> str:
    """Hapus API key dari teks error sebelum dicatat ke log."""
    out = text or ""
    for key in (*settings.groq_api_keys, *settings.gemini_api_keys):
        if key:
            out = out.replace(key, "***")
    return _KEY_LIKE_RE.sub("***", out)[:limit]


def extract_json_object(raw_text: str | None) -> dict:
    """Ambil objek JSON dari teks LLM (toleran terhadap code fence / teks di sekitarnya)."""
    if not raw_text or not raw_text.strip():
        raise ValueError("Respons AI kosong.")
    cleaned = raw_text.strip()
    if cleaned.startswith("```"):
        cleaned = re.sub(r"^```(?:json)?\s*", "", cleaned, flags=re.IGNORECASE)
        cleaned = re.sub(r"```\s*$", "", cleaned).strip()
    try:
        data = json.loads(cleaned)
    except json.JSONDecodeError:
        start, end = cleaned.find("{"), cleaned.rfind("}")
        if start == -1 or end <= start:
            raise ValueError("Respons AI bukan JSON yang valid.")
        try:
            data = json.loads(cleaned[start : end + 1])
        except json.JSONDecodeError as exc:
            raise ValueError("Respons AI bukan JSON yang valid.") from exc
    if not isinstance(data, dict):
        raise ValueError("Struktur respons AI tidak valid.")
    return data


# ==========================================================
# POOL ROTASI KEY
# ==========================================================

class _RotatingPool:
    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._cursor = 0
        self._cooldowns: dict[str, float] = {}

    def order_keys(self, keys: list[str]) -> list[str]:
        if len(keys) <= 1:
            return list(keys)
        now = time.monotonic()
        with self._lock:
            start = self._cursor % len(keys)
            self._cursor = (self._cursor + 1) % len(keys)
            rotated = [keys[(start + i) % len(keys)] for i in range(len(keys))]
            healthy: list[str] = []
            cooling: list[tuple[float, str]] = []
            for k in rotated:
                until = self._cooldowns.get(k, 0.0)
                if until > now:
                    cooling.append((until, k))
                else:
                    self._cooldowns.pop(k, None)
                    healthy.append(k)
            cooling.sort(key=lambda x: x[0])
            return healthy + [k for _, k in cooling]

    def healthy_keys(self, keys: list[str]) -> list[str]:
        now = time.monotonic()
        with self._lock:
            return [k for k in keys if self._cooldowns.get(k, 0.0) <= now]

    def has_healthy_key(self, keys: list[str]) -> bool:
        now = time.monotonic()
        with self._lock:
            return any(self._cooldowns.get(k, 0.0) <= now for k in keys)

    def mark_cooldown(self, key: str, duration_sec: float) -> None:
        if duration_sec <= 0:
            return
        with self._lock:
            self._cooldowns[key] = time.monotonic() + max(1.0, duration_sec)

    def clear(self, key: str) -> None:
        with self._lock:
            self._cooldowns.pop(key, None)


groq_pool = _RotatingPool()
gemini_pool = _RotatingPool()


# ==========================================================
# PANGGILAN PROVIDER
# ==========================================================

def groq_chat(api_key: str, timeout: float, *, model: str, messages: list[dict], temperature: float, max_tokens: int) -> str:
    client = Groq(api_key=api_key, timeout=timeout, max_retries=0)
    try:
        response = client.chat.completions.create(
            model=model,
            messages=messages,
            temperature=temperature,
            max_completion_tokens=max_tokens,
            response_format={"type": "json_object"},
        )
    finally:
        client.close()
    return response.choices[0].message.content or ""


def gemini_generate(api_key: str, timeout: float, *, model: str, contents: Any, temperature: float) -> str:
    # HttpOptions.timeout dalam MILIDETIK (google-genai mengonversinya ke detik untuk httpx).
    # retry_options tidak diisi -> google-genai tidak melakukan retry.
    client = genai.Client(
        api_key=api_key,
        http_options=genai_types.HttpOptions(timeout=max(1000, int(timeout * 1000))),
    )
    response = client.models.generate_content(
        model=model,
        contents=contents,
        config=genai_types.GenerateContentConfig(
            temperature=temperature,
            response_mime_type="application/json",
        ),
    )
    return response.text or ""


@dataclass
class ProviderSpec:
    name: str
    model: str
    keys: list[str]
    pool: _RotatingPool
    call: Callable[[str, float], str]  # (api_key, timeout_sec) -> teks mentah
    call_timeout: float


def run_with_fallback(
    specs: list[ProviderSpec],
    parse: Callable[[str], dict],
    deadline: Deadline,
) -> tuple[dict, str, str]:
    """Coba setiap provider/key berurutan dalam batas ``deadline``.

    Mengembalikan (hasil_parse, nama_provider, model). ``parse`` melempar ValueError bila
    output model tidak valid; hal itu dianggap masalah model (bukan key) sehingga langsung
    lanjut ke provider berikutnya tanpa cooldown.
    """
    available = [s for s in specs if s.keys]
    if not available:
        raise ProviderError("Tidak ada API key Groq/Gemini yang terkonfigurasi.")
    if len(available) > 1 and not available[0].pool.has_healthy_key(available[0].keys) \
            and available[1].pool.has_healthy_key(available[1].keys):
        available = [available[1], available[0], *available[2:]]

    # Putaran 1: hanya key yang sehat. Putaran 2 (hanya bila putaran 1 tidak mencoba apa pun):
    # satu key per provider yang paling cepat selesai cooldown.
    plans = [(spec, spec.pool.healthy_keys(spec.pool.order_keys(spec.keys))) for spec in available]
    if not any(keys for _, keys in plans):
        plans = [(spec, spec.pool.order_keys(spec.keys)[:1]) for spec in available]

    errors: list[str] = []
    for spec, keys in plans:
        for api_key in keys:
            timeout = min(spec.call_timeout, deadline.remaining())
            if timeout < MIN_ATTEMPT_SEC:
                logger.warning("Anggaran waktu habis. %s", " | ".join(errors))
                raise BudgetExhausted("Batas waktu analisis AI terlampaui.")
            try:
                raw = spec.call(api_key, timeout)
            except Exception as exc:  # noqa: BLE001 - error SDK beragam
                if _is_timeout(exc):
                    # Timeout karena anggaran dipotong bukan kesalahan key.
                    cooldown = 15.0 if timeout >= spec.call_timeout else 0.0
                else:
                    cooldown = classify_exception_cooldown(exc)
                spec.pool.mark_cooldown(api_key, cooldown)
                errors.append(f"{spec.name}: {type(exc).__name__}: {redact(str(exc))}")
                if cooldown <= 0 and not _is_timeout(exc):
                    break  # kesalahan request/model -> key lain akan gagal sama
                continue

            spec.pool.clear(api_key)
            try:
                return parse(raw), spec.name, spec.model
            except ValueError as exc:
                errors.append(f"{spec.name}: output tidak valid: {redact(str(exc))}")
                break

    logger.warning("Semua provider gagal: %s", " | ".join(errors))
    raise ProviderError("Semua provider AI gagal.")
