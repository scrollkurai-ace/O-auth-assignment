/**
 * Shared secret redactor for logs, probe outputs, errors, and generated guides.
 * Never returns raw API keys, Bearer tokens, JWTs, or client_secret query/body values.
 */
export function redactSecrets(input: string): string {
  if (!input) return input;
  let out = input
    .replace(/AIza[0-9A-Za-z_-]{20,}/g, '[REDACTED_GEMINI_KEY]')
    .replace(/AQ\.[0-9A-Za-z._-]{20,}/g, '[REDACTED_GEMINI_KEY]')
    .replace(/gsk_[0-9A-Za-z_-]{20,}/g, '[REDACTED_GROQ_KEY]')
    .replace(/tvly-[0-9A-Za-z._-]{12,}/g, '[REDACTED_TAVILY_KEY]')
    .replace(/\bak_[0-9A-Za-z_-]{12,}/g, '[REDACTED_COMPOSIO_KEY]')
    .replace(/sb_(?:secret|publishable)_[0-9A-Za-z_-]{16,}/g, '[REDACTED_SUPABASE_KEY]')
    .replace(/eyJ[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}/g, '[REDACTED_JWT]')
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]{12,}/gi, 'Bearer [REDACTED_TOKEN]')
    .replace(
      /\b(sk|ghp|gho|ghu|ghs|xoxb|xoxp|xoxa|glpat|pk_live|sk_live)[-_][A-Za-z0-9_-]{10,}/g,
      '[REDACTED_TOKEN]'
    )
    .replace(/\borg_[0-9A-Za-z]{8,}\b/g, '[REDACTED_ORG_ID]')
    .replace(
      /(client_secret|api_key|access_token|refresh_token|authorization)(\s*[:=]\s*["']?)([^\s"'&,;}{)]{4,})/gi,
      '$1$2[REDACTED_SECRET]'
    );

  // Also scrub exact values of configured env secrets if they happen to appear verbatim
  if (typeof process !== 'undefined' && process.env) {
    for (const envName of [
      'GEMINI_API_KEY',
      'GOOGLE_API_KEY',
      'GROQ_API_KEY',
      'SUPABASE_SERVICE_ROLE_KEY',
      'NEXT_PUBLIC_SUPABASE_ANON_KEY',
      'TAVILY_API_KEY',
      'COMPOSIO_API_KEY',
      'TURSO_AUTH_TOKEN',
    ] as const) {
      const val = process.env[envName]?.trim();
      if (val && val.length >= 8 && out.includes(val)) {
        out = out.split(val).join(`[REDACTED_${envName}]`);
      }
    }
  }

  return out;
}

export function redactDeep<T>(value: T): T {
  if (typeof value === 'string') {
    return redactSecrets(value) as T;
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactDeep(item)) as T;
  }
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = redactDeep(v);
    }
    return out as T;
  }
  return value;
}
