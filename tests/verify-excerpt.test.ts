import { describe, expect, it } from 'vitest';
import { verifyExcerptInText } from '@/lib/pipeline/verify';

describe('verifyExcerptInText', () => {
  const samplePage = [
    'OAuth 2.0 App Verification — Overview.',
    'Before publishing your app to external users, Google requires domain verification',
    'and an annual “CASA Tier 2” security assessment for restricted scopes.',
    'Apps in Testing mode are limited to 100 test users — see developer console’s consent screen.',
  ].join('\n  ');

  it('matches exact verbatim substrings', () => {
    expect(
      verifyExcerptInText('Google requires domain verification', samplePage)
    ).toBe(true);
  });

  it('normalizes whitespace, newlines, and casing', () => {
    expect(
      verifyExcerptInText(
        'google requires   domain\n\nverification and an annual',
        samplePage
      )
    ).toBe(true);
  });

  it('normalizes smart quotes, apostrophes, and typographic dashes', () => {
    expect(
      verifyExcerptInText(
        'an annual "CASA Tier 2" security assessment for restricted scopes.',
        samplePage
      )
    ).toBe(true);

    expect(
      verifyExcerptInText(
        "limited to 100 test users - see developer console's consent screen.",
        samplePage
      )
    ).toBe(true);
  });

  it('rejects hallucinated, altered, or paraphrased excerpts', () => {
    expect(
      verifyExcerptInText(
        'Google requires domain verification and a 5-day SLA review',
        samplePage
      )
    ).toBe(false);

    expect(
      verifyExcerptInText(
        'Apps in Testing mode are limited to 250 test users',
        samplePage
      )
    ).toBe(false);

    expect(
      verifyExcerptInText('Completely invented sentence not on page', samplePage)
    ).toBe(false);
  });

  it('handles empty, whitespace-only, or overly short excerpts safely', () => {
    expect(verifyExcerptInText('', samplePage)).toBe(false);
    expect(verifyExcerptInText('   \n\t  ', samplePage)).toBe(false);
    expect(verifyExcerptInText('OAuth 2.0', '')).toBe(false);
    expect(verifyExcerptInText('a', samplePage)).toBe(false);
  });
});
