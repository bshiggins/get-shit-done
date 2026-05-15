/**
 * GSD Tools Tests — Milestone helper API (Phase 2.01-01-01)
 *
 * Covers the four new exports added to sdk/src/query/helpers.ts:
 *   - SENTINEL_RANGES (ReadonlySet<number>)
 *   - isSentinelPhaseId(phaseId)
 *   - getMilestoneFromPhaseId(phaseId)
 *   - getPhaseDirFromPhaseId(phaseId, phaseName?, projectCode?)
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
  test('phaseId + phaseName + projectCode produces canonical dir', () => {
    assert.equal(
      getPhaseDirFromPhaseId('2.01', 'milestone-prefixed-phase-ids-migration', 'GSD'),
      'GSD-02.01-milestone-prefixed-phase-ids-migration',
    );
  });

  test('unpadded phaseId is normalized internally', () => {
    assert.equal(
      getPhaseDirFromPhaseId('2.1', 'foo bar', ''),
      '02.01-foo-bar',
    );
  });

  test('null phaseName returns padded phase ID alone (Assumption A2)', () => {
    assert.equal(getPhaseDirFromPhaseId('2.01', null), '02.01');
  });
});
