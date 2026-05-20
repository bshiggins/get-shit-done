#!/usr/bin/env node
/**
 * Generator for the Milestone-helper CJS artifact.
 *
 * Imports the compiled ESM output from sdk/dist/query/helpers.js, captures
 * normalizePhaseName + isSentinelPhaseId + getMilestoneFromPhaseId +
 * getPhaseDirFromPhaseId via Function.prototype.toString(), inlines the
 * non-exported helper generatePhaseSlug (from phase-lifecycle-policy),
 * then emits get-shit-done/bin/lib/helpers.generated.cjs.
 *
 * Run: cd sdk && npm run gen:helpers
 * Freshness check: node sdk/scripts/check-helpers-fresh.mjs
 *
 * Why we embed normalizePhaseName here instead of requiring it from
 * core.cjs's hand-synced copy: the gen-script is the single source of
 * sync, and the embedded function body is regenerated from the same
 * SDK TypeScript source. ADR-3524 alignment: SDK owns behavior; this
 * adapter is a delegation point that downstream CJS modules require.
 * core.cjs:646's pre-existing hand-synced copy is out of scope for
 * Phase 2.01 (PATTERNS.md: "the new helpers are additional exports,
 * not replacements for core.cjs's copy in this phase").
 */

import { writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const BANNER = `'use strict';

/**
 * GENERATED FILE — DO NOT EDIT.
 *
 * Source: sdk/src/query/helpers.ts
 * Regenerate: cd sdk && npm run gen:helpers
 *
 * Milestone Helper API — pure-function exports for Phase 2.01
 * milestone-prefixed phase ID convention (D-06/D-07/D-08/D-17/D-25):
 *   - SENTINEL_RANGES: ReadonlySet<number>
 *   - isSentinelPhaseId(phaseId): boolean
 *   - getMilestoneFromPhaseId(phaseId): string | null
 *   - getPhaseDirFromPhaseId(phaseId, phaseName?, projectCode?): string | null
 *   - getPhaseDisplayLabel(phaseId, projectCode?): string
 *
 * normalizePhaseName + generatePhaseSlug are embedded as local helpers so
 * downstream CJS consumers can require this adapter without any further
 * dependency on core.cjs's hand-synced copies.
 */

`;

/**
 * Build the CJS content string. Exported so the freshness-check script can
 * import this function directly instead of duplicating the build logic.
 */
export async function buildHelpersCjs() {
  const helpersUrl = new URL('../dist/query/helpers.js', import.meta.url);
  const policyUrl = new URL('../dist/query/phase-lifecycle-policy.js', import.meta.url);

  const {
    SENTINEL_RANGES,
    isSentinelPhaseId,
    getMilestoneFromPhaseId,
    getPhaseDirFromPhaseId,
    extractPhaseToken,
    getPhaseDisplayLabel,
    normalizePhaseName,
  } = await import(helpersUrl.href);
  const { generatePhaseSlug } = await import(policyUrl.href);

  // Serialize the Set literally — Function.prototype.toString does not work
  // for non-function values.
  const sentinelLiteral = `const SENTINEL_RANGES = new Set([${Array.from(SENTINEL_RANGES).join(', ')}]);`;

  const normalizePhaseNameBody = normalizePhaseName.toString();
  const generatePhaseSlugBody = generatePhaseSlug.toString();
  const isSentinelPhaseIdBody = isSentinelPhaseId.toString();
  const getMilestoneFromPhaseIdBody = getMilestoneFromPhaseId.toString();
  const getPhaseDirFromPhaseIdBody = getPhaseDirFromPhaseId.toString();
  const extractPhaseTokenBody = extractPhaseToken.toString();
  const getPhaseDisplayLabelBody = getPhaseDisplayLabel.toString();

  const parts = [
    BANNER.trimEnd(),
    '',
    sentinelLiteral,
    '',
    normalizePhaseNameBody,
    '',
    generatePhaseSlugBody,
    '',
    isSentinelPhaseIdBody,
    '',
    getMilestoneFromPhaseIdBody,
    '',
    getPhaseDirFromPhaseIdBody,
    '',
    extractPhaseTokenBody,
    '',
    getPhaseDisplayLabelBody,
    '',
    'module.exports = { SENTINEL_RANGES, isSentinelPhaseId, getMilestoneFromPhaseId, getPhaseDirFromPhaseId, extractPhaseToken, getPhaseDisplayLabel };',
    '',
  ];

  return parts.join('\n');
}

async function main() {
  const content = await buildHelpersCjs();
  const outPath = fileURLToPath(
    new URL('../../get-shit-done/bin/lib/helpers.generated.cjs', import.meta.url),
  );
  await writeFile(outPath, content, 'utf-8');
  console.log(`Written: ${outPath}`);
}

// Only run main() when this file is the entry point, not when imported.
const scriptPath = fileURLToPath(import.meta.url);
const entryPath = process.argv[1] ? new URL(process.argv[1], 'file://').pathname : '';
if (scriptPath === entryPath || process.argv[1] === scriptPath) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
