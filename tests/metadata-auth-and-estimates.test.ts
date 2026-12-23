import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  buildGuideMetadata,
  getEffectiveDisplayAuthType,
  isGuideRated,
} from '@/lib/rubric';
import { GuideSchema, type Guide } from '@/lib/schema';
import { GuideDetailView } from '@/components/GuideDetailView';

function loadStoredInstagramRow(): Guide {
  const backupPath = path.join(
    process.cwd(),
    'data',
    'backups',
    'supabase-backup-2026-12-22.json'
  );
  if (fs.existsSync(backupPath)) {
    const raw = JSON.parse(fs.readFileSync(backupPath, 'utf8')) as {
      tables?: { guides?: Array<{ slug: string; guide_json: unknown }> };
      guides?: Array<{ slug: string; guide_json: unknown }>;
    };
    const guides = raw.tables?.guides ?? raw.guides ?? [];
    const row = guides.find((g) => g.slug === 'instagram');
    if (row) {
      return GuideSchema.parse(row.guide_json);
    }
  }
  // CI-safe fallback matching exact pre-fix stored Instagram row shape
  return GuideSchema.parse({
    ...JSON.parse(
      fs.readFileSync(path.join(process.cwd(), 'data', 'demo-guides', 'github.json'), 'utf8')
    ),
    slug: 'instagram',
    appName: 'Instagram',
    verdictCard: {
      ...JSON.parse(
        fs.readFileSync(path.join(process.cwd(), 'data', 'demo-guides', 'github.json'), 'utf8')
      ).verdictCard,
      slug: 'instagram',
      appName: 'Instagram',
      authType: 'oauth2',
      difficulty: 'Easy',
      rated: undefined,
      runState: undefined,
    },
    verificationLedger: {
      ...JSON.parse(
        fs.readFileSync(path.join(process.cwd(), 'data', 'demo-guides', 'github.json'), 'utf8')
      ).verificationLedger,
      stats: {
        pagesRead: 0,
        pagesBlocked: 1,
        claimsExtracted: 0,
        excerptsVerified: 0,
        excerptsFailed: 0,
        judgeSupported: 0,
        judgeDowngraded: 0,
        judgeRejected: 0,
        judgeSkipped: 0,
        dropped: 0,
        nonExcerptItems: 0,
        probesRun: 4,
        probeErrors: 2,
        durationMs: 9600,
        isStaticSnapshot: false,
        inputTokens: 0,
        outputTokens: 0,
        estimatedCostUsd: null,
        modelUsed: 'gemini-3.5-flash-lite',
        partial: true,
        partialReasons: ['Synthesis fallback: LLM JSON failed schema validation'],
      },
    },
    evidence: [],
  });
}

describe('Metadata parity, demo hands-on estimates, unrated auth Unknown & Try live chips', () => {
  it('stored Instagram row renders Not rated and unknown auth identically in title, social metadata, and page body', () => {
    const instagram = loadStoredInstagramRow();
    expect(isGuideRated(instagram)).toBe(false);
    expect(getEffectiveDisplayAuthType(instagram)).toBe('unknown');

    const meta = buildGuideMetadata(instagram, 'instagram');
    expect(meta.title).toBe('Instagram: Not rated (unknown)');
    expect(meta.openGraph.title).toBe('Instagram: Not rated (unknown)');
    expect(meta.twitter.title).toBe('Instagram: Not rated (unknown)');
    expect(meta.description).toContain('Not rated');
    expect(meta.description).not.toContain('Easy');

    const html = renderToStaticMarkup(
      React.createElement(GuideDetailView, { initialGuide: instagram, source: 'db' })
    );
    expect(html).toContain('Not rated');
    expect(html).toContain('Unknown Auth Type');
    expect(html).not.toContain('>OAuth 2.0<');
  });

  it('keeps authType on an unrated guide when a verified OFFICIAL excerpt supports it, and keeps rated guide metadata aligned', () => {
    const gmail = GuideSchema.parse(
      JSON.parse(
        fs.readFileSync(path.join(process.cwd(), 'data', 'demo-guides', 'gmail.json'), 'utf8')
      )
    );
    const gmailMeta = buildGuideMetadata(gmail, 'gmail');
    expect(gmailMeta.title).toBe('Gmail: Hard (oauth2)');
    expect(gmailMeta.openGraph.title).toBe('Gmail: Hard (oauth2)');

    const unratedWithOfficialAuth: Guide = {
      ...gmail,
      verdictCard: {
        ...gmail.verdictCard,
        rated: false,
        difficulty: null,
        authType: 'oauth2',
      },
      evidence: [
        {
          id: 'ev-1',
          tag: 'OFFICIAL',
          claim: 'Uses OAuth 2.0 authorization code flow with PKCE.',
          excerpt: 'Implement OAuth 2.0 authorization code flow with PKCE S256.',
          sourceUrl: 'https://example.com/docs/oauth',
          sourceTitle: 'OAuth Docs',
          retrievedAt: '2026-12-23T05:00:00.000Z',
          verification: { excerptMatched: true, judgeSupported: true },
          reasoning: null,
          howToVerify: null,
        },
      ],
    };
    expect(isGuideRated(unratedWithOfficialAuth)).toBe(false);
    expect(getEffectiveDisplayAuthType(unratedWithOfficialAuth)).toBe('oauth2');
    expect(buildGuideMetadata(unratedWithOfficialAuth, 'example').title).toBe(
      'Gmail: Not rated (oauth2)'
    );
  });

  it('all five demo guides include a labelled hands-on effort range (not from provider) without inventing wait times', () => {
    for (const slug of ['gmail', 'slack', 'github', 'linkedin', 'postmark']) {
      const guide = GuideSchema.parse(
        JSON.parse(
          fs.readFileSync(path.join(process.cwd(), 'data', 'demo-guides', `${slug}.json`), 'utf8')
        )
      );
      const ho = guide.verdictCard.timeModel.handsOnEffort;
      expect(ho.published).toBe(false);
      expect(typeof ho.min).toBe('number');
      expect(typeof ho.max).toBe('number');
      expect(ho.max!).toBeGreaterThanOrEqual(ho.min!);
      expect(ho.unit).not.toBeNull();
      expect(ho.display).toMatch(/Our estimate, not from the provider/i);
      expect(ho.basis).toMatch(/Our estimate \(not from the provider\)/i);
      expect(ho.display).not.toMatch(/[\u2013\u2014]/);
      expect(ho.basis).not.toMatch(/[\u2013\u2014]/);
    }
  });

  it('Try live chips in HomeDirectory do not promise a specific rating or auth type', () => {
    const src = fs.readFileSync(
      path.join(process.cwd(), 'src', 'components', 'HomeDirectory.tsx'),
      'utf8'
    );
    const blockMatch = src.match(/const EXAMPLE_CHIPS = \[([\s\S]*?)\] as const;/);
    expect(blockMatch).not.toBeNull();
    const block = blockMatch![1];
    expect(block).not.toMatch(/OAuth|PKCE|OIDC|Easy|Instant|Moderate|Hard|Gated/i);
  });
});
