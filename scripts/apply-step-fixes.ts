import fs from 'node:fs';
import path from 'node:path';
import { createClient } from '@supabase/supabase-js';
import { GuideSchema, type Guide } from '../src/lib/schema';
import { stripLongDashesDeep } from '../src/lib/utils';

function loadEnvLocal() {
  const envPath = path.join(process.cwd(), '.env.local');
  if (!fs.existsSync(envPath)) return;
  for (const line of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq === -1) continue;
    const key = trimmed.slice(0, eq).trim();
    const val = trimmed.slice(eq + 1).trim().replace(/^['"]|['"]$/g, '');
    if (!(key in process.env)) process.env[key] = val;
  }
}

loadEnvLocal();

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim();
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();
if (!supabaseUrl || !serviceKey) {
  console.error('Missing Supabase env vars in .env.local');
  process.exit(1);
}

const supabase = createClient(supabaseUrl, serviceKey, {
  auth: { persistSession: false, autoRefreshToken: false },
});

const URL_REPLACEMENTS: Array<[string, string]> = [
  [
    'https://docs.slack.dev/slack-marketplace/review-process/',
    'https://docs.slack.dev/slack-marketplace/slack-marketplace-review-guide/',
  ],
  [
    'https://docs.composio.dev/toolkits/activecampaign',
    'https://docs.composio.dev/toolkits/active_campaign',
  ],
  [
    'https://docs.composio.dev/toolkits/cal-com',
    'https://docs.composio.dev/toolkits/cal',
  ],
  [
    'https://docs.composio.dev/toolkits/x-twitter',
    'https://docs.composio.dev/toolkits/twitter',
  ],
  [
    'https://docs.composio.dev/toolkits/zoho-crm',
    'https://docs.composio.dev/toolkits/zoho',
  ],
  [
    'https://docs.composio.dev/toolkits/loom',
    'https://docs.composio.dev/toolkits/managed-auth',
  ],
  [
    'https://developers.notion.com/docs/authorization',
    'https://developers.notion.com/guides/authorization/overview',
  ],
  [
    'https://developers.hubspot.com/docs/guides/api/app-management/oauth-overview',
    'https://developers.hubspot.com/docs/apps/legacy-apps/authentication/oauth-quickstart-guide',
  ],
  [
    'https://discord.com/developers/docs/topics/oauth2',
    'https://docs.discord.com/developers/topics/oauth2',
  ],
];

function replaceUrlsInGuide(guide: Guide): { guide: Guide; replacements: string[] } {
  const replacements: string[] = [];
  const swap = (url: string): string => {
    for (const [from, to] of URL_REPLACEMENTS) {
      if (url === from) {
        replacements.push(`${from} -> ${to}`);
        return to;
      }
    }
    return url;
  };

  if (guide.verdictCard.developerPortalUrl) {
    guide.verdictCard.developerPortalUrl = swap(guide.verdictCard.developerPortalUrl);
  }
  if (guide.managedAuthCheck.docsUrl) {
    guide.managedAuthCheck.docsUrl = swap(guide.managedAuthCheck.docsUrl);
  }
  for (const s of guide.steps) {
    if (s.consoleUrl) s.consoleUrl = swap(s.consoleUrl);
  }
  for (const src of guide.sources) {
    if (src.url) {
      const next = swap(src.url);
      if (next !== src.url) {
        src.url = next;
        if (next === 'https://docs.composio.dev/toolkits/managed-auth') {
          src.blockedReason = 'No standalone /toolkits/loom page found (HTTP 404); linked managed-auth directory.';
        }
      }
    }
  }
  for (const ev of guide.evidence) {
    if (ev.sourceUrl) ev.sourceUrl = swap(ev.sourceUrl);
  }
  return { guide, replacements };
}

function applyTargetedFixes(slug: string, guide: Guide): string[] {
  const notes: string[] = [];

  if (slug === 'google-drive') {
    guide.verdictCard.developerPortalUrl = 'https://console.cloud.google.com/auth/overview';
    for (const s of guide.steps) {
      if (s.number === 2) {
        s.title = 'Configure Google Auth Platform audience and scopes';
        s.consoleUrl = 'https://console.cloud.google.com/auth/overview';
        s.notes =
          'Open Google Auth Platform (replaces the legacy OAuth Consent Screen menu). Set Audience (Internal, External, or Personal), add Drive scopes, and note restricted scopes require brand verification plus annual CASA AL1/AL2 assessment for public server-side apps.';
        if (!s.doneWhen || s.doneWhen.length < 15) {
          s.doneWhen = 'Audience type and Drive scopes are saved in Google Auth Platform.';
        }
      }
    }
    notes.push('Updated google-drive Step 2 from legacy OAuth Consent Screen to Google Auth Platform (console.cloud.google.com/auth/overview) with CASA AL1/AL2 note.');
  }

  if (slug === 'google-sheets') {
    guide.verdictCard.developerPortalUrl = 'https://console.cloud.google.com/auth/overview';
    for (const s of guide.steps) {
      if (s.number === 3) {
        s.title = 'Configure Google Auth Platform audience and scopes';
        s.consoleUrl = 'https://console.cloud.google.com/auth/overview';
        s.notes =
          'Open Google Auth Platform (replaces the legacy /apis/credentials/consent menu). Choose Audience (Internal, External, or Personal) and add only required Sheets scopes; public restricted scopes require verification plus annual CASA AL1/AL2 assessment.';
        if (!s.doneWhen || s.doneWhen.length < 15) {
          s.doneWhen = 'Audience type and Sheets scopes are saved in Google Auth Platform.';
        }
      }
    }
    notes.push('Updated google-sheets Step 3 from retired /apis/credentials/consent to Google Auth Platform (console.cloud.google.com/auth/overview) with CASA AL1/AL2 note.');
  }

  if (slug === 'slack') {
    const step5 = guide.steps.find((s) => s.number === 5);
    if (step5 && !/30-day/i.test(step5.notes ?? '')) {
      step5.notes = `${step5.notes ? `${step5.notes} ` : ''}Low-usage apps face a 30-day resubmit cooldown (per 2026-11-02 Marketplace review guide).`;
      notes.push('Added 2026-11-02 Slack Marketplace 30-day low-usage resubmit cooldown note to Step 5.');
    }
  }

  if (slug === 'zoho-crm') {
    guide.verdictCard.developerPortalUrl = 'https://api-console.zoho.com/';
    const step2 = guide.steps.find((s) => s.number === 2);
    if (step2 && !step2.consoleUrl) {
      step2.consoleUrl = 'https://api-console.zoho.com/';
      notes.push('Added verified Zoho API Console URL (https://api-console.zoho.com/) to verdictCard and Step 2.');
    }
    guide.managedAuthCheck.toolkitSlug = 'zoho';
    guide.managedAuthCheck.status = 'available';
    guide.managedAuthCheck.docsUrl = 'https://docs.composio.dev/toolkits/zoho';
    notes.push('Corrected Composio toolkit URL to https://docs.composio.dev/toolkits/zoho (HTTP 200).');
  }

  if (slug === 'x-twitter') {
    guide.verdictCard.developerPortalUrl = 'https://developer.x.com/en/portal/dashboard';
    const step2 = guide.steps.find((s) => s.number === 2);
    if (step2) {
      step2.consoleUrl = 'https://developer.x.com/en/portal/dashboard';
      if (!/pkce/i.test(step2.notes ?? '')) {
        step2.notes = `${step2.notes ? `${step2.notes} ` : ''}Use OAuth 2.0 Authorization Code with PKCE (S256) in the X Developer Portal rather than legacy v1.1-only credentials.`;
      }
      notes.push('Added verified X Developer Portal URL and OAuth 2.0 PKCE guidance to Step 2.');
    }
    guide.managedAuthCheck.toolkitSlug = 'twitter';
    guide.managedAuthCheck.status = 'not_available';
    guide.managedAuthCheck.docsUrl = 'https://docs.composio.dev/toolkits/twitter';
    notes.push('Corrected Composio toolkit URL to https://docs.composio.dev/toolkits/twitter (HTTP 200; managed auth not available).');
  }

  if (slug === 'cal-com') {
    guide.managedAuthCheck.toolkitSlug = 'cal';
    guide.managedAuthCheck.status = 'available';
    guide.managedAuthCheck.docsUrl = 'https://docs.composio.dev/toolkits/cal';
    notes.push('Corrected Composio toolkit URL to https://docs.composio.dev/toolkits/cal (HTTP 200).');
  }

  if (slug === 'activecampaign') {
    guide.managedAuthCheck.toolkitSlug = 'active_campaign';
    guide.managedAuthCheck.status = 'available';
    guide.managedAuthCheck.docsUrl = 'https://docs.composio.dev/toolkits/active_campaign';
    notes.push('Corrected Composio toolkit URL to https://docs.composio.dev/toolkits/active_campaign (HTTP 200).');
  }

  if (slug === 'reddit') {
    guide.verdictCard.developerPortalUrl = 'https://www.reddit.com/prefs/apps';
    const step2 = guide.steps.find((s) => s.number === 2);
    if (step2 && !step2.consoleUrl) {
      step2.consoleUrl = 'https://www.reddit.com/prefs/apps';
      notes.push('Added verified Reddit apps console URL (https://www.reddit.com/prefs/apps) to verdictCard and Step 2.');
    }
  }

  if (slug === 'hubspot') {
    const step2 = guide.steps.find((s) => s.number === 2);
    if (step2 && !/legacy/i.test(step2.notes ?? '')) {
      step2.notes = `${step2.notes ? `${step2.notes} ` : ''}Note: HubSpot moved classic OAuth quickstart docs under /legacy-apps/; verify current Developer Platform app settings in your HubSpot developer account.`;
      notes.push('Added HubSpot 2026 legacy-apps doc redirect nuance to Step 2.');
    }
  }

  return notes;
}

async function main() {
  const { data: rows, error } = await supabase
    .from('guides')
    .select('slug, label, guide_json')
    .order('slug', { ascending: true });

  if (error || !rows) {
    console.error('Failed reading guides:', error?.message);
    process.exit(1);
  }

  let updatedCount = 0;
  let dashCleanedCount = 0;
  const changeLog: Array<{ slug: string; changes: string[] }> = [];

  for (const row of rows) {
    const slug = String(row.slug);
    const label = String(row.label);
    const originalJson = JSON.stringify(row.guide_json);
    let guide = structuredClone(row.guide_json) as Guide;

    const changes: string[] = [];
    const { replacements } = replaceUrlsInGuide(guide);
    changes.push(...replacements);
    changes.push(...applyTargetedFixes(slug, guide));

    // Strip non-excerpt Unicode em/en-dashes across ALL guides (preserving verbatim excerpt strings)
    const beforeDashJson = JSON.stringify(guide);
    guide = stripLongDashesDeep(guide);
    const afterDashJson = JSON.stringify(guide);
    if (beforeDashJson !== afterDashJson) {
      dashCleanedCount += 1;
      changes.push('Normalized non-excerpt Unicode long dashes to ASCII punctuation.');
    }

    if (JSON.stringify(guide) === originalJson) continue;

    // Strict Zod schema validation before persisting!
    const validated = GuideSchema.parse(guide);
    const { error: upErr } = await supabase
      .from('guides')
      .update({ guide_json: validated })
      .eq('slug', slug);

    if (upErr) {
      console.error(`Failed updating ${slug}:`, upErr.message);
      continue;
    }

    updatedCount += 1;
    // Keep label untouched (only genuinely audited demo guides stay human_reviewed)
    const meaningful = changes.filter((c) => !c.startsWith('Normalized non-excerpt'));
    if (meaningful.length > 0) {
      changeLog.push({ slug: `${slug} (${label})`, changes: meaningful });
    }
  }

  console.log(`\nUpdated ${updatedCount} Supabase guide rows (dash-cleaned: ${dashCleanedCount}).`);
  console.log('\n=== MEANINGFUL URL / 2026 FRESHNESS FIXES ===');
  for (const entry of changeLog) {
    console.log(`- ${entry.slug}:`);
    for (const c of entry.changes) console.log(`    * ${c}`);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
