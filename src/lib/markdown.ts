import type { Guide } from './schema';
import { CONCEPT_DEFINITIONS } from './schema';
import { GATE_LABELS, formatDifficultyLabel, getRatingDisplayLabel, isExcerptMatchedNotJudged } from './rubric';
import { stripLongDashes } from './utils';

export function guideToMarkdown(guide: Guide): string {
  const v = guide.verdictCard;
  const lines: string[] = [];

  lines.push(`# ${guide.appName}: OAuth App Readiness Guide`);
  lines.push('');
  lines.push(`> **Use case:** ${guide.useCase.label}`);
  lines.push(`> **Provenance:** \`${guide.provenance}\` | **Last checked:** ${v.lastChecked}`);
  lines.push('');

  lines.push('## Verdict Card');
  lines.push('');
  lines.push(`- **Difficulty:** **${getRatingDisplayLabel(guide)}**`);
  lines.push(`- **Auth Type:** \`${v.authType}\`${v.shortCircuited ? ' (short-circuited)' : ''}`);
  lines.push(`- **Triggered Gates:** ${v.triggeredGates.length ? v.triggeredGates.map((g) => GATE_LABELS[g]).join(', ') : 'None'}`);
  if (v.unknownGates && v.unknownGates.length > 0) {
    lines.push(`- **Unknown Gates (could raise tier):** ${v.unknownGates.map((g) => GATE_LABELS[g]).join(', ')}`);
  }
  lines.push(`- **Hands-on setup effort:** ${v.timeModel.handsOnEffort.display ?? 'Not published'}: *${v.timeModel.handsOnEffort.basis}*`);
  lines.push(`- **Provider review/waiting time:** ${v.timeModel.providerReviewWait.display ?? 'Not published'}: *${v.timeModel.providerReviewWait.basis}*`);
  lines.push(`- **Likely calendar time (with rework):** ${v.timeModel.likelyCalendarTime.display ?? 'Not published'}: *${v.timeModel.likelyCalendarTime.basis}*`);
  lines.push(`- **Costs:** ${v.costs.summary}`);
  lines.push(`- **Biggest blocker:** ${v.biggestBlocker}`);
  lines.push(`- **Next action:** ${v.nextAction}`);
  lines.push('');
  lines.push(v.summary);
  lines.push('');

  lines.push('## Readiness Ladder (L1-L4)');
  lines.push('');
  lines.push('| Rung | Status | Difficulty | Summary | Blockers |');
  lines.push('| --- | --- | --- | --- | --- |');
  for (const r of v.ladder) {
    lines.push(
      `| **${r.id}**: ${r.title} | \`${r.status ?? 'not_rated'}\` | ${r.difficulty ?? 'Not rated'} | ${r.summary.replace(/\|/g, '\\|')} | ${(r.blockers.join('; ') || 'None').replace(/\|/g, '\\|')} |`
    );
  }
  lines.push('');

  lines.push('## The 4 Distinct Concepts for ' + guide.appName);
  lines.push('');
  lines.push(`- **${CONCEPT_DEFINITIONS.provider_oauth_app.label}:** ${guide.conceptClarification.provider_oauth_app}`);
  lines.push(`- **${CONCEPT_DEFINITIONS.integration.label}:** ${guide.conceptClarification.integration}`);
  lines.push(`- **${CONCEPT_DEFINITIONS.user_connection.label}:** ${guide.conceptClarification.user_connection}`);
  lines.push(`- **${CONCEPT_DEFINITIONS.managed_oauth_app.label}:** ${guide.conceptClarification.managed_oauth_app}`);
  lines.push('');

  lines.push('## Managed Auth Check (Composio)');
  lines.push('');
  lines.push(`- **Status:** \`${guide.managedAuthCheck.status}\``);
  lines.push(`- **Docs:** ${guide.managedAuthCheck.docsUrl}`);
  if (guide.managedAuthCheck.toolkitSlug) {
    lines.push(`- **Toolkit slug:** \`${guide.managedAuthCheck.toolkitSlug}\``);
  }
  lines.push(`- **Note:** ${guide.managedAuthCheck.managedAuthNote}`);
  for (const t of guide.managedAuthCheck.tradeoffs) {
    lines.push(`- Trade-off: ${t}`);
  }
  lines.push('');

  lines.push('## Prerequisites');
  lines.push('');
  for (const p of guide.prerequisites) {
    lines.push(`- **[${p.requiredForRung}] ${p.title}** (\`${p.status}\`, owner: \`${p.owner}\`): ${p.detail} [${p.claimIds.join(', ')}]`);
  }
  lines.push('');

  lines.push('## Numbered Setup Steps');
  lines.push('');
  for (const s of guide.steps) {
    lines.push(`### ${s.number}. ${s.title}`);
    lines.push(`- **Owner:** \`${s.owner}\`${s.ownerProof ? ` (proof: ${s.ownerProof})` : ''}`);
    lines.push(`- **Target Rung:** \`${s.targetRung}\` | **Concept:** \`${s.concept}\``);
    if (s.consoleUrl) lines.push(`- **Console URL:** ${s.consoleUrl}`);
    if (s.exactInputs.length) {
      lines.push('- **Inputs:**');
      for (const inp of s.exactInputs) {
        lines.push(`  - \`${inp.key}\`: \`${inp.value}\`${inp.isPlaceholder ? ' *(placeholder)*' : ''}`);
      }
    }
    lines.push(`- **Done when:** ${s.doneWhen}`);
    lines.push(`- **Claims:** ${s.claimIds.join(', ') || 'None'}`);
    lines.push('');
  }

  lines.push('## Copy-Ready Drafts (Replace `[PLACEHOLDERS]` Before Submitting)');
  lines.push('');
  for (const d of guide.drafts) {
    lines.push(`### [DRAFT] ${d.title}`);
    if (d.placeholders.length) {
      lines.push(`*Placeholders:* ${d.placeholders.map((p) => `\`${p}\``).join(', ')}`);
    }
    lines.push('');
    lines.push('```text');
    lines.push(d.content);
    lines.push('```');
    lines.push('');
  }

  lines.push('## Gotchas & Blocker Playbook');
  lines.push('');
  for (const g of guide.gotchas) {
    lines.push(`- **(${g.severity}) ${g.symptom}**`);
    lines.push(`  - *Workaround:* ${g.workaround}`);
    lines.push(`  - *Escalation:* ${g.escalationPath}`);
    lines.push(`  - *Claims:* ${g.claimIds.join(', ') || 'None'}`);
  }
  lines.push('');

  lines.push('## Verification Ledger');
  lines.push('');
  const st = guide.verificationLedger.stats;
  lines.push(
    `Pages read: ${st.pagesRead} | Blocked: ${st.pagesBlocked} | Claims extracted: ${st.claimsExtracted} | Excerpts verified: ${st.excerptsVerified} | Excerpts failed: ${st.excerptsFailed} | Judge supported: ${st.judgeSupported} | Downgraded: ${st.judgeDowngraded} | Probes run: ${st.probesRun}`
  );
  lines.push('');
  if (guide.verificationLedger.conflicts.length) {
    lines.push('### Conflicts (Official Beats Third-Party)');
    for (const c of guide.verificationLedger.conflicts) {
      lines.push(`- **${c.topic}** (\`${c.resolution}\`): ${c.summary}`);
    }
    lines.push('');
  }
  if (guide.verificationLedger.openQuestions.length) {
    lines.push('### Open Questions');
    for (const q of guide.verificationLedger.openQuestions) {
      lines.push(`- ${q}`);
    }
    lines.push('');
  }

  lines.push('## Sources & Evidence');
  lines.push('');
  for (const e of guide.evidence) {
    const judgeLabel = isExcerptMatchedNotJudged(e) ? ' *(excerpt matched, not judged)*' : '';
    lines.push(`- \`${e.id}\` **[${e.tag}]**${judgeLabel} ${e.claim}${e.sourceUrl ? ` (${e.sourceUrl})` : ''}`);
    if (e.excerpt) {
      lines.push(`  > "${e.excerpt}"`);
    }
    if (e.howToVerify && e.tag === 'UNKNOWN') {
      lines.push(`  - *How to verify:* ${e.howToVerify}`);
    }
  }
  lines.push('');

  return stripLongDashes(lines.join('\n'));
}

export function guideToCodingAgentInstructions(guide: Guide): string {
  const v = guide.verdictCard;
  const agentSteps = guide.steps.filter((s) => s.owner === 'AGENT_CAN_DO');
  const humanSteps = guide.steps.filter((s) => s.owner === 'YOU');
  const lines: string[] = [];

  lines.push(`# Coding Agent Task: Integrate ${guide.appName} (${v.authType})`);
  lines.push('');
  lines.push(`Target use case: ${guide.useCase.label}`);
  lines.push(`Overall difficulty: ${formatDifficultyLabel(v.difficulty, v.isLowerBound)} | Triggered gates: ${v.triggeredGates.join(', ') || 'none'}${v.unknownGates && v.unknownGates.length > 0 ? ` | Unknown gates: ${v.unknownGates.join(', ')}` : ''}`);
  lines.push(`Biggest blocker: ${v.biggestBlocker}`);
  lines.push('');
  lines.push('## Security Rules (Non-Negotiable)');
  lines.push('- Never commit client secrets, access tokens, or refresh tokens to source control or logs.');
  lines.push('- Store user connection tokens encrypted server-side per tenant/user.');
  lines.push('- Validate OAuth `state` parameter on callback (CSRF protection) and use PKCE when supported.');
  lines.push('');
  lines.push('## Keep These 4 Concepts Separate in Code & Docs');
  lines.push(`1. Provider OAuth App: ${guide.conceptClarification.provider_oauth_app}`);
  lines.push(`2. Integration: ${guide.conceptClarification.integration}`);
  lines.push(`3. User Connection: ${guide.conceptClarification.user_connection}`);
  lines.push(`4. Managed OAuth App: ${guide.conceptClarification.managed_oauth_app}`);
  lines.push('');
  lines.push('## Steps You Can Execute (AGENT_CAN_DO)');
  if (agentSteps.length === 0) {
    lines.push('- No autonomous code steps listed; inspect provider docs and review human steps below.');
  }
  for (const s of agentSteps) {
    lines.push(`- [ ] Step ${s.number}: **${s.title}** (${s.targetRung}): Done when: ${s.doneWhen}`);
    for (const inp of s.exactInputs) {
      lines.push(`  - \`${inp.key}\`: \`${inp.value}\``);
    }
  }
  lines.push('');
  lines.push('## Steps Requiring the Human Developer (YOU: Pause & Ask)');
  for (const s of humanSteps) {
    lines.push(`- [ ] Step ${s.number}: **${s.title}**${s.consoleUrl ? ` (${s.consoleUrl})` : ''}: Done when: ${s.doneWhen}`);
  }
  lines.push('');
  lines.push('## Known Gotchas to Guard Against');
  for (const g of guide.gotchas) {
    lines.push(`- **${g.symptom}** -> ${g.workaround}`);
  }
  lines.push('');
  lines.push('## Draft Config & Copy Templates');
  for (const d of guide.drafts) {
    lines.push(`### [DRAFT] ${d.title}`);
    lines.push('```text');
    lines.push(d.content);
    lines.push('```');
  }
  lines.push('');
  lines.push('## Reference Evidence');
  for (const src of guide.sources.slice(0, 12)) {
    lines.push(`- [${src.title}](${src.url}) (${src.type}, checked ${src.retrievedAt})`);
  }

  return stripLongDashes(lines.join('\n'));
}
