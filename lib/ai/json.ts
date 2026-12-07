/**
 * Satu-satunya helper untuk membaca JSON dari balasan LLM.
 * Toleran terhadap pagar ```json … ``` dan teks pengantar di sekitar objek; tidak pernah melempar.
 * (Body request HTTP dibaca ketat lewat `readJsonBody` di `lib/ai/request.ts`.)
 */
export function extractJsonObject(rawText: string): unknown {
  const cleaned = (rawText || '').trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/i, '').trim();
  try {
    return JSON.parse(cleaned);
  } catch {
    const start = cleaned.indexOf('{');
    const end = cleaned.lastIndexOf('}');
    if (start !== -1 && end > start) {
      try {
        return JSON.parse(cleaned.slice(start, end + 1));
      } catch {
        return undefined;
      }
    }
    return undefined;
  }
}
