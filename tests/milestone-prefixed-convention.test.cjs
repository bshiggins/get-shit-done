/**
 * GSD Tools Tests — Milestone-prefixed phase ID convention (W021)
 *
 * Covers:
 *   - W021 fires when a phase ID's integer prefix doesn't match its
 *     enclosing milestone section heading (`## [GSD] v2.0 — …` with
 *     `### Phase 1.01: …` inside).
 *   - W021 does NOT fire when the prefix matches (`## v1.0` + `### Phase 1.01`).
 *   - W021 does NOT fire for sentinel ranges (`### Phase 999.1`,
 *     `### Phase 0.1`) — `getMilestoneFromPhaseId` returns null.
 *   - W021 does NOT fire when the ROADMAP has no milestone section
 *     headings (free-form roadmap — section milestone is null).
 *   - `gsd-tools roadmap validate` returns the same JSON shape as
 *     `gsd-tools validate consistency` for a clean project.
 */

const { test, describe, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { runGsdTools, createTempProject, cleanup } = require('./helpers.cjs');

// ─── Helpers ────────────────────────────────────────────────────────────────

function writeRoadmap(tmpDir, content) {
  fs.writeFileSync(path.join(tmpDir, '.planning', 'ROADMAP.md'), content);
}

function writeStateMd(tmpDir, milestone = 'v2.0') {
  fs.writeFileSync(
    path.join(tmpDir, '.planning', 'STATE.md'),
    `---\nmilestone: ${milestone}\n---\n\n# State\n`
  );
}

function writeConfigJson(tmpDir, overrides = {}) {
  fs.writeFileSync(
    path.join(tmpDir, '.planning', 'config.json'),
    JSON.stringify({ model_profile: 'balanced', commit_docs: true, ...overrides }, null, 2)
  );
}

function parseValidateOutput(result) {
  assert.ok(result.success, `Command failed: ${result.error}\nOutput: ${result.output}`);
  return JSON.parse(result.output);
}

// ─────────────────────────────────────────────────────────────────────────────
// W021: Milestone prefix mismatch
// ─────────────────────────────────────────────────────────────────────────────

describe('W021: Milestone prefix mismatch', () => {
  let tmpDir;
  beforeEach(() => { tmpDir = createTempProject(); });
  afterEach(() => { cleanup(tmpDir); });

  test('matching prefix and section (v1.0 + Phase 1.01) -> no W021', () => {
    writeRoadmap(tmpDir, [
      '# Roadmap',
      '',
      '## [GSD] v1.0 — Foo',
      '',
      '### Phase 1.01: Setup',
      '',
    ].join('\n'));
    writeStateMd(tmpDir, 'v1.0');
    writeConfigJson(tmpDir);

    const out = parseValidateOutput(runGsdTools('roadmap validate', tmpDir));
    assert.ok(
      !out.warnings.some(w => typeof w === 'string' && w.includes('[W021]')),
      `Did not expect W021: ${JSON.stringify(out.warnings)}`
    );
  });

  test('mismatched prefix (v2.0 section, Phase 1.01) -> W021 fires', () => {
    writeRoadmap(tmpDir, [
      '# Roadmap',
      '',
      '## [GSD] v2.0 — Bar',
      '',
      '### Phase 1.01: Mismatch',
      '',
    ].join('\n'));
    writeStateMd(tmpDir, 'v2.0');
    writeConfigJson(tmpDir);

    const out = parseValidateOutput(runGsdTools('roadmap validate', tmpDir));
    const w021 = out.warnings.find(w => typeof w === 'string' && w.includes('[W021]'));
    assert.ok(w021, `Expected W021 in warnings: ${JSON.stringify(out.warnings)}`);
    assert.ok(w021.includes('1.01'), `W021 should reference phase 1.01: ${w021}`);
    assert.ok(w021.includes('v2.0'), `W021 should reference section v2.0: ${w021}`);
    assert.ok(w021.includes('v1.0'), `W021 should reference derived v1.0: ${w021}`);
    // GSD-02.01-09-03-discovery: W021 must include the next-step pointer
    // to the migration tool so users hitting the warning in /gsd-health
    // discover the upgrade command inline (no `--help` grep required).
    assert.ok(
      w021.includes('roadmap upgrade'),
      `W021 should include 'roadmap upgrade' next-step pointer: ${w021}`
    );
    assert.ok(
      w021.includes('--convention milestone-prefixed'),
      `W021 should include '--convention milestone-prefixed' flag: ${w021}`
    );
  });

  test('sentinel range (Phase 999.1 inside v2.0 section) -> no W021', () => {
    writeRoadmap(tmpDir, [
      '# Roadmap',
      '',
      '## [GSD] v2.0 — Bar',
      '',
      '### Phase 999.1: Backlog item',
      '',
    ].join('\n'));
    writeStateMd(tmpDir, 'v2.0');
    writeConfigJson(tmpDir);

    const out = parseValidateOutput(runGsdTools('roadmap validate', tmpDir));
    assert.ok(
      !out.warnings.some(w => typeof w === 'string' && w.includes('[W021]')),
      `Did not expect W021 for sentinel 999.1: ${JSON.stringify(out.warnings)}`
    );
  });

  test('sentinel range (Phase 0.1 spike inside v2.0 section) -> no W021', () => {
    writeRoadmap(tmpDir, [
      '# Roadmap',
      '',
      '## [GSD] v2.0 — Bar',
      '',
      '### Phase 0.1: Research spike',
      '',
    ].join('\n'));
    writeStateMd(tmpDir, 'v2.0');
    writeConfigJson(tmpDir);

    const out = parseValidateOutput(runGsdTools('roadmap validate', tmpDir));
    assert.ok(
      !out.warnings.some(w => typeof w === 'string' && w.includes('[W021]')),
      `Did not expect W021 for sentinel 0.1: ${JSON.stringify(out.warnings)}`
    );
  });

  test('free-form roadmap (no milestone heading) -> no W021, no throw', () => {
    writeRoadmap(tmpDir, [
      '# Roadmap',
      '',
      '### Phase 1: Setup',
      '### Phase 2: Build',
      '',
    ].join('\n'));
    writeConfigJson(tmpDir);

    const out = parseValidateOutput(runGsdTools('roadmap validate', tmpDir));
    assert.ok(
      !out.warnings.some(w => typeof w === 'string' && w.includes('[W021]')),
      `Did not expect W021 in free-form roadmap: ${JSON.stringify(out.warnings)}`
    );
  });

  test('[D-20] matching prefix one-hyphen form (v1.0 + Phase 1-01) -> no W021', () => {
    // After the D-20 flip, ROADMAP headings use one-hyphen form.
    // W021 must still correctly validate — no false positive for `Phase 1-01` under v1.0.
    writeRoadmap(tmpDir, [
      '# Roadmap',
      '',
      '## [GSD] v1.0 — Foo',
      '',
      '### Phase 1-01: Setup',
      '',
    ].join('\n'));
    writeStateMd(tmpDir, 'v1.0');
    writeConfigJson(tmpDir);

    const out = parseValidateOutput(runGsdTools('roadmap validate', tmpDir));
    assert.ok(
      !out.warnings.some(w => typeof w === 'string' && w.includes('[W021]')),
      `Did not expect W021 for one-hyphen Phase 1-01 under v1.0: ${JSON.stringify(out.warnings)}`
    );
  });

  test('[D-20] mismatched prefix one-hyphen form (v2.0 section, Phase 1-01) -> W021 fires', () => {
    writeRoadmap(tmpDir, [
      '# Roadmap',
      '',
      '## [GSD] v2.0 — Bar',
      '',
      '### Phase 1-01: Mismatch',
      '',
    ].join('\n'));
    writeStateMd(tmpDir, 'v2.0');
    writeConfigJson(tmpDir);

    const out = parseValidateOutput(runGsdTools('roadmap validate', tmpDir));
    const w021 = out.warnings.find(w => typeof w === 'string' && w.includes('[W021]'));
    assert.ok(w021, `Expected W021 for one-hyphen Phase 1-01 under v2.0: ${JSON.stringify(out.warnings)}`);
    assert.ok(w021.includes('v2.0'), `W021 should reference section v2.0: ${w021}`);
    assert.ok(w021.includes('v1.0'), `W021 should reference derived v1.0: ${w021}`);
  });

  test('`roadmap validate` and `validate consistency` return the same shape', () => {
    writeRoadmap(tmpDir, [
      '# Roadmap',
      '',
      '## [GSD] v1.0 — Foo',
      '',
      '### Phase 1.01: Setup',
      '',
    ].join('\n'));
    writeStateMd(tmpDir, 'v1.0');
    writeConfigJson(tmpDir);

    const rmap = parseValidateOutput(runGsdTools('roadmap validate', tmpDir));
    const consist = parseValidateOutput(runGsdTools('validate consistency', tmpDir));

    // Same top-level keys / passed flag / warning_count.
    assert.deepEqual(Object.keys(rmap).sort(), Object.keys(consist).sort());
    assert.equal(rmap.passed, consist.passed);
    assert.equal(rmap.warning_count, consist.warning_count);
  });
});
