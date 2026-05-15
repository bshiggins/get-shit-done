/**
 * Phase 2.01, plan 02 — backwards-compat heading discovery.
 *
 * The two heading regex patterns in `sdk/src/query/roadmap.ts`
 * (`searchPhaseInContent` at :494 and `roadmapAnalyze` at :656)
 * historically required the form `### Phase N:` — they did not tolerate
 * an optional `[bracket-token] ` between the heading hashes and "Phase".
 * Symptom (discovered while bootstrapping this very phase):
 * `### [GSD] Phase 2.01: …` was silently invisible to `roadmapGetPhase`.
 *
 * D-03 folds the fix into this phase: both patterns now accept an
 * optional `(?:\[[^\]]+\]\s*)?` group. The bracket class `[^\]]+`
 * forbids nested brackets and bounds the match.
 *
 * Tests below cover the 5 behaviors enumerated in the plan:
 *   1. `[GSD] Phase 2.01` discovery
 *   2. Bare `Phase 2.01` discovery (no bracket)
 *   3. Legacy `Phase 3` (integer, no decimal) regression guard
 *   4. `roadmapAnalyze` discovers mixed bracketed + unbracketed phases
 *   5. `[DEPRECATED] Phase 2.01` tolerated (Pitfall 4 — intentional
 *      permissiveness; the bracket class is content-agnostic by design)
 *
 * The SDK is invoked directly via `require('../sdk/dist/query/roadmap.js')`
 * — NOT through `gsd-tools.cjs`, which carries a parallel CJS copy of
 * the regex (out of scope for this plan; see SUMMARY follow-ups).
 */

'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

// Direct SDK require — the patched code under test.
const sdkRoadmap = require('../sdk/dist/query/roadmap.js');
const { roadmapGetPhase, roadmapAnalyze } = sdkRoadmap;

/**
 * Build a minimal temp project with a custom ROADMAP body. Mirrors the
 * `createTempProject` shape from `tests/helpers.cjs` but inline so the
 * test file is self-contained (per the existing CJS test style in
 * `tests/bug-3537-padded-id-against-unpadded-roadmap.test.cjs`).
 */
function tmpProjectWithRoadmap(roadmapBody) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gsd-bcompat-phaseid-'));
  fs.mkdirSync(path.join(tmp, '.planning', 'phases'), { recursive: true });
  fs.writeFileSync(path.join(tmp, '.planning', 'ROADMAP.md'), roadmapBody);
  return tmp;
}

function cleanup(tmp) {
  fs.rmSync(tmp, { recursive: true, force: true });
}

test('roadmapGetPhase finds `### [GSD] Phase 2.01:` (bracketed project_code prefix)', async () => {
  const body = [
    '# Roadmap',
    '',
    '## v2.0 Milestone',
    '',
    '### [GSD] Phase 2.01: Foo Bar',
    '',
    '**Goal:** prove bracket tolerance',
    '',
  ].join('\n') + '\n';

  const tmp = tmpProjectWithRoadmap(body);
  try {
    const result = await roadmapGetPhase(['2.01'], tmp);
    const data = result.data;
    assert.equal(data.found, true, 'phase must be discovered');
    assert.equal(data.phase_number, '2.01');
    assert.equal(data.phase_name, 'Foo Bar');
    assert.equal(data.goal, 'prove bracket tolerance');
  } finally {
    cleanup(tmp);
  }
});

test('roadmapGetPhase finds bare `### Phase 2.01:` (no bracket prefix)', async () => {
  const body = [
    '# Roadmap',
    '',
    '## v2.0 Milestone',
    '',
    '### Phase 2.01: Foo Bar',
    '',
    '**Goal:** prove bare form still works',
    '',
  ].join('\n') + '\n';

  const tmp = tmpProjectWithRoadmap(body);
  try {
    const result = await roadmapGetPhase(['2.01'], tmp);
    const data = result.data;
    assert.equal(data.found, true);
    assert.equal(data.phase_number, '2.01');
    assert.equal(data.phase_name, 'Foo Bar');
  } finally {
    cleanup(tmp);
  }
});

test('roadmapGetPhase finds legacy `### Phase 3:` (unprefixed integer — regression guard)', async () => {
  const body = [
    '# Roadmap',
    '',
    '## v1.0 Milestone',
    '',
    '### Phase 3: Legacy',
    '',
    '**Goal:** integer-only form must still match',
    '',
  ].join('\n') + '\n';

  const tmp = tmpProjectWithRoadmap(body);
  try {
    const result = await roadmapGetPhase(['3'], tmp);
    const data = result.data;
    assert.equal(data.found, true);
    assert.equal(data.phase_number, '3');
    assert.equal(data.phase_name, 'Legacy');
  } finally {
    cleanup(tmp);
  }
});

test('roadmapAnalyze discovers both bracketed and bare headings in one milestone', async () => {
  const body = [
    '# Roadmap',
    '',
    '## v2.0 Milestone',
    '',
    '- [ ] **Phase 2.01: Alpha**',
    '- [ ] **Phase 3: Beta**',
    '',
    '### [GSD] Phase 2.01: Alpha',
    '',
    '**Goal:** bracketed form',
    '',
    '### Phase 3: Beta',
    '',
    '**Goal:** bare form',
    '',
  ].join('\n') + '\n';

  const tmp = tmpProjectWithRoadmap(body);
  try {
    const result = await roadmapAnalyze([], tmp);
    const data = result.data;
    const phases = data.phases;
    assert.ok(Array.isArray(phases), 'phases must be an array');

    const phaseNumbers = phases.map((p) => p.number);
    assert.ok(
      phaseNumbers.includes('2.01'),
      `expected 2.01 in [${phaseNumbers.join(', ')}]`
    );
    assert.ok(
      phaseNumbers.includes('3'),
      `expected 3 in [${phaseNumbers.join(', ')}]`
    );

    const alpha = phases.find((p) => p.number === '2.01');
    const beta = phases.find((p) => p.number === '3');
    assert.equal(alpha.name, 'Alpha');
    assert.equal(beta.name, 'Beta');
    // Confirm goal extraction works on the bracketed-header section —
    // verifies that nextHeader (the inner section-end pattern) did not
    // mis-locate the boundary and corrupt goal capture.
    assert.equal(alpha.goal, 'bracketed form');
    assert.equal(beta.goal, 'bare form');
  } finally {
    cleanup(tmp);
  }
});

test('roadmapGetPhase tolerates non-project-code bracket tokens (Pitfall 4: intentional permissiveness)', async () => {
  // The new bracket group is content-agnostic by design — any single-level
  // bracket token between hashes and "Phase" is matched. This is INTENTIONAL
  // per RESEARCH.md Pitfall 4: validating bracket content against a project
  // code allow-list would require coupling the regex to config.json and
  // break ad-hoc tags like `[DEPRECATED]`, `[DRAFT]`, etc.
  const body = [
    '# Roadmap',
    '',
    '## v2.0 Milestone',
    '',
    '### [DEPRECATED] Phase 2.01: Foo',
    '',
    '**Goal:** permissive match',
    '',
  ].join('\n') + '\n';

  const tmp = tmpProjectWithRoadmap(body);
  try {
    const result = await roadmapGetPhase(['2.01'], tmp);
    const data = result.data;
    assert.equal(data.found, true, '[DEPRECATED] bracket must also match');
    assert.equal(data.phase_name, 'Foo');
  } finally {
    cleanup(tmp);
  }
});
