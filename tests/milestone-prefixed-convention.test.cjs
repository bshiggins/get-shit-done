/**
 * GSD Tools Tests — Bracket/Option-B phase ID convention (W021)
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
 *   - W021 emits the bracket-form recovery command `--convention bracket`.
 *   - Bracket/Option-B heading form (`### [GSD.02] 02.02: name`) is recognized
 *     by phaseRe and phasePattern.
 *   - `PHASE_TOKEN_FROM_DIR_RE` extracts phase token from Option-B dir `CK.02-02.01-slug`.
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
// W021: Milestone prefix mismatch (legacy Phase keyword form)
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

  test('mismatched prefix (v2.0 section, Phase 1.01) -> W021 fires with bracket recovery command', () => {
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
    // W021 must include the next-step pointer with bracket convention
    assert.ok(
      w021.includes('roadmap upgrade'),
      `W021 should include 'roadmap upgrade' next-step pointer: ${w021}`
    );
    assert.ok(
      w021.includes('--convention bracket'),
      `W021 should include '--convention bracket' (not milestone-prefixed): ${w021}`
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

    assert.deepEqual(Object.keys(rmap).sort(), Object.keys(consist).sort());
    assert.equal(rmap.passed, consist.passed);
    assert.equal(rmap.warning_count, consist.warning_count);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Bracket/Option-B heading form: phaseRe + phasePattern
// ─────────────────────────────────────────────────────────────────────────────

describe('bracket heading form: phaseRe + phasePattern', () => {
  let tmpDir;
  beforeEach(() => { tmpDir = createTempProject(); });
  afterEach(() => { cleanup(tmpDir); });

  test('[bracket] correctly-bracketed ROADMAP (matching section + heading) -> no W021', () => {
    // Bracket-form headings: ### [GSD.02] 02: Setup (no "Phase" keyword)
    // Section milestone v2.0 should match phase 02 (integer prefix 2 = milestone 02)
    writeRoadmap(tmpDir, [
      '# Roadmap',
      '',
      '## [GSD] v2.0 — Current',
      '',
      '### [GSD.02] 02: Setup',
      '',
    ].join('\n'));
    writeStateMd(tmpDir, 'v2.0');
    writeConfigJson(tmpDir);

    const out = parseValidateOutput(runGsdTools('roadmap validate', tmpDir));
    assert.ok(
      !out.warnings.some(w => typeof w === 'string' && w.includes('[W021]')),
      `Correctly bracketed ROADMAP must NOT fire W021: ${JSON.stringify(out.warnings)}`
    );
  });

  test('[bracket] bracket heading with subphase (### [GSD.02] 02.03: Name) -> recognized, no false-positive W021', () => {
    // Bracket heading with subphase: phase=02.03, milestone=02, section v2.0 → no W021
    writeRoadmap(tmpDir, [
      '# Roadmap',
      '',
      '## [GSD] v2.0 — Active',
      '',
      '### [GSD.02] 02.03: Feature',
      '',
    ].join('\n'));
    writeStateMd(tmpDir, 'v2.0');
    writeConfigJson(tmpDir);

    const out = parseValidateOutput(runGsdTools('roadmap validate', tmpDir));
    assert.ok(
      !out.warnings.some(w => typeof w === 'string' && w.includes('[W021]')),
      `Bracket heading [GSD.02] 02.03 must NOT fire W021 under v2.0: ${JSON.stringify(out.warnings)}`
    );
  });

  test('[bracket] bracket heading mismatched milestone -> W021 fires', () => {
    // Bracket heading [GSD.01] 01: Setup inside v2.0 section → W021 (phase 01 implies v1.0, not v2.0)
    writeRoadmap(tmpDir, [
      '# Roadmap',
      '',
      '## [GSD] v2.0 — Active',
      '',
      '### [GSD.01] 01: OldPhase',
      '',
    ].join('\n'));
    writeStateMd(tmpDir, 'v2.0');
    writeConfigJson(tmpDir);

    const out = parseValidateOutput(runGsdTools('roadmap validate', tmpDir));
    const w021 = out.warnings.find(w => typeof w === 'string' && w.includes('[W021]'));
    assert.ok(w021, `Expected W021 for bracket heading [GSD.01] 01 under v2.0: ${JSON.stringify(out.warnings)}`);
    // W021 recovery command should be bracket form
    assert.ok(
      w021.includes('--convention bracket'),
      `W021 should include '--convention bracket': ${w021}`
    );
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// PHASE_TOKEN_FROM_DIR_RE: bracket/Option-B dir form
// ─────────────────────────────────────────────────────────────────────────────

describe('PHASE_TOKEN_FROM_DIR_RE: Option-B dir token extraction', () => {
  test('[bracket] extracts phase token from Option-B dir CK.02-02.01-slug', () => {
    // Direct unit test of PHASE_TOKEN_FROM_DIR_RE from verify.cjs
    // CK.02-02.01-slug → '02.01' (strip bracket prefix CK.02-, extract phase token)
    const { PHASE_TOKEN_FROM_DIR_RE } = (() => {
      // Patch: inline the regex from verify.cjs to unit-test it
      // The current regex is /^(?:[A-Z]{1,6}-)?(\d+[A-Z]?(?:-\d+(?:\.\d+)*|(?:\.\d+)*))(?:-|$)/i
      // After retarget it must also match CK.02-02.01-slug
      // We test via a full validate round-trip using a temp project with bracket dirs
      return { PHASE_TOKEN_FROM_DIR_RE: null }; // not directly testable — use round-trip below
    })();

    // Round-trip test: bracket dir CK.02-02.01-slug must be recognized as a phase dir
    // by the consistency validator (disk-phase extraction uses PHASE_TOKEN_FROM_DIR_RE)
    const tmpDir = createTempProject();
    try {
      // Set up a bracket-form ROADMAP with a matching dir
      fs.writeFileSync(
        path.join(tmpDir, '.planning', 'ROADMAP.md'),
        [
          '# Roadmap',
          '',
          '## [CK] v2.0 — Active',
          '',
          '### [CK.02] 02.01: Setup',
          '',
        ].join('\n')
      );
      fs.writeFileSync(
        path.join(tmpDir, '.planning', 'STATE.md'),
        '---\nmilestone: v2.0\n---\n\n# State\n'
      );
      fs.writeFileSync(
        path.join(tmpDir, '.planning', 'config.json'),
        JSON.stringify({ model_profile: 'balanced', project_code: 'CK' }, null, 2)
      );
      // Create bracket-form dir
      const phaseDir = path.join(tmpDir, '.planning', 'phases', 'CK.02-02.01-setup');
      fs.mkdirSync(phaseDir, { recursive: true });
      fs.writeFileSync(path.join(phaseDir, '02.01-01-PLAN.md'), '# Plan\n');

      const out = parseValidateOutput(runGsdTools('roadmap validate', tmpDir));
      // No "Phase 02.01 exists on disk but not in ROADMAP" warning → regex works
      const diskNotRoadmap = out.warnings.filter(w =>
        typeof w === 'string' && w.includes('exists on disk but not in ROADMAP')
      );
      assert.equal(diskNotRoadmap.length, 0,
        `PHASE_TOKEN_FROM_DIR_RE must match bracket dir CK.02-02.01-setup; got warnings: ${JSON.stringify(out.warnings)}`);
    } finally {
      cleanup(tmpDir);
    }
  });

  test('[bracket] bracket dir CK.02-02.01-slug not in ROADMAP -> warns correctly', () => {
    // When the bracket dir exists but ROADMAP has no matching entry, validator warns.
    // This confirms the dir IS parsed (we get the right warning, not silence).
    const tmpDir = createTempProject();
    try {
      fs.writeFileSync(
        path.join(tmpDir, '.planning', 'ROADMAP.md'),
        ['# Roadmap', '', '## v2.0 Active', ''].join('\n')
      );
      fs.writeFileSync(
        path.join(tmpDir, '.planning', 'STATE.md'),
        '---\nmilestone: v2.0\n---\n\n# State\n'
      );
      fs.writeFileSync(
        path.join(tmpDir, '.planning', 'config.json'),
        JSON.stringify({ model_profile: 'balanced' }, null, 2)
      );
      const phaseDir = path.join(tmpDir, '.planning', 'phases', 'CK.02-02.01-missing');
      fs.mkdirSync(phaseDir, { recursive: true });
      fs.writeFileSync(path.join(phaseDir, 'placeholder.md'), '# placeholder\n');

      const out = parseValidateOutput(runGsdTools('roadmap validate', tmpDir));
      // Should warn that the bracket-form dir phase is on disk but not in ROADMAP
      const diskNotRoadmap = out.warnings.filter(w =>
        typeof w === 'string' && w.includes('exists on disk but not in ROADMAP')
      );
      assert.ok(diskNotRoadmap.length >= 1,
        `Expected 'exists on disk but not in ROADMAP' warning for bracket dir; got: ${JSON.stringify(out.warnings)}`);
    } finally {
      cleanup(tmpDir);
    }
  });
});
