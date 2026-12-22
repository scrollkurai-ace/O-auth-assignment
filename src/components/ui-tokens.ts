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
    bg: 'bg-emerald-50',
    text: 'text-emerald-800',
    border: 'border-emerald-200',
    dot: 'bg-emerald-500',
    description: 'Verified directly via a live unauthenticated read-only HTTP/discovery probe.',
  },
  OFFICIAL: {
    label: 'OFFICIAL',
    bg: 'bg-blue-50',
    text: 'text-blue-800',
    border: 'border-blue-200',
    dot: 'bg-blue-500',
    description: 'Verbatim excerpt from the provider’s official developer documentation.',
  },
  THIRD_PARTY: {
    label: 'THIRD_PARTY',
    bg: 'bg-amber-50',
    text: 'text-amber-900',
    border: 'border-amber-200',
    dot: 'bg-amber-500',
    description: 'From a non-provider source (e.g., Composio docs, engineering guide, or blog).',
  },
  INFERRED: {
    label: 'INFERRED',
    bg: 'bg-violet-50',
    text: 'text-violet-800',
    border: 'border-violet-200',
    dot: 'bg-violet-500',
    description: 'Logical inference from verified facts — explicitly labeled with reasoning.',
  },
  UNKNOWN: {
    label: 'UNKNOWN',
    bg: 'bg-slate-100',
    text: 'text-slate-700',
    border: 'border-slate-300',
    dot: 'bg-slate-400',
    description: 'Not published or blocked from automated verification — includes how to verify.',
  },
};

export const DIFFICULTY_STYLES: Record<
  DifficultyTier,
  { bg: string; text: string; border: string; ring: string; description: string }
> = {
  Instant: {
    bg: 'bg-emerald-50',
    text: 'text-emerald-800',
    border: 'border-emerald-200',
    ring: 'ring-emerald-500/20',
    description: 'Self-serve with zero OAuth review gates (e.g. API key / token auth).',
  },
  Easy: {
    bg: 'bg-teal-50',
    text: 'text-teal-800',
    border: 'border-teal-200',
    ring: 'ring-teal-500/20',
    description: 'Self-serve OAuth app creation with zero verification or audit gates.',
  },
  Moderate: {
    bg: 'bg-amber-50',
    text: 'text-amber-900',
    border: 'border-amber-200',
    ring: 'ring-amber-500/20',
    description: 'One or more friction gates active (review, demo video, domain, paid tier, or admin consent).',
  },
  Hard: {
    bg: 'bg-orange-50',
    text: 'text-orange-900',
    border: 'border-orange-200',
    ring: 'ring-orange-500/20',
    description: 'Security assessment (e.g. CASA) or full manual review + video + domain stack required.',
  },
  Gated: {
    bg: 'bg-rose-50',
    text: 'text-rose-800',
    border: 'border-rose-200',
    ring: 'ring-rose-500/20',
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
    bg: 'bg-emerald-50',
    text: 'text-emerald-800',
    border: 'border-emerald-200',
  },
  AGENT_CAN_DO: {
    label: 'AGENT_CAN_DO',
    shortLabel: 'Agent Can Do',
    bg: 'bg-indigo-50',
    text: 'text-indigo-800',
    border: 'border-indigo-200',
  },
  YOU: {
    label: 'YOU',
    shortLabel: 'You (Human)',
    bg: 'bg-amber-50',
    text: 'text-amber-900',
    border: 'border-amber-200',
  },
};

export const PROVENANCE_STYLES: Record<
  GuideProvenance,
  { label: string; bg: string; text: string; border: string; dot: string }
> = {
  human_verified: {
    label: 'Human Verified',
    bg: 'bg-emerald-50',
    text: 'text-emerald-800',
    border: 'border-emerald-200',
    dot: 'bg-emerald-500',
  },
  agent_generated: {
    label: 'Agent Generated',
    bg: 'bg-blue-50',
    text: 'text-blue-800',
    border: 'border-blue-200',
    dot: 'bg-blue-500',
  },
  not_yet_investigated: {
    label: 'Not Yet Investigated',
    bg: 'bg-slate-100',
    text: 'text-slate-600',
    border: 'border-slate-200',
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
    bg: 'bg-blue-50',
    text: 'text-blue-800',
    border: 'border-blue-200',
  },
  oauth1a: {
    label: 'OAuth 1.0a',
    shortLabel: 'OAuth 1.0a',
    bg: 'bg-indigo-50',
    text: 'text-indigo-800',
    border: 'border-indigo-200',
  },
  api_key_only: {
    label: 'API Key / Token Only',
    shortLabel: 'API Key Only',
    bg: 'bg-emerald-50',
    text: 'text-emerald-800',
    border: 'border-emerald-200',
  },
  no_public_api: {
    label: 'No Public API',
    shortLabel: 'No Public API',
    bg: 'bg-rose-50',
    text: 'text-rose-800',
    border: 'border-rose-200',
  },
  partner_only: {
    label: 'Partner-Only Access',
    shortLabel: 'Partner Only',
    bg: 'bg-rose-50',
    text: 'text-rose-800',
    border: 'border-rose-200',
  },
  unknown: {
    label: 'Unknown Auth Type',
    shortLabel: 'Unknown',
    bg: 'bg-slate-100',
    text: 'text-slate-700',
    border: 'border-slate-200',
  },
};

export const RUNG_STATUS_STYLES: Record<
  ReadinessRung['status'],
  { label: string; bg: string; text: string; border: string }
> = {
  ready: {
    label: 'Ready',
    bg: 'bg-emerald-50',
    text: 'text-emerald-800',
    border: 'border-emerald-200',
  },
  conditional: {
    label: 'Conditional',
    bg: 'bg-amber-50',
    text: 'text-amber-900',
    border: 'border-amber-200',
  },
  blocked: {
    label: 'Blocked',
    bg: 'bg-rose-50',
    text: 'text-rose-800',
    border: 'border-rose-200',
  },
  not_applicable: {
    label: 'N/A',
    bg: 'bg-slate-100',
    text: 'text-slate-600',
    border: 'border-slate-200',
  },
  unknown: {
    label: 'Unknown',
    bg: 'bg-slate-100',
    text: 'text-slate-700',
    border: 'border-slate-300',
  },
};

export const MANAGED_AUTH_STYLES: Record<
  ManagedAuthCheck['status'],
  { label: string; bg: string; text: string; border: string }
> = {
  available: {
    label: 'Managed Auth Available',
    bg: 'bg-emerald-50',
    text: 'text-emerald-800',
    border: 'border-emerald-200',
  },
  available_with_limits: {
    label: 'Available (With Limits)',
    bg: 'bg-amber-50',
    text: 'text-amber-900',
    border: 'border-amber-200',
  },
  not_available: {
    label: 'Not Available',
    bg: 'bg-slate-100',
    text: 'text-slate-700',
    border: 'border-slate-200',
  },
  unknown: {
    label: 'Status Unknown',
    bg: 'bg-slate-100',
    text: 'text-slate-600',
    border: 'border-slate-200',
  },
};

export const SEVERITY_STYLES: Record<
  Gotcha['severity'],
  { label: string; bg: string; text: string; border: string }
> = {
  blocker: {
    label: 'Blocker',
    bg: 'bg-rose-50',
    text: 'text-rose-800',
    border: 'border-rose-200',
  },
  high: {
    label: 'High',
    bg: 'bg-orange-50',
    text: 'text-orange-900',
    border: 'border-orange-200',
  },
  medium: {
    label: 'Medium',
    bg: 'bg-amber-50',
    text: 'text-amber-900',
    border: 'border-amber-200',
  },
  low: {
    label: 'Low',
    bg: 'bg-slate-100',
    text: 'text-slate-700',
    border: 'border-slate-200',
  },
};

export const PREREQ_STATUS_STYLES: Record<
  Prerequisite['status'],
  { label: string; bg: string; text: string; border: string }
> = {
  required: {
    label: 'Required',
    bg: 'bg-rose-50',
    text: 'text-rose-800',
    border: 'border-rose-200',
  },
  conditional: {
    label: 'Conditional',
    bg: 'bg-amber-50',
    text: 'text-amber-900',
    border: 'border-amber-200',
  },
  recommended: {
    label: 'Recommended',
    bg: 'bg-blue-50',
    text: 'text-blue-800',
    border: 'border-blue-200',
  },
  unknown: {
    label: 'Unknown',
    bg: 'bg-slate-100',
    text: 'text-slate-700',
    border: 'border-slate-200',
  },
};

export const CONCEPT_ACCENTS: Record<
  ConceptKey,
  { border: string; bg: string; text: string; badgeBg: string }
> = {
  provider_oauth_app: {
    border: 'border-blue-200/80',
    bg: 'bg-blue-50/40',
    text: 'text-blue-800',
    badgeBg: 'bg-blue-100/80 text-blue-900',
  },
  integration: {
    border: 'border-indigo-200/80',
    bg: 'bg-indigo-50/40',
    text: 'text-indigo-800',
    badgeBg: 'bg-indigo-100/80 text-indigo-900',
  },
  user_connection: {
    border: 'border-teal-200/80',
    bg: 'bg-teal-50/40',
    text: 'text-teal-800',
    badgeBg: 'bg-teal-100/80 text-teal-900',
  },
  managed_oauth_app: {
    border: 'border-violet-200/80',
    bg: 'bg-violet-50/40',
    text: 'text-violet-800',
    badgeBg: 'bg-violet-100/80 text-violet-900',
  },
};

export function getDifficultyStyle(tier: string | undefined) {
  if (tier && tier in DIFFICULTY_STYLES) {
    return DIFFICULTY_STYLES[tier as DifficultyTier];
  }
  return {
    bg: 'bg-slate-100',
    text: 'text-slate-600',
    border: 'border-slate-200',
    ring: 'ring-slate-400/20',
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
            'rounded bg-amber-100 px-1 py-0.5 font-mono text-[0.92em] font-semibold text-amber-950 ring-1 ring-inset ring-amber-300/80',
        },
        part
      );
    }
    return React.createElement(React.Fragment, { key: idx }, part);
  });
}
