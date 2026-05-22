/**
 * GSD Tools Tests — Milestone helper API (Phase 2.01-01-01 + Plan 11)
 *
 * Covers the four new exports added to sdk/src/query/helpers.ts:
 *   - SENTINEL_RANGES (ReadonlySet<number>)
 *   - isSentinelPhaseId(phaseId)
 *   - getMilestoneFromPhaseId(phaseId)
 *   - getPhaseDirFromPhaseId(phaseId, phaseName?, projectCode?)
 *   - extractPhaseToken(dirName)
 *
 * Plan 11 (D-20) adds one-hyphen-then-dots assertions:
 *   - getPhaseDirFromPhaseId emits one-hyphen form (first sep is hyphen,
 *     deeper seps are dots): '2-01', '02-04.03' NOT '02-04-03'
 *   - extractPhaseToken accepts one-hyphen form: 'CK-02-04.03-slug' → '02-04.03'
 *   - generatePhaseSlug defensive guard: slug whose first hyphen-segment is
 *     pure-numeric gets a 'p-' prefix to avoid parser ambiguity
 *
 * Consumed via the generated CJS adapter at
 * get-shit-done/bin/lib/helpers.generated.cjs (created by Task 02.01-01-02
 * via `cd sdk && npm run gen:helpers`).
 *
 * Behaviors enumerated from PLAN.md task 02.01-01-01 <behavior> block.
 */

'use strict';

const { test, describe } = require('node:test');
const assert = require('node:assert/strict');

const {
  SENTINEL_RANGES,
  isSentinelPhaseId,
  getMilestoneFromPhaseId,
  getPhaseDirFromPhaseId,
  extractPhaseToken,
  getPhaseDisplayLabel,
} = require('../get-shit-done/bin/lib/helpers.generated.cjs');

// ─── SENTINEL_RANGES ────────────────────────────────────────────────────────

describe('SENTINEL_RANGES', () => {
  test('contains 0 and 999', () => {
    assert.equal(SENTINEL_RANGES.has(0), true);
    assert.equal(SENTINEL_RANGES.has(999), true);
  });

  test('does not contain in-band milestone integers', () => {
    assert.equal(SENTINEL_RANGES.has(1), false);
    assert.equal(SENTINEL_RANGES.has(2), false);
  });
});

// ─── isSentinelPhaseId ──────────────────────────────────────────────────────

describe('isSentinelPhaseId', () => {
  test('999.1 is sentinel', () => {
    assert.equal(isSentinelPhaseId('999.1'), true);
  });

  test('2.01 is not sentinel', () => {
    assert.equal(isSentinelPhaseId('2.01'), false);
  });

  test('0.1 is sentinel', () => {
    assert.equal(isSentinelPhaseId('0.1'), true);
  });

  test('999.01 (padded) is sentinel', () => {
    assert.equal(isSentinelPhaseId('999.01'), true);
  });

  test('empty input returns false', () => {
    assert.equal(isSentinelPhaseId(''), false);
  });
});

// ─── getMilestoneFromPhaseId ────────────────────────────────────────────────

describe('getMilestoneFromPhaseId', () => {
  test('padded single-decimal phase ID returns correct milestone', () => {
    assert.equal(getMilestoneFromPhaseId('2.01'), 'v2.0');
  });

  test('unpadded ROADMAP form is handled internally (Pitfall 5 guard)', () => {
    assert.equal(getMilestoneFromPhaseId('2.1'), 'v2.0');
  });

  test('multi-decimal phase ID uses top integer (D-08)', () => {
    assert.equal(getMilestoneFromPhaseId('2.4.1'), 'v2.0');
  });

  test('sentinel 999.1 returns null (D-07)', () => {
    assert.equal(getMilestoneFromPhaseId('999.1'), null);
  });

  test('sentinel 999.01 (padded) returns null', () => {
    assert.equal(getMilestoneFromPhaseId('999.01'), null);
  });

  test('sentinel 0.1 returns null (D-07)', () => {
    assert.equal(getMilestoneFromPhaseId('0.1'), null);
  });

  test('project_code prefix is stripped by normalizePhaseName', () => {
    assert.equal(getMilestoneFromPhaseId('GSD-2.01'), 'v2.0');
  });

  test('empty input returns null', () => {
    assert.equal(getMilestoneFromPhaseId(''), null);
  });
});

// ─── getPhaseDirFromPhaseId ─────────────────────────────────────────────────

describe('getPhaseDirFromPhaseId', () => {
  // ── Bracket model (GSD-02.02): Option-B on-disk form ─────────────────────
  // The D-20 one-hyphen flip is REVERTED. Emit form is now:
  //   {projectCode}.{milestone}-{allDotPhaseToken}-{slug}
  // The milestone (leading int of the phase token) is lifted into the prefix;
  // the phase token itself stays all-dot (no internal hyphen).

  test('[bracket] phaseId + phaseName + projectCode produces bracket-prefix dir', () => {
    // CK.02-02.01-foo-bar: project.milestone prefix, then full allDot token, then slug
    const result = getPhaseDirFromPhaseId('2.1', 'foo bar', 'CK');
    assert.equal(result, 'CK.02-02.01-foo-bar');
  });

  test('[bracket] no projectCode → bare all-dot phase token with slug', () => {
    // No project code → no milestone prefix; just allDotToken-slug
    const result = getPhaseDirFromPhaseId('2.1', 'foo bar', '');
    assert.equal(result, '02.01-foo-bar');
  });

  test('[bracket] null phaseName + projectCode → bare all-dot phase token (no slug, no prefix)', () => {
    // phaseName=null → return bare allDotPadded token only (no prefix, no slug)
    const result = getPhaseDirFromPhaseId('2.1', null, '');
    assert.equal(result, '02.01');
  });

  test('[bracket] deep 3-level: 2.4.3 → 02.04.03 (all-dot preserved, NO hyphen flip)', () => {
    // D-20 flip is GONE. All dots preserved in phase token.
    const result = getPhaseDirFromPhaseId('2.4.3', null, '');
    assert.equal(result, '02.04.03');
    // Verify NO hyphens in the bare token
    const hyphens = result.split('-').length - 1;
    assert.equal(hyphens, 0, `expected 0 hyphens in bare token '${result}', got ${hyphens}`);
  });

  test('[bracket] deep 3-level with project code: 2.4.3 + CK → CK.02-02.04.03-slug', () => {
    const result = getPhaseDirFromPhaseId('2.4.3', 'some slug', 'CK');
    assert.equal(result, 'CK.02-02.04.03-some-slug');
  });

  test('[bracket] 4-level input 2.4.3.7 → 02.04.03.07 (all-dot, no flip)', () => {
    const result = getPhaseDirFromPhaseId('2.4.3.7', null, '');
    assert.equal(result, '02.04.03.07');
  });

  test('[bracket] legacy hyphen-form input accepted (backwards-compat): 2-1 → 02.01', () => {
    // Input form '2-1' is pre-normalized to all-dot before processing
    const result = getPhaseDirFromPhaseId('2-1', null, '');
    assert.equal(result, '02.01');
  });

  test('[bracket] getMilestoneFromPhaseId still works with all-dot phase tokens', () => {
    // getMilestoneFromPhaseId derives from the top integer — model-agnostic
    assert.equal(getMilestoneFromPhaseId('2.01'), 'v2.0');
    assert.equal(getMilestoneFromPhaseId('02.04.03'), 'v2.0');
    assert.equal(getMilestoneFromPhaseId('999.01'), null); // sentinel preserved
  });

  // ── D-20 defensive slug guard (unchanged — still needed) ─────────────────

  test('[bracket] slug guard: digit-leading slug gets p- prefix', () => {
    // generatePhaseSlug guard still applies: '404 page' → 'p-404-page'
    const result = getPhaseDirFromPhaseId('2.01', '404 page', 'CK');
    // Expect: CK.02-02.01-p-404-page
    const slugPart = result.replace(/^CK\.02-02\.01-/, '');
    assert.ok(
      !/^\d/.test(slugPart),
      `Expected slug part '${slugPart}' NOT to start with a digit (defensive guard should have fired)`
    );
    assert.equal(result, 'CK.02-02.01-p-404-page');
  });

  test('[bracket] slug guard: normal slug is unchanged', () => {
    const result = getPhaseDirFromPhaseId('2.01', 'attorney flow', 'CK');
    assert.equal(result, 'CK.02-02.01-attorney-flow');
  });

  // ── Bare token (no project code) ─────────────────────────────────────────

  test('null phaseName returns bare all-dot phase token (Assumption A2 — bracket form)', () => {
    // No D-20 flip: '2.01' → '02.01' (all-dot, no hyphen)
    assert.equal(getPhaseDirFromPhaseId('2.01', null), '02.01');
    assert.equal(getPhaseDirFromPhaseId('2.1', null), '02.01');
  });
});

// ─── phaseTokenMatches (D-21) ───────────────────────────────────────────────
//
// These tests cover the numeric-segment-tolerant comparison introduced in
// Plan 13 to fix the ROOT CAUSE of the duplicate-dir symptom.
//
// The bug: normalizePhaseName pads the major number only and preserves the
// minor verbatim, so a computed phase like '02-3' would NOT match a canonical
// padded dir token like '02-03' under the old string-equality check.
// The fix: parse both tokens into integer segments (splitting on [-.]); compare
// component-wise so 2-3 / 02-3 / 02-03 all reconcile.

const { phaseTokenMatches } = require('../get-shit-done/bin/lib/core.cjs');

describe('phaseTokenMatches (D-21: numeric-segment-tolerant)', () => {
  // ── Exact-bug regression ─────────────────────────────────────────────────
  // This is THE duplicate-dir root cause: padded dir (CK-02-03-attorney-flow)
  // that an unpadded computed phase ('02-3') FAILED to match under old
  // string-equality logic and MUST match under new numeric logic.
  test('[D-21 REGRESSION] padded dir CK-02-03-attorney-flow matches unpadded phase 02-3', () => {
    assert.equal(phaseTokenMatches('CK-02-03-attorney-flow', '02-3'), true,
      'BUG REPRO: Old string-equality returned false here, causing duplicate-dir spawn');
  });

  // ── Core numeric tolerance cases ─────────────────────────────────────────
  test('both padded: CK-02-03-x matches 02-03', () => {
    assert.equal(phaseTokenMatches('CK-02-03-x', '02-03'), true);
  });

  test('unpadded dir 05-1-x matches 05-1 (unpadded-minor project unaffected)', () => {
    assert.equal(phaseTokenMatches('05-1-x', '05-1'), true);
  });

  test('[D-21] deep-decomp: CK-02-04.03-x matches 02-4.3 (one-hyphen first boundary + dotted deeper)', () => {
    assert.equal(phaseTokenMatches('CK-02-04.03-x', '02-4.3'), true);
  });

  test('[D-21] all unpadded segments reconcile: 2-3 vs 02-03', () => {
    assert.equal(phaseTokenMatches('02-03-slug', '2-3'), true);
  });

  // ── No false-match / spoofing guards (T-2.01-13-02) ─────────────────────
  test('different minor — no false match: CK-02-03-x does NOT match 02-4', () => {
    assert.equal(phaseTokenMatches('CK-02-03-x', '02-4'), false);
  });

  test('different major — no false match: CK-02-03-x does NOT match 03-3', () => {
    assert.equal(phaseTokenMatches('CK-02-03-x', '03-3'), false);
  });

  test('different deep level — no false match: CK-02-04.03-x does NOT match 02-4.4', () => {
    assert.equal(phaseTokenMatches('CK-02-04.03-x', '02-4.4'), false);
  });

  test('padding-only difference must NOT create false match on different value: 02-3 != 02-30', () => {
    assert.equal(phaseTokenMatches('02-03-foo', '02-30'), false,
      'SECURITY: 02-3 segments [2,3] must NOT match 02-30 segments [2,30]');
  });
});

// ─── getPhaseDisplayLabel (GSD-02.02 bracket retarget) ───────────────────────
//
// Signature change (option c, LOCKED):
//   getPhaseDisplayLabel(phaseId, projectCodeWithMilestone)
// The caller passes the already-joined project.milestone string (e.g. 'CK.02').
// The function emits '[CK.02] 02.01' — milestone IS inside the bracket.
// The bracket-model phase token (02.01) does NOT contain the milestone, so it
// cannot be derived internally — the caller provides the full prefix.

describe('getPhaseDisplayLabel', () => {
  test('[bracket] projectCodeWithMilestone + phaseId → [PROJ.MM] allDotToken', () => {
    // Core bracket assertion: milestone in the bracket, all-dot token after
    assert.equal(getPhaseDisplayLabel('2.1', 'CK.02'), '[CK.02] 02.01');
  });

  test('[bracket] GSD project form', () => {
    assert.equal(getPhaseDisplayLabel('2.1', 'GSD.02'), '[GSD.02] 02.01');
  });

  test('[bracket] deep phase token: 2.4.3 → [CK.02] 02.04.03 (all-dot token, no hyphen flip)', () => {
    assert.equal(getPhaseDisplayLabel('2.4.3', 'CK.02'), '[CK.02] 02.04.03');
  });

  test('[bracket] empty projectCodeWithMilestone → no bracket prefix, bare all-dot token', () => {
    assert.equal(getPhaseDisplayLabel('2.1', ''), '02.01');
  });

  test('[bracket] omitted projectCodeWithMilestone → no bracket prefix', () => {
    assert.equal(getPhaseDisplayLabel('2.1'), '02.01');
  });

  test('[bracket] result NEVER contains the literal word "Phase"', () => {
    const result = getPhaseDisplayLabel('2.1', 'CK.02');
    assert.ok(!result.includes('Phase'), `Expected no "Phase" in "${result}"`);
  });

  test('[bracket] result NEVER contains the literal word "Phase" when no project code', () => {
    const result = getPhaseDisplayLabel('3.2.1');
    assert.ok(!result.includes('Phase'), `Expected no "Phase" in "${result}"`);
  });

  test('[bracket] legacy all-dot input tolerated (backwards-compat)', () => {
    // Input '2.01' normalized → '02.01' (no D-20 flip, just padding)
    assert.equal(getPhaseDisplayLabel('2.01', 'GSD.02'), '[GSD.02] 02.01');
  });

  test('[bracket] legacy hyphen-form input tolerated (backwards-compat)', () => {
    // Input '2-01' pre-normalized → '02.01' (the hyphen form is an input form)
    assert.equal(getPhaseDisplayLabel('2-01', 'GSD.02'), '[GSD.02] 02.01');
  });
});

// ─── extractPhaseToken — bracket-prefix fix (GSD-02.02 Task 2) ───────────────
//
// extractPhaseToken(dirName) must parse bracket/Option-B dirs correctly.
// Bracket form: CK.02-02.01-slug — the '.' in the project prefix breaks the
// legacy '[A-Z]{1,6}-' branch, causing extractPhaseToken to return garbage.
// After the narrow fix, a new first branch handles 'CK.02-' prefix and
// returns the all-dot phase token '02.01'.

describe('extractPhaseToken (bracket-prefix branch)', () => {
  test('[bracket] CK.02-02.01-slug → 02.01 (new bracket-prefix branch)', () => {
    assert.equal(extractPhaseToken('CK.02-02.01-slug'), '02.01');
  });

  test('[bracket] GSD.02-02.02-name → 02.02 (GSD project bracket prefix)', () => {
    assert.equal(extractPhaseToken('GSD.02-02.02-name'), '02.02');
  });

  test('[bracket] CK.02-02.04.03-deep-slug → 02.04.03 (deep all-dot phase token)', () => {
    assert.equal(extractPhaseToken('CK.02-02.04.03-deep-slug'), '02.04.03');
  });

  test('[bracket] legacy CK-02-04.03-slug still works (no regression on old form)', () => {
    assert.equal(extractPhaseToken('CK-02-04.03-attorney-flow'), '02-04.03');
  });

  test('[bracket] plain 02-01-foo still works (no regression on plain one-hyphen)', () => {
    assert.equal(extractPhaseToken('02-01-foo'), '02-01');
  });

  test('[bracket] plain 02.01-slug → 02.01 (all-dot numeric form still works)', () => {
    assert.equal(extractPhaseToken('02.01-slug'), '02.01');
  });
});
