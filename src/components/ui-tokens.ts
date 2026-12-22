import React from 'react';
import type {
  AuthType,
  ConceptKey,
  DifficultyTier,
  EvidenceTag,
  Gotcha,
  GuideProvenance,
  ManagedAuthCheck,
  Prerequisite,
  ReadinessRung,
  StepOwner,
} from '@/lib/schema';

export const EVIDENCE_STYLES: Record<
  EvidenceTag,
  {
    label: string;
    bg: string;
    text: string;
    border: string;
    dot: string;
    description: string;
  }
> = {
  TESTED: {
    label: 'TESTED',
    bg: 'bg-emerald-50 dark:bg-emerald-500/15',
    text: 'text-emerald-700 dark:text-emerald-300',
    border: 'border-emerald-200 dark:border-emerald-500/30',
    dot: 'bg-emerald-500 dark:bg-emerald-400',
    description: 'Verified directly via a live unauthenticated read-only HTTP/discovery probe.',
  },
  OFFICIAL: {
    label: 'OFFICIAL',
    bg: 'bg-indigo-50 dark:bg-indigo-500/15',
    text: 'text-indigo-700 dark:text-indigo-300',
    border: 'border-indigo-200 dark:border-indigo-500/30',
    dot: 'bg-indigo-500 dark:bg-indigo-400',
    description: 'Verbatim excerpt from the provider official developer documentation.',
  },
  THIRD_PARTY: {
    label: 'THIRD_PARTY',
    bg: 'bg-amber-50 dark:bg-amber-500/15',
    text: 'text-amber-800 dark:text-amber-300',
    border: 'border-amber-200 dark:border-amber-500/30',
    dot: 'bg-amber-500 dark:bg-amber-400',
    description: 'From a non-provider source (e.g., Composio docs, engineering guide, or blog).',
  },
  INFERRED: {
    label: 'INFERRED',
    bg: 'bg-violet-50 dark:bg-violet-500/15',
    text: 'text-violet-700 dark:text-violet-300',
    border: 'border-violet-200 dark:border-violet-500/30',
    dot: 'bg-violet-500 dark:bg-violet-400',
    description: 'Logical inference from verified facts: explicitly labeled with reasoning.',
  },
  UNKNOWN: {
    label: 'UNKNOWN',
    bg: 'bg-slate-100 dark:bg-slate-500/15',
    text: 'text-slate-700 dark:text-slate-300',
    border: 'border-slate-300 dark:border-slate-500/30',
    dot: 'bg-slate-400',
    description: 'Not published or blocked from automated verification: includes how to verify.',
  },
};

export const DIFFICULTY_STYLES: Record<
  DifficultyTier,
  {
    bg: string;
    text: string;
    border: string;
    ring: string;
    topBar: string;
    headerTint: string;
    description: string;
  }
> = {
  Instant: {
    bg: 'bg-emerald-50 dark:bg-emerald-500/15',
    text: 'text-emerald-700 dark:text-emerald-300',
    border: 'border-emerald-200 dark:border-emerald-500/30',
    ring: 'ring-emerald-500/20 dark:ring-emerald-500/25',
    topBar: 'bg-emerald-500',
    headerTint: 'bg-gradient-to-r from-emerald-50/80 via-teal-50/30 to-transparent dark:from-emerald-500/12 dark:via-teal-500/5 dark:to-transparent',
    description: 'Self-serve with zero OAuth review gates (e.g. API key / token auth).',
  },
  Easy: {
    bg: 'bg-sky-50 dark:bg-sky-500/15',
    text: 'text-sky-700 dark:text-sky-300',
    border: 'border-sky-200 dark:border-sky-500/30',
    ring: 'ring-sky-500/20 dark:ring-sky-500/25',
    topBar: 'bg-sky-500',
    headerTint: 'bg-gradient-to-r from-sky-50/85 via-cyan-50/30 to-transparent dark:from-sky-500/12 dark:via-cyan-500/5 dark:to-transparent',
    description: 'Self-serve OAuth app creation with zero verification or audit gates.',
  },
  Moderate: {
    bg: 'bg-amber-50 dark:bg-amber-500/15',
    text: 'text-amber-800 dark:text-amber-300',
    border: 'border-amber-200 dark:border-amber-500/30',
    ring: 'ring-amber-500/20 dark:ring-amber-500/25',
    topBar: 'bg-amber-500',
    headerTint: 'bg-gradient-to-r from-amber-50/85 via-orange-50/25 to-transparent dark:from-amber-500/12 dark:via-orange-500/4 dark:to-transparent',
    description: 'One or more friction gates active (review, demo video, domain, paid tier, or admin consent).',
  },
  Hard: {
    bg: 'bg-orange-50 dark:bg-orange-500/15',
    text: 'text-orange-800 dark:text-orange-300',
    border: 'border-orange-200 dark:border-orange-500/30',
    ring: 'ring-orange-500/20 dark:ring-orange-500/25',
    topBar: 'bg-orange-500',
    headerTint: 'bg-gradient-to-r from-orange-50/85 via-rose-50/25 to-transparent dark:from-orange-500/12 dark:via-rose-500/4 dark:to-transparent',
    description: 'Security assessment (e.g. CASA) or full manual review + video + domain stack required.',
  },
  Gated: {
    bg: 'bg-rose-50 dark:bg-rose-500/15',
    text: 'text-rose-700 dark:text-rose-300',
    border: 'border-rose-200 dark:border-rose-500/30',
    ring: 'ring-rose-500/20 dark:ring-rose-500/25',
    topBar: 'bg-rose-500',
    headerTint: 'bg-gradient-to-r from-rose-50/85 via-pink-50/25 to-transparent dark:from-rose-500/12 dark:via-pink-500/4 dark:to-transparent',
    description: 'No public API, partner/contract approval required, or no self-serve registration.',
  },
};

export const OWNER_STYLES: Record<
  StepOwner,
  { label: string; shortLabel: string; bg: string; text: string; border: string }
> = {
  AGENT_DONE: {
    label: 'AGENT_DONE',
    shortLabel: 'Done by Agent',
    bg: 'bg-emerald-50 dark:bg-emerald-500/15',
    text: 'text-emerald-700 dark:text-emerald-300',
    border: 'border-emerald-200 dark:border-emerald-500/30',
  },
  AGENT_CAN_DO: {
    label: 'AGENT_CAN_DO',
    shortLabel: 'Agent Can Do',
    bg: 'bg-indigo-50 dark:bg-indigo-500/15',
    text: 'text-indigo-700 dark:text-indigo-300',
    border: 'border-indigo-200 dark:border-indigo-500/30',
  },
  YOU: {
    label: 'YOU',
    shortLabel: 'You (Human)',
    bg: 'bg-amber-50 dark:bg-amber-500/15',
    text: 'text-amber-800 dark:text-amber-300',
    border: 'border-amber-200 dark:border-amber-500/30',
  },
};

export const PROVENANCE_STYLES: Record<
  GuideProvenance,
  { label: string; bg: string; text: string; border: string; dot: string }
> = {
  human_verified: {
    label: 'Human Reviewed',
    bg: 'bg-emerald-50 dark:bg-emerald-500/15',
    text: 'text-emerald-700 dark:text-emerald-300',
    border: 'border-emerald-200 dark:border-emerald-500/30',
    dot: 'bg-emerald-500 dark:bg-emerald-400',
  },
  agent_generated: {
    label: 'Agent Generated',
    bg: 'bg-indigo-50 dark:bg-indigo-500/15',
    text: 'text-indigo-700 dark:text-indigo-300',
    border: 'border-indigo-200 dark:border-indigo-500/30',
    dot: 'bg-indigo-500 dark:bg-indigo-400',
  },
  not_yet_investigated: {
    label: 'Not Yet Investigated',
    bg: 'bg-slate-100 dark:bg-slate-500/15',
    text: 'text-slate-600 dark:text-slate-300',
    border: 'border-slate-200 dark:border-white/10',
    dot: 'bg-slate-400',
  },
};

export const AUTH_TYPE_META: Record<
  AuthType,
  { label: string; shortLabel: string; bg: string; text: string; border: string }
> = {
  oauth2: {
    label: 'OAuth 2.0',
    shortLabel: 'OAuth 2.0',
    bg: 'bg-indigo-50 dark:bg-indigo-500/15',
    text: 'text-indigo-700 dark:text-indigo-300',
    border: 'border-indigo-200 dark:border-indigo-500/30',
  },
  oauth1a: {
    label: 'OAuth 1.0a',
    shortLabel: 'OAuth 1.0a',
    bg: 'bg-violet-50 dark:bg-violet-500/15',
    text: 'text-violet-700 dark:text-violet-300',
    border: 'border-violet-200 dark:border-violet-500/30',
  },
  api_key_only: {
    label: 'API Key / Token Only',
    shortLabel: 'API Key Only',
    bg: 'bg-emerald-50 dark:bg-emerald-500/15',
    text: 'text-emerald-700 dark:text-emerald-300',
    border: 'border-emerald-200 dark:border-emerald-500/30',
  },
  no_public_api: {
    label: 'No Public API',
    shortLabel: 'No Public API',
    bg: 'bg-rose-50 dark:bg-rose-500/15',
    text: 'text-rose-700 dark:text-rose-300',
    border: 'border-rose-200 dark:border-rose-500/30',
  },
  partner_only: {
    label: 'Partner-Only Access',
    shortLabel: 'Partner Only',
    bg: 'bg-rose-50 dark:bg-rose-500/15',
    text: 'text-rose-700 dark:text-rose-300',
    border: 'border-rose-200 dark:border-rose-500/30',
  },
  unknown: {
    label: 'Unknown Auth Type',
    shortLabel: 'Unknown',
    bg: 'bg-slate-100 dark:bg-slate-500/15',
    text: 'text-slate-700 dark:text-slate-300',
    border: 'border-slate-200 dark:border-white/10',
  },
};

export const RUNG_STATUS_STYLES: Record<
  NonNullable<ReadinessRung['status']>,
  { label: string; bg: string; text: string; border: string; connector: string }
> = {
  ready: {
    label: 'Ready',
    bg: 'bg-emerald-50 dark:bg-emerald-500/15',
    text: 'text-emerald-700 dark:text-emerald-300',
    border: 'border-emerald-200 dark:border-emerald-500/30',
    connector: 'bg-emerald-400 dark:bg-emerald-500/70',
  },
  conditional: {
    label: 'Conditional',
    bg: 'bg-amber-50 dark:bg-amber-500/15',
    text: 'text-amber-800 dark:text-amber-300',
    border: 'border-amber-200 dark:border-amber-500/30',
    connector: 'bg-amber-400 dark:bg-amber-500/70',
  },
  blocked: {
    label: 'Blocked',
    bg: 'bg-rose-50 dark:bg-rose-500/15',
    text: 'text-rose-700 dark:text-rose-300',
    border: 'border-rose-200 dark:border-rose-500/30',
    connector: 'bg-rose-400 dark:bg-rose-500/70',
  },
  not_applicable: {
    label: 'N/A',
    bg: 'bg-slate-100 dark:bg-slate-500/15',
    text: 'text-slate-600 dark:text-slate-300',
    border: 'border-slate-200 dark:border-white/10',
    connector: 'bg-slate-300 dark:bg-white/15',
  },
  unknown: {
    label: 'Unknown',
    bg: 'bg-slate-100 dark:bg-slate-500/15',
    text: 'text-slate-700 dark:text-slate-300',
    border: 'border-slate-300 dark:border-slate-500/30',
    connector: 'bg-slate-300 dark:bg-white/15',
  },
};

export const MANAGED_AUTH_STYLES: Record<
  ManagedAuthCheck['status'],
  { label: string; bg: string; text: string; border: string }
> = {
  available: {
    label: 'Managed Auth Available',
    bg: 'bg-emerald-50 dark:bg-emerald-500/15',
    text: 'text-emerald-700 dark:text-emerald-300',
    border: 'border-emerald-200 dark:border-emerald-500/30',
  },
  available_with_limits: {
    label: 'Available (With Limits)',
    bg: 'bg-amber-50 dark:bg-amber-500/15',
    text: 'text-amber-800 dark:text-amber-300',
    border: 'border-amber-200 dark:border-amber-500/30',
  },
  not_available: {
    label: 'Not Available',
    bg: 'bg-slate-100 dark:bg-slate-500/15',
    text: 'text-slate-700 dark:text-slate-300',
    border: 'border-slate-200 dark:border-white/10',
  },
  unknown: {
    label: 'Status Unknown',
    bg: 'bg-slate-100 dark:bg-slate-500/15',
    text: 'text-slate-600 dark:text-slate-300',
    border: 'border-slate-200 dark:border-white/10',
  },
};

export const SEVERITY_STYLES: Record<
  Gotcha['severity'],
  { label: string; bg: string; text: string; border: string }
> = {
  blocker: {
    label: 'Blocker',
    bg: 'bg-rose-50 dark:bg-rose-500/15',
    text: 'text-rose-700 dark:text-rose-300',
    border: 'border-rose-200 dark:border-rose-500/30',
  },
  high: {
    label: 'High',
    bg: 'bg-orange-50 dark:bg-orange-500/15',
    text: 'text-orange-800 dark:text-orange-300',
    border: 'border-orange-200 dark:border-orange-500/30',
  },
  medium: {
    label: 'Medium',
    bg: 'bg-amber-50 dark:bg-amber-500/15',
    text: 'text-amber-800 dark:text-amber-300',
    border: 'border-amber-200 dark:border-amber-500/30',
  },
  low: {
    label: 'Low',
    bg: 'bg-slate-100 dark:bg-slate-500/15',
    text: 'text-slate-700 dark:text-slate-300',
    border: 'border-slate-200 dark:border-white/10',
  },
};

export const PREREQ_STATUS_STYLES: Record<
  Prerequisite['status'],
  { label: string; bg: string; text: string; border: string }
> = {
  required: {
    label: 'Required',
    bg: 'bg-rose-50 dark:bg-rose-500/15',
    text: 'text-rose-700 dark:text-rose-300',
    border: 'border-rose-200 dark:border-rose-500/30',
  },
  conditional: {
    label: 'Conditional',
    bg: 'bg-amber-50 dark:bg-amber-500/15',
    text: 'text-amber-800 dark:text-amber-300',
    border: 'border-amber-200 dark:border-amber-500/30',
  },
  recommended: {
    label: 'Recommended',
    bg: 'bg-indigo-50 dark:bg-indigo-500/15',
    text: 'text-indigo-700 dark:text-indigo-300',
    border: 'border-indigo-200 dark:border-indigo-500/30',
  },
  unknown: {
    label: 'Unknown',
    bg: 'bg-slate-100 dark:bg-slate-500/15',
    text: 'text-slate-700 dark:text-slate-300',
    border: 'border-slate-200 dark:border-white/10',
  },
};

export const CONCEPT_ACCENTS: Record<
  ConceptKey,
  { border: string; bg: string; text: string; badgeBg: string }
> = {
  provider_oauth_app: {
    border: 'border-indigo-200/80 dark:border-indigo-500/30',
    bg: 'bg-indigo-50/50 dark:bg-indigo-500/10',
    text: 'text-indigo-800 dark:text-indigo-300',
    badgeBg: 'bg-indigo-100/90 text-indigo-800 dark:bg-indigo-500/25 dark:text-indigo-200',
  },
  integration: {
    border: 'border-sky-200/80 dark:border-sky-500/30',
    bg: 'bg-sky-50/50 dark:bg-sky-500/10',
    text: 'text-sky-800 dark:text-sky-300',
    badgeBg: 'bg-sky-100/90 text-sky-800 dark:bg-sky-500/25 dark:text-sky-200',
  },
  user_connection: {
    border: 'border-teal-200/80 dark:border-teal-500/30',
    bg: 'bg-teal-50/50 dark:bg-teal-500/10',
    text: 'text-teal-800 dark:text-teal-300',
    badgeBg: 'bg-teal-100/90 text-teal-800 dark:bg-teal-500/25 dark:text-teal-200',
  },
  managed_oauth_app: {
    border: 'border-violet-200/80 dark:border-violet-500/30',
    bg: 'bg-violet-50/50 dark:bg-violet-500/10',
    text: 'text-violet-800 dark:text-violet-300',
    badgeBg: 'bg-violet-100/90 text-violet-800 dark:bg-violet-500/25 dark:text-violet-200',
  },
};

const CATEGORY_PALETTES = [
  {
    dot: 'bg-indigo-500 dark:bg-indigo-400',
    avatar: 'bg-indigo-50 text-indigo-700 border-indigo-200/80 dark:bg-indigo-500/15 dark:text-indigo-300 dark:border-indigo-500/30',
  },
  {
    dot: 'bg-teal-500 dark:bg-teal-400',
    avatar: 'bg-teal-50 text-teal-700 border-teal-200/80 dark:bg-teal-500/15 dark:text-teal-300 dark:border-teal-500/30',
  },
  {
    dot: 'bg-sky-500 dark:bg-sky-400',
    avatar: 'bg-sky-50 text-sky-700 border-sky-200/80 dark:bg-sky-500/15 dark:text-sky-300 dark:border-sky-500/30',
  },
  {
    dot: 'bg-violet-500 dark:bg-violet-400',
    avatar: 'bg-violet-50 text-violet-700 border-violet-200/80 dark:bg-violet-500/15 dark:text-violet-300 dark:border-violet-500/30',
  },
  {
    dot: 'bg-emerald-500 dark:bg-emerald-400',
    avatar: 'bg-emerald-50 text-emerald-700 border-emerald-200/80 dark:bg-emerald-500/15 dark:text-emerald-300 dark:border-emerald-500/30',
  },
  {
    dot: 'bg-amber-500 dark:bg-amber-400',
    avatar: 'bg-amber-50 text-amber-800 border-amber-200/80 dark:bg-amber-500/15 dark:text-amber-300 dark:border-amber-500/30',
  },
  {
    dot: 'bg-rose-500 dark:bg-rose-400',
    avatar: 'bg-rose-50 text-rose-700 border-rose-200/80 dark:bg-rose-500/15 dark:text-rose-300 dark:border-rose-500/30',
  },
  {
    dot: 'bg-cyan-500 dark:bg-cyan-400',
    avatar: 'bg-cyan-50 text-cyan-700 border-cyan-200/80 dark:bg-cyan-500/15 dark:text-cyan-300 dark:border-cyan-500/30',
  },
] as const;

export function getCategoryAccent(category: string | undefined) {
  const key = (category ?? 'other').trim().toLowerCase();
  let hash = 0;
  for (let i = 0; i < key.length; i += 1) {
    hash = (hash * 31 + key.charCodeAt(i)) >>> 0;
  }
  return CATEGORY_PALETTES[hash % CATEGORY_PALETTES.length];
}

export function getAppMonogram(name: string): string {
  const cleaned = name.trim();
  if (!cleaned) return '?';
  const words = cleaned.split(/[\s.-]+/).filter(Boolean);
  if (words.length >= 2 && words[0].length <= 2) {
    return `${words[0][0]}${words[1][0]}`.toUpperCase();
  }
  return cleaned[0].toUpperCase();
}

export function getDifficultyStyle(tier: string | undefined) {
  if (tier && tier in DIFFICULTY_STYLES) {
    return DIFFICULTY_STYLES[tier as DifficultyTier];
  }
  return {
    bg: 'bg-slate-100 dark:bg-slate-500/15',
    text: 'text-slate-600 dark:text-slate-300',
    border: 'border-slate-200 dark:border-white/10',
    ring: 'ring-slate-400/20',
    topBar: 'bg-slate-300 dark:bg-slate-600',
    headerTint: 'bg-gradient-to-r from-slate-50 to-transparent dark:from-white/5 dark:to-transparent',
    description: 'Not yet scored.',
  };
}

export function getAuthTypeMeta(authType: string | undefined) {
  if (authType && authType in AUTH_TYPE_META) {
    return AUTH_TYPE_META[authType as AuthType];
  }
  return AUTH_TYPE_META.unknown;
}

/**
 * Safely renders text with bracketed [PLACEHOLDERS] visually highlighted.
 * Zero HTML string interpolation or dangerouslySetInnerHTML.
 */
export function renderWithPlaceholders(text: string): React.ReactNode {
  const parts = text.split(/(\[[A-Z0-9_ -]{2,48}\])/g);
  return parts.map((part, idx) => {
    if (/^\[[A-Z0-9_ -]{2,48}\]$/.test(part)) {
      return React.createElement(
        'mark',
        {
          key: idx,
          className:
            'rounded bg-amber-100 px-1 py-0.5 font-mono text-[0.92em] font-semibold text-amber-950 ring-1 ring-inset ring-amber-300/80 dark:bg-amber-500/20 dark:text-amber-200 dark:ring-amber-400/40',
        },
        part
      );
    }
    return React.createElement(React.Fragment, { key: idx }, part);
  });
}
