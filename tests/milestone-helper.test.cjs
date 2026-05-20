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
  // ── Plan 11 (D-20): one-hyphen-then-dots canonical form ───────────────────

  test('[D-20] phaseId + phaseName + projectCode produces one-hyphen dir', () => {
    // 2-01 → one hyphen after milestone integer, padded
    const result = getPhaseDirFromPhaseId('2-1', 'foo bar', 'GSD');
    assert.equal(result, 'GSD-02-01-foo-bar');
  });

  test('[D-20] unpadded dot input is tolerated (legacy backwards-compat)', () => {
    // '2.1' legacy all-dot form → '02-01-foo-bar' (first sep becomes hyphen)
    const result = getPhaseDirFromPhaseId('2.1', 'foo bar', '');
    assert.equal(result, '02-01-foo-bar');
  });

  test('[D-20] deep 3-level: 2.4.3 → 02-04.03 (ONLY first sep is hyphen, deeper are dots)', () => {
    // This is the critical D-20 assertion: NOT 02-04-03
    const result = getPhaseDirFromPhaseId('2.4.3', null);
    assert.equal(result, '02-04.03');
    // Also verify exactly ONE hyphen in the phase-token portion
    const token = result; // no slug appended when phaseName is null
    const hyphens = token.split('-').length - 1;
    assert.equal(hyphens, 1, `expected exactly 1 hyphen in '${token}', got ${hyphens}`);
  });

  test('[D-20] deep 3-level with project code: 2.4.3 → GSD-02-04.03-slug', () => {
    const result = getPhaseDirFromPhaseId('2.4.3', 'some slug', 'GSD');
    assert.equal(result, 'GSD-02-04.03-some-slug');
    // Phase token portion between project_code and slug has exactly ONE hyphen
    const tokenPart = result.replace(/^GSD-/, '').replace(/-some-slug$/, '');
    const tokenHyphens = tokenPart.split('-').length - 1;
    assert.equal(tokenHyphens, 1, `expected exactly 1 hyphen in token '${tokenPart}', got ${tokenHyphens}`);
  });

  test('[D-20] 4-level input 2.4.3.7 → 02-04.03.07 (ONLY first sep hyphen)', () => {
    const result = getPhaseDirFromPhaseId('2.4.3.7', null);
    assert.equal(result, '02-04.03.07');
  });

  test('[D-20] getMilestoneFromPhaseId still works with new hyphen form input', () => {
    // New hyphen-form IDs must still yield correct milestones
    assert.equal(getMilestoneFromPhaseId('2-01'), 'v2.0');
    assert.equal(getMilestoneFromPhaseId('02-04.03'), 'v2.0');
    assert.equal(getMilestoneFromPhaseId('999-01'), null); // sentinel preserved
  });

  test('[D-20] extractPhaseToken strips project_code and returns one-hyphen token', () => {
    // CK-02-04.03-attorney-flow → 02-04.03
    assert.equal(extractPhaseToken('CK-02-04.03-attorney-flow'), '02-04.03');
    // GSD-02-01-foo → 02-01
    assert.equal(extractPhaseToken('GSD-02-01-foo'), '02-01');
    // Plain token without project_code
    assert.equal(extractPhaseToken('02-01-foo'), '02-01');
  });

  // ── D-20 defensive slug guard ─────────────────────────────────────────────

  test('[D-20] slug guard: digit-leading slug gets p- prefix (e.g. "404 page" → dir with p-prefix)', () => {
    // getPhaseDirFromPhaseId calls generatePhaseSlug internally.
    // '404 page' → slug '404-page' → first segment '404' is pure-numeric
    // → guarded to 'p-404-page' so parser cannot mistake it for a phase sub-index.
    const result = getPhaseDirFromPhaseId('2-01', '404 page', 'GSD');
    // The slug part must start with a non-digit (defensive guard fired)
    const slugPart = result.replace(/^GSD-02-01-/, '');
    assert.ok(
      !/^\d/.test(slugPart),
      `Expected slug part '${slugPart}' NOT to start with a digit (defensive guard should have fired)`
    );
    assert.equal(result, 'GSD-02-01-p-404-page');
  });

  test('[D-20] slug guard: normal slug (not digit-leading) is unchanged', () => {
    // 'attorney flow' → slug 'attorney-flow' → first segment 'attorney' is NOT numeric → no guard
    const result = getPhaseDirFromPhaseId('2-01', 'attorney flow', 'GSD');
    assert.equal(result, 'GSD-02-01-attorney-flow');
  });

  // ── Pre-D-20 existing tests preserved ────────────────────────────────────

  test('null phaseName returns padded phase ID alone (Assumption A2)', () => {
    // With D-20: '2.01' → '02-01' (one-hyphen canonical)
    assert.equal(getPhaseDirFromPhaseId('2.01', null), '02-01');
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

// ─── getPhaseDisplayLabel (D-25) ──────────────────────────────────────────────

describe('getPhaseDisplayLabel', () => {
  test('[D-25] basic: project code + simple phase ID → bracketed label', () => {
    assert.equal(getPhaseDisplayLabel('2-1', 'GSD'), '[GSD] 02-01');
  });

  test('[D-25] deep-decomp: 2.4.3 → one-hyphen-then-dots canonical form', () => {
    assert.equal(getPhaseDisplayLabel('2.4.3', 'CK'), '[CK] 02-04.03');
  });

  test('[D-25] empty projectCode → no bracket prefix, canonical id only', () => {
    assert.equal(getPhaseDisplayLabel('2-01', ''), '02-01');
  });

  test('[D-25] omitted projectCode → no bracket prefix', () => {
    assert.equal(getPhaseDisplayLabel('2-01'), '02-01');
  });

  test('[D-25] result NEVER contains the literal word "Phase"', () => {
    const result = getPhaseDisplayLabel('2-1', 'GSD');
    assert.ok(!result.includes('Phase'), `Expected no "Phase" in "${result}"`);
  });

  test('[D-25] result NEVER contains the literal word "Phase" when no project code', () => {
    const result = getPhaseDisplayLabel('3.2.1');
    assert.ok(!result.includes('Phase'), `Expected no "Phase" in "${result}"`);
  });

  test('[D-25] legacy all-dot input is tolerated (backwards-compat)', () => {
    assert.equal(getPhaseDisplayLabel('2.01', 'GSD'), '[GSD] 02-01');
  });

  test('[D-25] padded input accepted: 02-01 → same canonical form', () => {
    assert.equal(getPhaseDisplayLabel('02-01', 'GSD'), '[GSD] 02-01');
  });
});
