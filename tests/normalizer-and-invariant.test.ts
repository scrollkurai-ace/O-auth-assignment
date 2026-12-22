import { describe, expect, it } from 'vitest';
import { enforceLadderInvariant, evaluateForUseCase, defaultFalseGates } from '@/lib/rubric';
import { extractJsonFromText } from '@/lib/pipeline/llm';
import {
  normalizeLadderStatus,
  normalizeLlmSynthesisPayload,
  normalizeOpenQuestions,
} from '@/lib/pipeline/synthesize';
import { stripLongDashes, stripLongDashesDeep } from '@/lib/utils';
import type { ReadinessRung } from '@/lib/schema';

function makeLadder(l3Status: ReadinessRung['status'], l4Status: ReadinessRung['status']): ReadinessRung[] {
  return [
    {
      id: 'L1_TEST',
      title: 'Test',
      definition: 'Own account',
      status: 'ready',
      difficulty: 'Easy',
      summary: 'Works locally',
      blockers: [],
      prerequisites: [],
      claimIds: ['c1'],
    },
    {
      id: 'L2_PILOT',
      title: 'Pilot',
      definition: 'Limited external',
      status: 'conditional',
      difficulty: 'Easy',
      summary: 'Pilot works',
      blockers: [],
      prerequisites: [],
      claimIds: ['c1'],
    },
    {
      id: 'L3_PRODUCTION',
      title: 'Production',
      definition: 'Any external user',
      status: l3Status,
      difficulty: 'Easy',
      summary: 'Prod access',
      blockers: l3Status === 'blocked' ? ['Requires review'] : [],
      prerequisites: [],
      claimIds: ['c1'],
    },
    {
      id: 'L4_SCALE',
      title: 'Scale',
      definition: 'Scale',
      status: l4Status,
      difficulty: 'Easy',
      summary: 'Scale ready',
      blockers: [],
      prerequisites: [],
      claimIds: ['c1'],
    },
  ];
}

describe('enforceLadderInvariant', () => {
  it('caps L4_SCALE from ready to blocked when L3_PRODUCTION is blocked', () => {
    const input = makeLadder('blocked', 'ready');
    const out = enforceLadderInvariant(input);
    expect(out.find((r) => r.id === 'L4_SCALE')?.status).toBe('blocked');
    expect(out.find((r) => r.id === 'L4_SCALE')?.summary).toContain('Capped by L3 Production blocker');
    expect(out.find((r) => r.id === 'L4_SCALE')?.blockers).toContain('Capped by L3 Production blocker');
    // Does not mutate input
    expect(input.find((r) => r.id === 'L4_SCALE')?.status).toBe('ready');
  });

  it('preserves L4_SCALE ready when L3_PRODUCTION is not blocked', () => {
    const out = enforceLadderInvariant(makeLadder('ready', 'ready'));
    expect(out.find((r) => r.id === 'L4_SCALE')?.status).toBe('ready');
  });

  it('is enforced automatically inside evaluateForUseCase()', () => {
    const gates = { ...defaultFalseGates(), self_serve_signup: true };
    const result = evaluateForUseCase(gates, 'oauth2', makeLadder('blocked', 'ready'), {
      audience: 'public',
      scopeTier: 'narrow',
    });
    expect(result.ladder.find((r) => r.id === 'L4_SCALE')?.status).toBe('blocked');
  });

  it('caps any later ready rung to blocked when an earlier required rung (L1 or L2) is blocked', () => {
    const l1Blocked: ReadinessRung[] = [
      { ...makeLadder('ready', 'ready')[0], status: 'blocked', blockers: ['No self-serve'] },
      { ...makeLadder('ready', 'ready')[1], status: 'ready' },
      { ...makeLadder('ready', 'ready')[2], status: 'ready' },
      { ...makeLadder('ready', 'ready')[3], status: 'ready' },
    ];
    const out1 = enforceLadderInvariant(l1Blocked);
    expect(out1.find((r) => r.id === 'L2_PILOT')?.status).toBe('blocked');
    expect(out1.find((r) => r.id === 'L3_PRODUCTION')?.status).toBe('blocked');
    expect(out1.find((r) => r.id === 'L4_SCALE')?.status).toBe('blocked');
    expect(out1.find((r) => r.id === 'L2_PILOT')?.blockers[0]).toContain('L1_TEST');

    const l2Blocked: ReadinessRung[] = [
      { ...makeLadder('ready', 'ready')[0], status: 'ready' },
      { ...makeLadder('ready', 'ready')[1], status: 'blocked', blockers: ['Invite only'] },
      { ...makeLadder('ready', 'ready')[2], status: 'ready' },
      { ...makeLadder('ready', 'ready')[3], status: 'ready' },
    ];
    const out2 = enforceLadderInvariant(l2Blocked);
    expect(out2.find((r) => r.id === 'L1_TEST')?.status).toBe('ready');
    expect(out2.find((r) => r.id === 'L3_PRODUCTION')?.status).toBe('blocked');
    expect(out2.find((r) => r.id === 'L4_SCALE')?.status).toBe('blocked');
    expect(out2.find((r) => r.id === 'L3_PRODUCTION')?.blockers[0]).toContain('L2_PILOT');

    // not_applicable does NOT block later rungs
    const l3Na: ReadinessRung[] = [
      { ...makeLadder('ready', 'ready')[0], status: 'ready' },
      { ...makeLadder('ready', 'ready')[1], status: 'ready' },
      { ...makeLadder('ready', 'ready')[2], status: 'not_applicable' },
      { ...makeLadder('ready', 'ready')[3], status: 'ready' },
    ];
    const out3 = enforceLadderInvariant(l3Na);
    expect(out3.find((r) => r.id === 'L4_SCALE')?.status).toBe('ready');
  });
});

describe('pre-Zod synthesis normalizer', () => {
  it('maps ladder status synonyms case-insensitively and falls back to unknown', () => {
    expect(normalizeLadderStatus('READY')).toBe('ready');
    expect(normalizeLadderStatus('Available')).toBe('ready');
    expect(normalizeLadderStatus('supported')).toBe('ready');
    expect(normalizeLadderStatus('Limited')).toBe('conditional');
    expect(normalizeLadderStatus('Restricted')).toBe('conditional');
    expect(normalizeLadderStatus('GATED')).toBe('blocked');
    expect(normalizeLadderStatus('Unavailable')).toBe('blocked');
    expect(normalizeLadderStatus('N/A')).toBe('not_applicable');
    expect(normalizeLadderStatus('mystery_state')).toBe('unknown');
  });

  it('coerces openQuestions from both strings and { question } objects', () => {
    expect(
      normalizeOpenQuestions([
        'What is the review SLA?',
        { question: 'Are refresh tokens rotated?' },
        { text: 'Does PKCE require S256?' },
        { bad: 123 },
      ])
    ).toEqual([
      'What is the review SLA?',
      'Are refresh tokens rotated?',
      'Does PKCE require S256?',
    ]);
  });

  it('normalizes full synthesis payload drift before Zod validation', () => {
    const normalized = normalizeLlmSynthesisPayload({
      ladder: [
        { id: 'l1', status: 'Available', summary: 'ok' },
        { id: 'l3_production', status: 'Gated', summary: 'blocked' },
        { id: 'L4', status: 'Supported', summary: 'scale' },
      ],
      openQuestions: [{ question: 'Exact SLA?' }, 'Cost tier?'],
      prerequisites: [{ id: 'p1', status: 'mandatory', owner: 'AGENT_DONE' }],
      steps: [{ title: 'Register app', owner: 'AGENT_DONE' }],
    }) as Record<string, any>;

    expect(normalized.ladder[0]).toMatchObject({ id: 'L1_TEST', status: 'ready', blockers: [] });
    expect(normalized.ladder[1]).toMatchObject({ id: 'L3_PRODUCTION', status: 'blocked' });
    expect(normalized.ladder[2]).toMatchObject({ id: 'L4_SCALE', status: 'ready' });
    expect(normalized.openQuestions).toEqual(['Exact SLA?', 'Cost tier?']);
    expect(normalized.prerequisites[0]).toMatchObject({ status: 'unknown', owner: 'YOU' });
    expect(normalized.steps[0]).toMatchObject({ owner: 'YOU', exactInputs: [] });
  });

  it('strips markdown fences and trailing commas before JSON.parse', () => {
    const raw = "```json\n{\n  \"ok\": true,\n  \"items\": [\"a\", \"b\",],\n}\n```";
    expect(extractJsonFromText(raw)).toEqual({ ok: true, items: ['a', 'b'] });
  });
});

describe('stripLongDashes', () => {
  it('replaces em-dashes and en-dashes with clean ASCII punctuation', () => {
    expect(stripLongDashes('L1\u2013L4 readiness \u2014 verified')).toBe('L1-L4 readiness: verified');
    expect(stripLongDashes('2\u20134 weeks')).toBe('2-4 weeks');
    expect(stripLongDashes('placeholder \u2014 none')).toBe('placeholder: none');
  });

  it('recursively cleans objects while preserving verbatim excerpt fields', () => {
    const out = stripLongDashesDeep({
      summary: 'A \u2014 B (2\u20133 days)',
      evidence: [{ excerpt: 'Keep 2\u20133 days \u2014 verbatim', claim: 'Takes 2\u20133 days \u2014 verified' }],
    });
    expect(out.summary).toBe('A: B (2-3 days)');
    expect(out.evidence[0].claim).toBe('Takes 2-3 days: verified');
    expect(out.evidence[0].excerpt).toBe('Keep 2\u20133 days \u2014 verbatim');
  });
});
