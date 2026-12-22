import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

export function formatDuration(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms) || ms < 0) return '-';
  if (ms < 1000) return `${Math.round(ms)}ms`;
  const s = ms / 1000;
  if (s < 60) return `${s.toFixed(1)}s`;
  const m = Math.floor(s / 60);
  const rem = Math.round(s % 60);
  return `${m}m ${rem}s`;
}

export function safeUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    const parsed = new URL(url);
    if (parsed.protocol === 'https:') {
      return parsed.toString();
    }
    return null;
  } catch {
    return null;
  }
}

export function formatDateShort(iso: string | null | undefined): string {
  if (!iso) return 'Unknown';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toISOString().slice(0, 10);
}

/**
 * Normalizes Unicode em-dashes and en-dashes to clean ASCII punctuation.
 * Numeric/code ranges (e.g. L1-L4, 2-4) use "-"; prose breaks use ": " or ", ".
 */
export function stripLongDashes(input: string): string {
  if (!input || (!input.includes('\u2014') && !input.includes('\u2013'))) {
    return input;
  }
  return input
    // En-dash between digits/alphanumeric range tokens -> ASCII hyphen
    .replace(/([A-Za-z0-9])\s*\u2013\s*([A-Za-z0-9])/g, '$1-$2')
    // Remaining spaced em-dashes / en-dashes -> ": " (or ", " after clause starters)
    .replace(/\s+\u2014\s+/g, ': ')
    .replace(/\s+\u2013\s+/g, ' - ')
    // Tight em-dash / en-dash between words
    .replace(/\u2014/g, ': ')
    .replace(/\u2013/g, '-');
}

/**
 * Recursively strips long dashes from guide objects while preserving verbatim `excerpt` strings.
 */
export function stripLongDashesDeep<T>(value: T, keyName?: string): T {
  if (keyName === 'excerpt') return value;
  if (typeof value === 'string') return stripLongDashes(value) as T;
  if (Array.isArray(value)) {
    return value.map((item) => stripLongDashesDeep(item)) as T;
  }
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = stripLongDashesDeep(v, k);
    }
    return out as T;
  }
  return value;
}

/**
 * Pure display sanitizer: converts raw provider HTTP/JSON rate-limit dumps
 * (such as truncated Groq HTTP 429 payloads containing org_... IDs) into clean
 * human-readable copy without altering underlying DB records.
 */
export function sanitizeDisplayMessage(input: string | null | undefined): string {
  if (!input) return '';
  const raw = stripLongDashes(input);
  if (/(?:Groq|Gemini)\s+HTTP\s+429/i.test(raw) || (/"error"\s*:\s*\{/.test(raw) && /rate limit|429/i.test(raw))) {
    return 'Provider rate limit (HTTP 429) hit during fallback; affected details are marked UNKNOWN with steps to verify.';
  }
  if (/(?:Groq|Gemini)\s+HTTP\s+(?:500|502|503|504)/i.test(raw)) {
    return 'Upstream model service was temporarily unavailable during synthesis; affected details are marked UNKNOWN.';
  }
  // Strip any stray raw org IDs or truncated JSON error blobs
  return raw
    .replace(/\s*:\s*\{"error"[\s\S]*$/, '.')
    .replace(/\borganization\s+`?org_[a-zA-Z0-9]+`?/gi, 'the API organization')
    .replace(/\borg_[a-zA-Z0-9]{12,}\b/g, '[redacted-org]')
    .trim();
}
