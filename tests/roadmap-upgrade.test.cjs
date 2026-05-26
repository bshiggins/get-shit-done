/**
 * GSD Tools Tests — roadmap upgrade migration tool
 *
 * Covers GSD-02.02-02 (bracket/Option-B retarget):
 *   1. happy path:        --apply renames dirs, rewrites headings + refs, sets config flag
 *   2. idempotent:        re-running on already-migrated project is a no-op
 *   3. dirty-tree:        --apply on uncommitted changes refuses; FS unchanged
 *   4. rollback:          mid-migration fault triggers atomic rollback via HEAD-sha sentinel
 *   5. dry-run default:   no `--apply` returns preview JSON; FS unchanged
 *   6. sentinel skipped:  `Phase 999.1` entries (D-07 sentinel ranges) are not renamed
 *   7. path traversal:    guard rejects phase IDs containing `..`, `/`, `\\`, etc.
 *   8. 3 input forms:     legacy dot, D-20 one-hyphen, Option-B bracket — all transform correctly
 *   9. GSD-own edge case: bare-integer project dir (GSD-01-slug -> GSD.01-01-slug)
 *
 * All tests use `createTempGitProject()` per `tests/helpers.cjs` (Pitfall 6 —
 * never run migration tests against the live repo).
 */

const { test, describe, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { execSync, execFileSync } = require('child_process');
const { runGsdTools, createTempGitProject, cleanup } = require('./helpers.cjs');

// ─── Helpers ─────────────────────────────────────────────────────────────

function writeRoadmap(tmpDir, body) {
  fs.writeFileSync(path.join(tmpDir, '.planning', 'ROADMAP.md'), body);
}

function writeConfig(tmpDir, obj = {}) {
  fs.writeFileSync(
    path.join(tmpDir, '.planning', 'config.json'),
    JSON.stringify({ model_profile: 'balanced', commit_docs: true, ...obj }, null, 2)
  );
}

function mkPhaseDir(tmpDir, dirName) {
  const dir = path.join(tmpDir, '.planning', 'phases', dirName);
  fs.mkdirSync(dir, { recursive: true });
  // Add a placeholder file so the dir is non-empty and survives git tracking
  fs.writeFileSync(path.join(dir, `${dirName}-PLAN.md`), `# ${dirName}\n`);
  return dir;
}

function gitCommit(tmpDir, msg = 'fixture') {
  execSync('git add -A', { cwd: tmpDir, stdio: 'pipe' });
  execSync(`git commit -m "${msg}"`, { cwd: tmpDir, stdio: 'pipe' });
}

function runUpgrade(tmpDir, ...flags) {
  return runGsdTools(['roadmap', 'upgrade', '--convention', 'bracket', ...flags], tmpDir);
}

function parseJson(result) {
  // gsd-tools may write `@file:/path` for large payloads; resolve if needed.
  const out = (result.output || '').trim();
  if (out.startsWith('@file:')) {
    return JSON.parse(fs.readFileSync(out.slice('@file:'.length), 'utf8'));
  }
  return JSON.parse(out);
}

// ─── Tests ──────────────────────────────────────────────────────────────

describe('roadmap upgrade --convention bracket', () => {
  let tmpDir;
  beforeEach(() => { tmpDir = createTempGitProject(); });
  afterEach(() => { cleanup(tmpDir); });

  test('happy path: --apply renames dirs, rewrites heading to bracket form, sets config flag', () => {
    // Input: legacy bare-integer dir form + ROADMAP heading without bracket prefix
    writeRoadmap(tmpDir, '# Roadmap\n\n## v2.0\n\n### Phase 2: Foo\n\n### Phase 3: Bar\n');
    writeConfig(tmpDir, { project_code: 'GSD' });
    mkPhaseDir(tmpDir, 'GSD-02-foo');
    mkPhaseDir(tmpDir, 'GSD-03-bar');
    gitCommit(tmpDir, 'fixture: legacy phase IDs');

    const result = runUpgrade(tmpDir, '--apply');
    assert.ok(result.success, `gsd-tools failed: ${result.error || result.output}`);
    const json = parseJson(result);
    assert.equal(json.success, true);
    assert.ok(json.dirsRenamed >= 2, `expected >=2 dirs renamed, got ${json.dirsRenamed}`);
    assert.equal(json.convention, 'bracket');

    // Verify FS state: bracket form = GSD.MM-PP-slug (dot between project+milestone).
    // Both phases sit under `## v2.0` → milestone derives from the section (02);
    // the bare integer is the PHASE number (Phase 2 → phase 02, Phase 3 → phase 03).
    assert.ok(fs.existsSync(path.join(tmpDir, '.planning', 'phases', 'GSD.02-02-foo')), 'GSD-02-foo → GSD.02-02-foo (milestone 02 from section, phase 02)');
    assert.ok(fs.existsSync(path.join(tmpDir, '.planning', 'phases', 'GSD.02-03-bar')), 'GSD-03-bar → GSD.02-03-bar (milestone 02 from section, phase 03)');
    assert.ok(!fs.existsSync(path.join(tmpDir, '.planning', 'phases', 'GSD-02-foo')), 'old GSD-02-foo should be gone');

    // ROADMAP headings rewritten to bracket form (no "Phase" keyword, bracket prefix).
    const roadmap = fs.readFileSync(path.join(tmpDir, '.planning', 'ROADMAP.md'), 'utf8');
    assert.match(roadmap, /### \[GSD\.02\] 02: Foo/);
    assert.match(roadmap, /### \[GSD\.02\] 03: Bar/);

    // Config flag set to 'bracket'
    const cfg = JSON.parse(fs.readFileSync(path.join(tmpDir, '.planning', 'config.json'), 'utf8'));
    assert.equal(cfg.phase_id_convention, 'bracket');
  });

  test('idempotent: re-run on already-migrated bracket project returns alreadyMigrated: true', () => {
    // Already-migrated project uses bracket form throughout
    writeRoadmap(tmpDir, '# Roadmap\n\n### [GSD.02] 02-01: Foo\n');
    writeConfig(tmpDir, { project_code: 'GSD', phase_id_convention: 'bracket' });
    mkPhaseDir(tmpDir, 'GSD.02-02-foo');
    gitCommit(tmpDir, 'fixture: already migrated to bracket');

    const result = runUpgrade(tmpDir, '--apply');
    assert.ok(result.success, `gsd-tools failed: ${result.error || result.output}`);
    const json = parseJson(result);
    assert.equal(json.success, true);
    assert.equal(json.alreadyMigrated, true);

    // Config flag unchanged
    const cfg = JSON.parse(fs.readFileSync(path.join(tmpDir, '.planning', 'config.json'), 'utf8'));
    assert.equal(cfg.phase_id_convention, 'bracket');
  });

  test('dirty tree: --apply refuses when working tree has uncommitted changes', () => {
    writeRoadmap(tmpDir, '# Roadmap\n\n### Phase 2: Foo\n');
    writeConfig(tmpDir, { project_code: 'GSD' });
    mkPhaseDir(tmpDir, 'GSD-02-foo');
    gitCommit(tmpDir, 'fixture: clean baseline');

    // Now introduce dirty state (untracked file)
    fs.writeFileSync(path.join(tmpDir, 'uncommitted.txt'), 'dirty');

    const result = runUpgrade(tmpDir, '--apply');
    // gsd-tools may exit non-zero or succeed-with-JSON depending on error pathway;
    // accept either, but the JSON payload must signal failure.
    const json = parseJson(result);
    assert.equal(json.success, false);
    assert.match(json.error || '', /commit.*stash|dirty|clean/i);

    // FS unchanged
    assert.ok(fs.existsSync(path.join(tmpDir, '.planning', 'phases', 'GSD-02-foo')));
    const cfg = JSON.parse(fs.readFileSync(path.join(tmpDir, '.planning', 'config.json'), 'utf8'));
    assert.notEqual(cfg.phase_id_convention, 'bracket');
  });

  test('rollback: mid-migration fault triggers atomic rollback to pre-migration state', () => {
    // Inject fault: pre-create the rename target dir `GSD.01-03-bar` alongside
    // the legacy `GSD-03-bar` source. The migration plans renames for both
    // Phase 2 and Phase 3; the second (`git mv GSD-03-bar GSD.01-03-bar`) fails
    // because the destination already exists. The catch-block rolls back via
    // `git reset --hard <sentinel>`, restoring the first (already-completed)
    // rename of GSD-02-foo too. End state: pre-migration baseline.
    // (No `## vN.M` section → milestone defaults to 01, integer is the phase:
    // Phase 2 → GSD.01-02-foo, Phase 3 → GSD.01-03-bar.)
    writeRoadmap(tmpDir,
      '# Roadmap\n\n### Phase 2: Foo\n\n### Phase 3: Bar\n'
    );
    writeConfig(tmpDir, { project_code: 'GSD' });
    mkPhaseDir(tmpDir, 'GSD-02-foo');
    mkPhaseDir(tmpDir, 'GSD-03-bar');
    // Collision target — a file (not a dir) at the rename destination.
    fs.writeFileSync(path.join(tmpDir, '.planning', 'phases', 'GSD.01-03-bar'), 'collision sentinel');
    gitCommit(tmpDir, 'fixture: rollback bait (file at rename destination)');

    // Capture pre-migration ROADMAP + dir set for rollback verification
    const roadmapBefore = fs.readFileSync(path.join(tmpDir, '.planning', 'ROADMAP.md'), 'utf8');

    const result = runUpgrade(tmpDir, '--apply');
    const json = parseJson(result);
    assert.equal(json.success, false, `expected success=false, got: ${JSON.stringify(json)}`);
    assert.ok(json.rolledBackTo, `expected rolledBackTo in payload, got ${JSON.stringify(json)}`);

    // FS rolled back: both legacy dirs restored, no bracket dir, config flag unset,
    // ROADMAP content matches baseline.
    assert.ok(fs.existsSync(path.join(tmpDir, '.planning', 'phases', 'GSD-02-foo')), 'rollback should restore GSD-02-foo');
    assert.ok(fs.existsSync(path.join(tmpDir, '.planning', 'phases', 'GSD-03-bar')), 'rollback should restore GSD-03-bar');
    const roadmapAfter = fs.readFileSync(path.join(tmpDir, '.planning', 'ROADMAP.md'), 'utf8');
    assert.equal(roadmapAfter, roadmapBefore, 'ROADMAP.md should be restored to pre-migration content');
    const cfg = JSON.parse(fs.readFileSync(path.join(tmpDir, '.planning', 'config.json'), 'utf8'));
    assert.notEqual(cfg.phase_id_convention, 'bracket');
  });

  test('dry-run default: bare invocation returns preview, mutates nothing', () => {
    writeRoadmap(tmpDir, '# Roadmap\n\n### Phase 2: Foo\n');
    writeConfig(tmpDir, { project_code: 'GSD' });
    mkPhaseDir(tmpDir, 'GSD-02-foo');
    gitCommit(tmpDir, 'fixture: dry-run');

    const result = runUpgrade(tmpDir); // no --apply
    assert.ok(result.success, `gsd-tools failed: ${result.error || result.output}`);
    const json = parseJson(result);
    assert.equal(json.success, true);
    assert.equal(json.dryRun, true);
    assert.ok(json.preview, 'preview should exist');
    assert.ok(Array.isArray(json.preview.dirsToRename), 'preview.dirsToRename should be array');
    assert.ok(Array.isArray(json.preview.roadmapEdits), 'preview.roadmapEdits should be array');
    assert.ok(Array.isArray(json.preview.crossRefRewrites), 'preview.crossRefRewrites should be array');
    assert.ok(json.preview.dirsToRename.length >= 1);

    // FS unchanged
    assert.ok(fs.existsSync(path.join(tmpDir, '.planning', 'phases', 'GSD-02-foo')));
    // bracket target should NOT exist yet
    assert.ok(!fs.existsSync(path.join(tmpDir, '.planning', 'phases', 'GSD.02-02-foo')));
    const cfg = JSON.parse(fs.readFileSync(path.join(tmpDir, '.planning', 'config.json'), 'utf8'));
    assert.notEqual(cfg.phase_id_convention, 'bracket');
  });

  test('sentinel migrates into bracket form with token preserved (finding #3 reverses D-07 dir exemption)', () => {
    // D-07 originally EXEMPTED sentinels from rename. Finding #3 (Brandon) reverses
    // the *dir-naming* exemption: sentinels now migrate to full bracket form with
    // the milestone attached, keeping the 0.x/999.x token so they remain detectable
    // as sentinels. (Insertion/backlog semantics unchanged — only the dir name.)
    writeRoadmap(tmpDir,
      '# Roadmap\n\n### Phase 2: Foo\n\n### Phase 999.1: Backlog\n'
    );
    writeConfig(tmpDir, { project_code: 'GSD' });
    mkPhaseDir(tmpDir, 'GSD-02-foo');
    mkPhaseDir(tmpDir, 'GSD-999.1-backlog');
    gitCommit(tmpDir, 'fixture: with sentinel phase');

    const result = runUpgrade(tmpDir, '--apply');
    assert.ok(result.success, `gsd-tools failed: ${result.error || result.output}`);
    const json = parseJson(result);
    assert.equal(json.success, true);

    // Non-sentinel: Phase 2 → GSD.01-02-foo (no section → milestone 01).
    assert.ok(fs.existsSync(path.join(tmpDir, '.planning', 'phases', 'GSD.01-02-foo')), 'non-sentinel migrates to GSD.01-02-foo');
    // Sentinel: now migrates too — milestone 01 attached, token 999.1 preserved.
    assert.ok(fs.existsSync(path.join(tmpDir, '.planning', 'phases', 'GSD.01-999.1-backlog')), 'sentinel migrates to GSD.01-999.1-backlog (token kept)');
    assert.ok(!fs.existsSync(path.join(tmpDir, '.planning', 'phases', 'GSD-999.1-backlog')), 'old sentinel dir form gone');

    const roadmap = fs.readFileSync(path.join(tmpDir, '.planning', 'ROADMAP.md'), 'utf8');
    assert.match(roadmap, /### \[GSD\.01\] 02: Foo/);
    assert.match(roadmap, /### \[GSD\.01\] 999\.1: Backlog/, 'sentinel heading also migrates to bracket form');
  });

  test('deep-decomp: Phase 2.4.3 migrates to bracket form [TEST.02] 02-04.03', () => {
    // The critical deep-decomp test per plan acceptance criteria.
    // Option-B bracket form: CK-02.4.3-x -> CK.02-02-04.03-x is NOT correct —
    // the milestone stays as the FIRST segment, phase token is the remainder.
    // Input: legacy all-dot CK-02.4.3-x, ROADMAP heading Phase 2.4.3:
    // Output dir: CK.02-04.03-deep (bracket form), heading: [TEST.02] 04.03: Deep
    writeRoadmap(tmpDir,
      '# Roadmap\n\n### Phase 2: Foo\n\n### Phase 2.4.3: Deep\n'
    );
    writeConfig(tmpDir, { project_code: 'TEST' });
    mkPhaseDir(tmpDir, 'TEST-02-foo');
    mkPhaseDir(tmpDir, 'TEST-02.4.3-deep');
    gitCommit(tmpDir, 'fixture: deep-decomp phase');

    const result = runUpgrade(tmpDir, '--apply');
    assert.ok(result.success, `gsd-tools failed: ${result.error || result.output}`);
    const json = parseJson(result);
    assert.equal(json.success, true);

    // Deep dir renamed to bracket form: TEST.02-04.03-deep
    const deepDir = path.join(tmpDir, '.planning', 'phases', 'TEST.02-04.03-deep');
    assert.ok(fs.existsSync(deepDir), `expected TEST.02-04.03-deep (bracket form), but not found`);
    assert.ok(!fs.existsSync(path.join(tmpDir, '.planning', 'phases', 'TEST-02-04.03-deep')), 'must NOT produce old-hyphen TEST-02-04.03-deep');

    // ROADMAP heading uses bracket form (no "Phase" keyword)
    // Phase 2.4.3 → milestone=02, phase token=04.03 → [TEST.02] 04.03: Deep
    const roadmap = fs.readFileSync(path.join(tmpDir, '.planning', 'ROADMAP.md'), 'utf8');
    assert.match(roadmap, /### \[TEST\.02\] 04\.03: Deep/, 'ROADMAP heading must be bracket form [TEST.02] 04.03: Deep');
    assert.ok(!roadmap.includes('Phase 2-04.03'), 'ROADMAP must NOT contain old D-20 Phase 2-04.03');
    assert.ok(!roadmap.includes('Phase 2.4.3'), 'ROADMAP must NOT retain legacy Phase 2.4.3');
  });

  test('path traversal guard rejects phase IDs containing ".." / "/" / "\\"', () => {
    // Unit-test the guard function directly — a malformed phase ID can't
    // reach `git mv` through normal fixture input because the ROADMAP heading
    // regex rejects non-numeric tokens. Test the guard at its origin so the
    // mitigation has explicit coverage (T-2.01-06-01).
    const { isValidPhaseId } = require('../get-shit-done/bin/lib/roadmap-upgrade.cjs');
    assert.equal(typeof isValidPhaseId, 'function', 'isValidPhaseId must be exported');
    // bracket form and legacy forms are valid phase IDs for the guard
    assert.equal(isValidPhaseId('2-01'), true);
    assert.equal(isValidPhaseId('2.01'), true);
    assert.equal(isValidPhaseId('999.1'), true);
    assert.equal(isValidPhaseId('12A.1'), true);
    assert.equal(isValidPhaseId('../etc/passwd'), false);
    assert.equal(isValidPhaseId('2/../3'), false);
    assert.equal(isValidPhaseId('2\\3'), false);
    assert.equal(isValidPhaseId(''), false);
    assert.equal(isValidPhaseId('2; rm -rf /'), false);
  });

  // ─── Bracket/Option-B form: 3 input forms ─────────────────────────────

  test('[bracket] 3 input forms: all transform to Option-B bracket form', () => {
    // Test that the migrator handles all 3 input forms correctly:
    //   1. legacy dot form: CK-02.02-slug -> CK.02-02-slug
    //   2. D-20 one-hyphen form: CK-02-02.01-slug -> CK.02-02.01-slug
    //   3. Option-B target: CK.02-02.01-slug -> no-op (idempotent)
    const { padPhaseId, parsePhaseDirName } = require('../get-shit-done/bin/lib/roadmap-upgrade.cjs');

    // padPhaseId acceptance criteria from plan:
    // CK-02.02 -> CK.02-02
    assert.equal(padPhaseId('CK-02.02'), 'CK.02-02',
      'legacy dot CK-02.02 should become CK.02-02 (bracket form)');

    // CK-02-02.01 -> CK.02-02.01
    assert.equal(padPhaseId('CK-02-02.01'), 'CK.02-02.01',
      'D-20 one-hyphen CK-02-02.01 should become CK.02-02.01 (bracket form)');

    // CK.02-02.01 -> CK.02-02.01 (idempotent)
    assert.equal(padPhaseId('CK.02-02.01'), 'CK.02-02.01',
      'Option-B CK.02-02.01 should remain unchanged (idempotent)');

    // parsePhaseDirName must parse all 3 forms
    // Form 1: legacy dot
    const p1 = parsePhaseDirName('CK-02.02-myslug');
    assert.ok(p1, 'should parse legacy dot dir CK-02.02-myslug');
    assert.equal(p1.projectCode, 'CK');
    assert.equal(p1.slug, 'myslug');

    // Form 2: D-20 one-hyphen
    const p2 = parsePhaseDirName('CK-02-02.01-myslug');
    assert.ok(p2, 'should parse D-20 one-hyphen dir CK-02-02.01-myslug');
    assert.equal(p2.projectCode, 'CK');
    assert.equal(p2.slug, 'myslug');

    // Form 3: Option-B bracket
    const p3 = parsePhaseDirName('CK.02-02.01-myslug');
    assert.ok(p3, 'should parse bracket dir CK.02-02.01-myslug');
    assert.equal(p3.projectCode, 'CK');
    assert.equal(p3.slug, 'myslug');
  });

  test('[bracket] --apply writes phase_id_convention: bracket to config.json', () => {
    writeRoadmap(tmpDir, '# Roadmap\n\n### Phase 2: Foo\n');
    writeConfig(tmpDir, { project_code: 'GSD' });
    mkPhaseDir(tmpDir, 'GSD-02-foo');
    gitCommit(tmpDir, 'fixture: convention write test');

    const result = runUpgrade(tmpDir, '--apply');
    assert.ok(result.success, `gsd-tools failed: ${result.error || result.output}`);
    const json = parseJson(result);
    assert.equal(json.success, true);

    const cfg = JSON.parse(fs.readFileSync(path.join(tmpDir, '.planning', 'config.json'), 'utf8'));
    assert.equal(cfg.phase_id_convention, 'bracket',
      `--apply must write 'bracket' to phase_id_convention, got: ${cfg.phase_id_convention}`);
  });

  test('[bracket] GSD-own bare-integer edge case: GSD-01-banners-slug -> GSD.01-01-banners-slug', () => {
    // GSD's own dirs use bare-integer phase IDs (GSD-01-banners, GSD-02-auth, ...).
    // These are project-prefixed bare-integer phases with no milestone dot and no
    // `## vN.M` section → milestone defaults to 01, the integer is the PHASE:
    // Phase 1 → GSD.01-01-banners, Phase 2 → GSD.01-02-auth.
    writeRoadmap(tmpDir, '# Roadmap\n\n### Phase 1: Banners\n\n### Phase 2: Auth\n');
    writeConfig(tmpDir, { project_code: 'GSD' });
    mkPhaseDir(tmpDir, 'GSD-01-banners');
    mkPhaseDir(tmpDir, 'GSD-02-auth');
    gitCommit(tmpDir, 'fixture: GSD-own bare-integer dirs');

    const result = runUpgrade(tmpDir, '--apply');
    assert.ok(result.success, `gsd-tools failed: ${result.error || result.output}`);
    const json = parseJson(result);
    assert.equal(json.success, true);

    // GSD-01-banners -> GSD.01-01-banners (bare integer 1 -> milestone 01, phase 01)
    assert.ok(
      fs.existsSync(path.join(tmpDir, '.planning', 'phases', 'GSD.01-01-banners')),
      'GSD-01-banners should be renamed to GSD.01-01-banners (bracket form)'
    );
    assert.ok(
      fs.existsSync(path.join(tmpDir, '.planning', 'phases', 'GSD.01-02-auth')),
      'GSD-02-auth should be renamed to GSD.01-02-auth (milestone 01, phase 02)'
    );
    assert.ok(
      !fs.existsSync(path.join(tmpDir, '.planning', 'phases', 'GSD-01-banners')),
      'old GSD-01-banners should be gone'
    );
  });

  test('[bracket] idempotent on double --apply: second run returns alreadyMigrated: true', () => {
    // After first --apply, the project is fully in bracket form.
    // Second --apply on the same project must be a no-op.
    writeRoadmap(tmpDir, '# Roadmap\n\n### Phase 2: Foo\n');
    writeConfig(tmpDir, { project_code: 'GSD' });
    mkPhaseDir(tmpDir, 'GSD-02-foo');
    gitCommit(tmpDir, 'fixture: double apply test');

    // First apply
    const first = runUpgrade(tmpDir, '--apply');
    assert.ok(first.success, `first apply failed: ${first.error || first.output}`);
    const firstJson = parseJson(first);
    assert.equal(firstJson.success, true);

    // git commit the first apply so tree is clean for second apply
    gitCommit(tmpDir, 'first migration applied');

    // Second apply must be no-op
    const second = runUpgrade(tmpDir, '--apply');
    assert.ok(second.success, `second apply failed: ${second.error || second.output}`);
    const secondJson = parseJson(second);
    assert.equal(secondJson.success, true);
    assert.equal(secondJson.alreadyMigrated, true,
      `second --apply on bracket project must return alreadyMigrated: true, got: ${JSON.stringify(secondJson)}`);
  });

  // ─── Task 1 (GSD-02.01-12): Wave frontmatter retrofit + deprecated config-key removal ─

  // Helper: write a PLAN.md file with YAML frontmatter into a phase dir.
  // If `wave` is null/undefined, the frontmatter omits the wave key.
  function writePlanMd(tmpDir, phaseDirName, planBasename, { wave } = {}) {
    const dir = path.join(tmpDir, '.planning', 'phases', phaseDirName);
    fs.mkdirSync(dir, { recursive: true });
    const waveLine = wave != null ? `wave: ${wave}\n` : '';
    const content = `---\nphase: test\nplan: 1\n${waveLine}---\n\n# ${planBasename}\n`;
    fs.writeFileSync(path.join(dir, planBasename), content);
    return dir;
  }

  test('[D-23] wave retrofit: PLAN.md lacking wave: gets wave: 1 inserted (dry-run preview + --apply)', () => {
    // Already-migrated bracket project with a plan that lacks wave:
    writeRoadmap(tmpDir, '# Roadmap\n\n### [GSD.02] 02-01: Foo\n');
    writeConfig(tmpDir, { project_code: 'GSD', phase_id_convention: 'bracket' });
    writePlanMd(tmpDir, 'GSD.02-02-01-foo', '02-01-01-PLAN.md', {}); // no wave
    gitCommit(tmpDir, 'fixture: plan missing wave');

    // Dry-run must include frontmatterEdits in preview
    const dryResult = runUpgrade(tmpDir);
    assert.ok(dryResult.success, `gsd-tools failed: ${dryResult.error || dryResult.output}`);
    const dryJson = parseJson(dryResult);
    assert.equal(dryJson.success, true);
    assert.equal(dryJson.dryRun, true);
    assert.ok(dryJson.preview, 'preview must exist');
    assert.ok(Array.isArray(dryJson.preview.frontmatterEdits), 'preview.frontmatterEdits must be array');
    assert.ok(dryJson.preview.frontmatterEdits.length >= 1, 'should have at least 1 wave retrofit');
    const edit = dryJson.preview.frontmatterEdits[0];
    assert.ok(edit.file, 'edit must have file');
    assert.equal(edit.key, 'wave', 'edit must target wave key');
    assert.equal(edit.value, 1, 'edit value must be 1');

    // FS still unchanged after dry-run
    const content = fs.readFileSync(path.join(tmpDir, '.planning', 'phases', 'GSD.02-02-01-foo', '02-01-01-PLAN.md'), 'utf8');
    assert.ok(!content.includes('wave:'), 'PLAN.md must NOT have wave: after dry-run');

    // --apply writes the wave key
    const applyResult = runUpgrade(tmpDir, '--apply');
    assert.ok(applyResult.success, `apply failed: ${applyResult.error || applyResult.output}`);
    const applyJson = parseJson(applyResult);
    assert.equal(applyJson.success, true);
    const applied = fs.readFileSync(path.join(tmpDir, '.planning', 'phases', 'GSD.02-02-01-foo', '02-01-01-PLAN.md'), 'utf8');
    assert.match(applied, /^wave: 1$/m, 'PLAN.md must contain wave: 1 after --apply');
  });

  test('[D-23] wave retrofit: PLAN.md that already has wave: is untouched (idempotent)', () => {
    // A plan with wave: 2 must not be modified by the migrator.
    // When all plans already have wave: and no other migration is needed, the
    // migrator may return alreadyMigrated:true (planIsEmpty path) OR dryRun:true
    // with empty frontmatterEdits. Both are correct — accept either.
    writeRoadmap(tmpDir, '# Roadmap\n\n### [GSD.02] 02-01: Foo\n');
    writeConfig(tmpDir, { project_code: 'GSD', phase_id_convention: 'bracket' });
    writePlanMd(tmpDir, 'GSD.02-02-01-foo', '02-01-01-PLAN.md', { wave: 2 });
    gitCommit(tmpDir, 'fixture: plan with wave already present');

    const result = runUpgrade(tmpDir);
    assert.ok(result.success, `gsd-tools failed: ${result.error || result.output}`);
    const json = parseJson(result);
    assert.equal(json.success, true);
    // Either alreadyMigrated (nothing to do) or dryRun with empty wave edits
    if (json.alreadyMigrated) {
      // OK — planIsEmpty short-circuit, wave retrofit not needed
    } else {
      assert.equal(json.dryRun, true);
      const edits = (json.preview && json.preview.frontmatterEdits) || [];
      const waveEdits = edits.filter(e => e.key === 'wave');
      assert.equal(waveEdits.length, 0, 'plans with existing wave: must not appear in frontmatterEdits');
    }
  });

  test('[D-23] deprecated config-key removal: quick_branch_template removed on --apply', () => {
    // Already-migrated bracket project with deprecated config key
    writeRoadmap(tmpDir, '# Roadmap\n\n### [GSD.02] 02-01: Foo\n');
    writeConfig(tmpDir, {
      project_code: 'GSD',
      phase_id_convention: 'bracket',
      quick_branch_template: 'feat/{slug}',  // deprecated top-level key
    });
    mkPhaseDir(tmpDir, 'GSD.02-02-01-foo');
    gitCommit(tmpDir, 'fixture: config with deprecated key');

    // Dry-run must include configKeyRemovals in preview
    const dryResult = runUpgrade(tmpDir);
    assert.ok(dryResult.success, `gsd-tools failed: ${dryResult.error || dryResult.output}`);
    const dryJson = parseJson(dryResult);
    assert.equal(dryJson.dryRun, true);
    assert.ok(Array.isArray(dryJson.preview.configKeyRemovals), 'preview.configKeyRemovals must be array');
    assert.ok(dryJson.preview.configKeyRemovals.includes('quick_branch_template'),
      'preview.configKeyRemovals must include quick_branch_template');

    // FS unchanged after dry-run
    const before = JSON.parse(fs.readFileSync(path.join(tmpDir, '.planning', 'config.json'), 'utf8'));
    assert.equal(before.quick_branch_template, 'feat/{slug}', 'key must still be present after dry-run');

    // --apply removes the key
    const applyResult = runUpgrade(tmpDir, '--apply');
    assert.ok(applyResult.success, `apply failed: ${applyResult.error || applyResult.output}`);
    const applyJson = parseJson(applyResult);
    assert.equal(applyJson.success, true);
    const after = JSON.parse(fs.readFileSync(path.join(tmpDir, '.planning', 'config.json'), 'utf8'));
    assert.equal(after.quick_branch_template, undefined, 'quick_branch_template must be removed by --apply');
    assert.equal(after.phase_id_convention, 'bracket', 'phase_id_convention must remain as bracket');
  });

  test('[D-23] deprecated config-key removal: config without deprecated keys is untouched', () => {
    // A config.json without quick_branch_template should have no configKeyRemovals.
    // When convention is already set and nothing else needs migrating, the migrator
    // returns alreadyMigrated:true (planIsEmpty). Both paths are correct.
    writeRoadmap(tmpDir, '# Roadmap\n\n### [GSD.02] 02-01: Foo\n');
    writeConfig(tmpDir, { project_code: 'GSD', phase_id_convention: 'bracket' });
    mkPhaseDir(tmpDir, 'GSD.02-02-01-foo');
    gitCommit(tmpDir, 'fixture: clean config');

    const result = runUpgrade(tmpDir);
    assert.ok(result.success, `gsd-tools failed: ${result.error || result.output}`);
    const json = parseJson(result);
    assert.equal(json.success, true);
    if (json.alreadyMigrated) {
      // OK — planIsEmpty short-circuit, no deprecated keys found
    } else {
      assert.equal(json.dryRun, true);
      const removals = (json.preview && json.preview.configKeyRemovals) || [];
      assert.equal(removals.length, 0, 'configKeyRemovals must be empty when no deprecated keys present');
    }
  });

  // ─── Task 2 (GSD-02.01-12): Orphan SUMMARY slug matching ─────────────────

  // Helper: write a matched PLAN + orphan SUMMARY pair in a phase dir.
  function writePlanSummaryPair(tmpDir, phaseDirName, planBasename, summaryBasename) {
    const dir = path.join(tmpDir, '.planning', 'phases', phaseDirName);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, planBasename), `---\nphase: test\nplan: 1\nwave: 1\n---\n# Plan\n`);
    fs.writeFileSync(path.join(dir, summaryBasename), `# Summary\n`);
    return dir;
  }

  test('[D-23] orphan SUMMARY: slug-mismatch SUMMARY is renamed to match PLAN slug', () => {
    // In bracket form, dirs are CK.02-06-utilities
    writeRoadmap(tmpDir, '# Roadmap\n\n### [CK.02] 02-06: Utilities\n');
    writeConfig(tmpDir, { project_code: 'CK', phase_id_convention: 'bracket' });
    writePlanSummaryPair(
      tmpDir,
      'CK.02-02-06-utilities',
      '2-6-01-utilities-PLAN.md',  // PLAN has slug
      '2-6-01-SUMMARY.md',          // SUMMARY is orphan (no slug)
    );
    gitCommit(tmpDir, 'fixture: orphan summary');

    // Dry-run: must show the SUMMARY rename in internalFileRenames
    const dryResult = runUpgrade(tmpDir);
    assert.ok(dryResult.success, `gsd-tools failed: ${dryResult.error || dryResult.output}`);
    const dryJson = parseJson(dryResult);
    assert.equal(dryJson.dryRun, true);
    assert.ok(Array.isArray(dryJson.preview.internalFileRenames), 'preview.internalFileRenames must be array');
    const summaryRename = dryJson.preview.internalFileRenames.find(r =>
      r.from === '2-6-01-SUMMARY.md' && r.to === '2-6-01-utilities-SUMMARY.md'
    );
    assert.ok(summaryRename, `expected rename from 2-6-01-SUMMARY.md → 2-6-01-utilities-SUMMARY.md in internalFileRenames; got: ${JSON.stringify(dryJson.preview.internalFileRenames)}`);

    // --apply renames the file
    const applyResult = runUpgrade(tmpDir, '--apply');
    assert.ok(applyResult.success, `apply failed: ${applyResult.error || applyResult.output}`);
    const applyJson = parseJson(applyResult);
    assert.equal(applyJson.success, true);
    const phaseDir = path.join(tmpDir, '.planning', 'phases', 'CK.02-02-06-utilities');
    assert.ok(fs.existsSync(path.join(phaseDir, '2-6-01-utilities-SUMMARY.md')), 'renamed SUMMARY must exist');
    assert.ok(!fs.existsSync(path.join(phaseDir, '2-6-01-SUMMARY.md')), 'orphan SUMMARY must be gone');
  });

  test('[D-23] orphan SUMMARY: SUMMARY slug already matches PLAN — no rename (idempotent)', () => {
    writeRoadmap(tmpDir, '# Roadmap\n\n### [CK.02] 02-06: Utilities\n');
    writeConfig(tmpDir, { project_code: 'CK', phase_id_convention: 'bracket' });
    writePlanSummaryPair(
      tmpDir,
      'CK.02-02-06-utilities',
      '2-6-01-utilities-PLAN.md',
      '2-6-01-utilities-SUMMARY.md', // already has slug — idempotent
    );
    gitCommit(tmpDir, 'fixture: summary already has slug');

    const result = runUpgrade(tmpDir);
    const json = parseJson(result);
    // Either alreadyMigrated (nothing to do) or dryRun with empty slug renames — both OK
    if (json.alreadyMigrated) {
      // OK — planIsEmpty short-circuit, no orphan renames needed
    } else {
      assert.equal(json.dryRun, true);
      const renames = json.preview.internalFileRenames || [];
      const slugRenames = renames.filter(r => r.from.endsWith('-SUMMARY.md'));
      assert.equal(slugRenames.length, 0, 'no SUMMARY renames expected when slug already matches');
    }
  });

  test('[D-23] orphan SUMMARY: phase-level rollup SUMMARY with no matching PLAN is left alone', () => {
    writeRoadmap(tmpDir, '# Roadmap\n\n### [GSD.02] 02-01: Foo\n');
    writeConfig(tmpDir, { project_code: 'GSD', phase_id_convention: 'bracket' });
    const dir = path.join(tmpDir, '.planning', 'phases', 'GSD.02-02-01-foo');
    fs.mkdirSync(dir, { recursive: true });
    // Only a rollup SUMMARY, no PLAN file
    fs.writeFileSync(path.join(dir, 'GSD.02-02-01-foo-SUMMARY.md'), '# Phase Rollup\n');
    gitCommit(tmpDir, 'fixture: rollup summary only');

    const result = runUpgrade(tmpDir, '--apply');
    assert.ok(result.success, `gsd-tools failed: ${result.error || result.output}`);
    const json = parseJson(result);
    assert.equal(json.success, true);
    // Rollup SUMMARY must still exist unchanged
    assert.ok(fs.existsSync(path.join(dir, 'GSD.02-02-01-foo-SUMMARY.md')), 'rollup SUMMARY must not be renamed');
  });

  // ─── Gap 1: bare-integer dirs with ROADMAP milestone section markers ──────

  test('[gap1] bare-integer dir under ## vN.M heading: dir migrates and internal files normalize', () => {
    // ROADMAP uses ## vN.M heading form. Bare-integer Phase 3 is under ## v1.0.
    // Expected: XYZ-03-widget → XYZ.01-03-widget (milestone=01 from v1.0 section).
    // Internal files must strip project+milestone prefix:
    //   XYZ-03-01-PLAN.md → 03-01-PLAN.md (strip project + milestone = bare phase)
    //   XYZ-03-CONTEXT.md → 03-CONTEXT.md
    const roadmap = [
      '# Roadmap',
      '',
      '## v1.0',
      '',
      '- [ ] **Phase 3: Widget** — make widgets',
      '',
    ].join('\n');
    writeRoadmap(tmpDir, roadmap);
    writeConfig(tmpDir, { project_code: 'XYZ' });

    const dir = path.join(tmpDir, '.planning', 'phases', 'XYZ-03-widget');
    fs.mkdirSync(dir, { recursive: true });
    // Files: project-prefixed with milestone — should normalize to bare phase only
    fs.writeFileSync(path.join(dir, 'XYZ-03-01-PLAN.md'), '---\nphase: 3\nplan: 1\nwave: 1\n---\n# Plan\n');
    fs.writeFileSync(path.join(dir, 'XYZ-03-CONTEXT.md'), '# Context\n');
    // Free-form doc: no phase-id prefix — must be left unchanged
    fs.writeFileSync(path.join(dir, 'ENHANCEMENT-ISSUE.md'), '# Enhancement\n');
    gitCommit(tmpDir, 'fixture: bare-integer dir under ## vN.M milestone');

    // Dry-run must show the dir rename
    const dryResult = runUpgrade(tmpDir);
    assert.ok(dryResult.success, `dry-run failed: ${dryResult.error || dryResult.output}`);
    const dryJson = parseJson(dryResult);
    assert.equal(dryJson.dryRun, true);
    const dryDirs = dryJson.preview.dirsToRename || [];
    const dirRename = dryDirs.find(r => r.from === 'XYZ-03-widget');
    assert.ok(dirRename, `expected XYZ-03-widget in dirsToRename; got: ${JSON.stringify(dryDirs)}`);
    assert.equal(dirRename.to, 'XYZ.01-03-widget',
      `XYZ-03-widget should rename to XYZ.01-03-widget (milestone=01 from v1.0); got: ${dirRename.to}`);

    // --apply migrates
    const result = runUpgrade(tmpDir, '--apply');
    assert.ok(result.success, `apply failed: ${result.error || result.output}`);
    const json = parseJson(result);
    assert.equal(json.success, true);

    // Dir renamed
    const newDir = path.join(tmpDir, '.planning', 'phases', 'XYZ.01-03-widget');
    assert.ok(fs.existsSync(newDir), 'XYZ.01-03-widget must exist after migration');
    assert.ok(!fs.existsSync(path.join(tmpDir, '.planning', 'phases', 'XYZ-03-widget')), 'old dir must be gone');

    // Internal files: project+milestone prefix stripped → bare phase only
    assert.ok(fs.existsSync(path.join(newDir, '03-01-PLAN.md')),
      'XYZ-03-01-PLAN.md must normalize to 03-01-PLAN.md (strip project+milestone)');
    assert.ok(fs.existsSync(path.join(newDir, '03-CONTEXT.md')),
      'XYZ-03-CONTEXT.md must normalize to 03-CONTEXT.md (strip project+milestone)');
    assert.ok(!fs.existsSync(path.join(newDir, 'XYZ-03-01-PLAN.md')), 'stale XYZ-03-01-PLAN.md must be gone');
    assert.ok(!fs.existsSync(path.join(newDir, 'XYZ-03-CONTEXT.md')), 'stale XYZ-03-CONTEXT.md must be gone');

    // Free-form doc untouched
    assert.ok(fs.existsSync(path.join(newDir, 'ENHANCEMENT-ISSUE.md')),
      'ENHANCEMENT-ISSUE.md (free-form doc) must be left unchanged');
  });

  test('[gap1] bare-integer dir under bold **[XX] vN.M — …** milestone marker: dir migrates with correct milestone', () => {
    // ROADMAP uses bold bullet `**[XYZ] v2.0 — Phase 5: Auth**` milestone marker form.
    // Bare-integer Phase 5 is under **[XYZ] v2.0 — ...** → milestone = 02.
    // Expected: ABC-05-auth → ABC.02-05-auth.
    // Internal files normalize: ABC-05-01-PLAN.md → 05-01-PLAN.md, ABC-05-CONTEXT.md → 05-CONTEXT.md.
    const roadmap = [
      '# Roadmap',
      '',
      '**[ABC] v2.0 — Production Phase**',
      '',
      '- [ ] **Phase 5: Auth** — implement auth',
      '- [ ] **Phase 6: Roles** — implement roles',
      '',
    ].join('\n');
    writeRoadmap(tmpDir, roadmap);
    writeConfig(tmpDir, { project_code: 'ABC' });

    const dir5 = path.join(tmpDir, '.planning', 'phases', 'ABC-05-auth');
    const dir6 = path.join(tmpDir, '.planning', 'phases', 'ABC-06-roles');
    fs.mkdirSync(dir5, { recursive: true });
    fs.mkdirSync(dir6, { recursive: true });
    // Files with stale project+milestone prefix
    fs.writeFileSync(path.join(dir5, 'ABC-05-01-PLAN.md'), '---\nphase: 5\nplan: 1\nwave: 1\n---\n# Plan\n');
    fs.writeFileSync(path.join(dir5, 'ABC-05-CONTEXT.md'), '# Context\n');
    // Free-form doc — must not be renamed
    fs.writeFileSync(path.join(dir5, 'DOGFOOD-FINDINGS.md'), '# Findings\n');
    fs.writeFileSync(path.join(dir6, 'ABC-06-01-PLAN.md'), '---\nphase: 6\nplan: 1\nwave: 1\n---\n# Plan\n');
    gitCommit(tmpDir, 'fixture: bare-int dirs under bold milestone marker');

    const result = runUpgrade(tmpDir, '--apply');
    assert.ok(result.success, `apply failed: ${result.error || result.output}`);
    const json = parseJson(result);
    assert.equal(json.success, true);

    // Dir renamed: milestone=02 (from v2.0)
    const newDir5 = path.join(tmpDir, '.planning', 'phases', 'ABC.02-05-auth');
    const newDir6 = path.join(tmpDir, '.planning', 'phases', 'ABC.02-06-roles');
    assert.ok(fs.existsSync(newDir5), 'ABC-05-auth → ABC.02-05-auth (milestone from v2.0)');
    assert.ok(fs.existsSync(newDir6), 'ABC-06-roles → ABC.02-06-roles (milestone from v2.0)');
    assert.ok(!fs.existsSync(path.join(tmpDir, '.planning', 'phases', 'ABC-05-auth')), 'old dir must be gone');

    // Internal files normalized
    assert.ok(fs.existsSync(path.join(newDir5, '05-01-PLAN.md')),
      'ABC-05-01-PLAN.md must normalize to 05-01-PLAN.md');
    assert.ok(fs.existsSync(path.join(newDir5, '05-CONTEXT.md')),
      'ABC-05-CONTEXT.md must normalize to 05-CONTEXT.md');
    assert.ok(!fs.existsSync(path.join(newDir5, 'ABC-05-01-PLAN.md')), 'stale prefixed PLAN must be gone');

    // Free-form doc untouched
    assert.ok(fs.existsSync(path.join(newDir5, 'DOGFOOD-FINDINGS.md')),
      'DOGFOOD-FINDINGS.md (free-form doc) must be left unchanged');
  });

  // ─── Gap 2: stale prefix normalization inside phase dirs ─────────────────

  test('[gap2] mixed stale prefixes in one dir all normalize to uniform Option-B file form', () => {
    // Simulates a dir that already has the correct Option-B bracket dir name
    // (no dir rename needed) but carries heterogeneous stale file prefixes:
    //   PROJECT-M.P-plan-TYPE.md   → P-plan-TYPE.md   (strip project + milestone)
    //   PROJECT-M.P-TYPE.md        → P-TYPE.md         (strip project + milestone, no plan)
    //   M.P-plan-TYPE.md           → P-plan-TYPE.md    (strip milestone only)
    //   M.P-TYPE.md                → P-TYPE.md         (strip milestone only)
    //   TYPE.md (no phase prefix)  → unchanged (free-form doc)
    writeRoadmap(tmpDir, '# Roadmap\n\n### [MIX.02] 04: Mixed\n');
    writeConfig(tmpDir, { project_code: 'MIX', phase_id_convention: 'bracket' });

    // Correct bracket form dir: project.milestone-phase-slug = MIX.02-04-mixed
    const dir = path.join(tmpDir, '.planning', 'phases', 'MIX.02-04-mixed');
    fs.mkdirSync(dir, { recursive: true });

    // Form A: PROJECT-M.P-plan-TYPE.md → P-plan-TYPE.md  (plan 1)
    fs.writeFileSync(path.join(dir, 'MIX-02.04-01-PLAN.md'), '---\nphase: 2.4\nplan: 1\nwave: 1\n---\n# Plan A\n');
    fs.writeFileSync(path.join(dir, 'MIX-02.04-01-SUMMARY.md'), '# Summary A\n');
    // Form A2: PROJECT-M.P-plan-TYPE.md → P-plan-TYPE.md  (plan 2, avoids collision with Form C)
    fs.writeFileSync(path.join(dir, 'MIX-02.04-02-PLAN.md'), '---\nphase: 2.4\nplan: 2\nwave: 1\n---\n# Plan A2\n');
    // Form B: PROJECT-M.P-TYPE.md → P-TYPE.md
    fs.writeFileSync(path.join(dir, 'MIX-02.04-CONTEXT.md'), '# Context\n');
    // Form C: M.P-plan-TYPE.md (no project prefix) → P-plan-TYPE.md  (plan 3, avoids collision)
    fs.writeFileSync(path.join(dir, '02.04-03-PLAN.md'), '---\nphase: 2.4\nplan: 3\nwave: 1\n---\n# Plan C\n');
    // Form D: M.P-TYPE.md (no project prefix) → P-TYPE.md
    fs.writeFileSync(path.join(dir, '02.04-PATTERNS.md'), '# Patterns\n');
    // Form E: M.P-RESEARCH.md → P-RESEARCH.md
    fs.writeFileSync(path.join(dir, '02.04-RESEARCH.md'), '# Research\n');
    // Free-form doc: no phase prefix at all → untouched
    fs.writeFileSync(path.join(dir, 'FINDINGS.md'), '# Findings\n');
    gitCommit(tmpDir, 'fixture: mixed stale prefix forms');

    // Dry-run: must list the file renames in internalFileRenames
    const dryResult = runUpgrade(tmpDir);
    assert.ok(dryResult.success, `dry-run failed: ${dryResult.error || dryResult.output}`);
    const dryJson = parseJson(dryResult);
    assert.equal(dryJson.dryRun, true);
    const renames = (dryJson.preview && dryJson.preview.internalFileRenames) || [];

    // Each stale form must appear in renames with correct to value
    const expectRename = (from, to) => {
      const hit = renames.find(r => r.from === from && r.to === to);
      assert.ok(hit, `expected rename {from:'${from}', to:'${to}'} in internalFileRenames; got: ${JSON.stringify(renames)}`);
    };
    // Form A: project+milestone prefix stripped
    expectRename('MIX-02.04-01-PLAN.md', '04-01-PLAN.md');
    expectRename('MIX-02.04-01-SUMMARY.md', '04-01-SUMMARY.md');
    expectRename('MIX-02.04-02-PLAN.md', '04-02-PLAN.md');
    // Form B: project+milestone prefix stripped, no plan
    expectRename('MIX-02.04-CONTEXT.md', '04-CONTEXT.md');
    // Form C: milestone prefix stripped (no project)
    expectRename('02.04-03-PLAN.md', '04-03-PLAN.md');
    // Form D: milestone prefix stripped (no project, no plan)
    expectRename('02.04-PATTERNS.md', '04-PATTERNS.md');
    expectRename('02.04-RESEARCH.md', '04-RESEARCH.md');

    // Free-form doc must NOT appear in renames
    const freeFormRename = renames.find(r => r.from === 'FINDINGS.md');
    assert.ok(!freeFormRename, 'FINDINGS.md (free-form doc) must not appear in renames');

    // --apply writes the renames
    const result = runUpgrade(tmpDir, '--apply');
    assert.ok(result.success, `apply failed: ${result.error || result.output}`);
    const json = parseJson(result);
    assert.equal(json.success, true);

    // All normalized files exist
    assert.ok(fs.existsSync(path.join(dir, '04-01-PLAN.md')), '04-01-PLAN.md must exist after normalization');
    assert.ok(fs.existsSync(path.join(dir, '04-01-SUMMARY.md')), '04-01-SUMMARY.md must exist');
    assert.ok(fs.existsSync(path.join(dir, '04-02-PLAN.md')), '04-02-PLAN.md must exist');
    assert.ok(fs.existsSync(path.join(dir, '04-CONTEXT.md')), '04-CONTEXT.md must exist');
    assert.ok(fs.existsSync(path.join(dir, '04-03-PLAN.md')), '04-03-PLAN.md must exist');
    assert.ok(fs.existsSync(path.join(dir, '04-PATTERNS.md')), '04-PATTERNS.md must exist');
    assert.ok(fs.existsSync(path.join(dir, '04-RESEARCH.md')), '04-RESEARCH.md must exist');
    // Stale forms must be gone
    assert.ok(!fs.existsSync(path.join(dir, 'MIX-02.04-01-PLAN.md')), 'stale MIX-02.04-01-PLAN.md must be gone');
    assert.ok(!fs.existsSync(path.join(dir, 'MIX-02.04-CONTEXT.md')), 'stale MIX-02.04-CONTEXT.md must be gone');
    assert.ok(!fs.existsSync(path.join(dir, '02.04-03-PLAN.md')), 'stale 02.04-03-PLAN.md must be gone');
    assert.ok(!fs.existsSync(path.join(dir, '02.04-PATTERNS.md')), 'stale 02.04-PATTERNS.md must be gone');
    // Free-form doc untouched
    assert.ok(fs.existsSync(path.join(dir, 'FINDINGS.md')), 'FINDINGS.md (free-form) must still exist');
  });

  test('[gap2] free-form docs with no phase-id prefix are left unchanged', () => {
    // Files that don't start with a phase-id token and don't have a TYPE suffix
    // matching the phase-artifact pattern must be left completely alone.
    // Note: no `## vN.M` section → milestone defaults to 01, the integer is the
    // phase, so Phase 4 → milestone 01, phase 04 → dir FRD.01-04-docs.
    writeRoadmap(tmpDir, '# Roadmap\n\n### Phase 4: Docs\n');
    writeConfig(tmpDir, { project_code: 'FRD' });

    const dir = path.join(tmpDir, '.planning', 'phases', 'FRD-04-docs');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'FRD-04-01-PLAN.md'), '---\nphase: 4\nplan: 1\nwave: 1\n---\n# Plan\n');
    // Free-form docs — no phase-id prefix at all
    fs.writeFileSync(path.join(dir, 'ENHANCEMENT-ISSUE.md'), '# Issue\n');
    fs.writeFileSync(path.join(dir, 'CAREKIT-DOGFOOD-FINDINGS.md'), '# Findings\n');
    fs.writeFileSync(path.join(dir, 'NOTES.md'), '# Notes\n');
    gitCommit(tmpDir, 'fixture: free-form docs alongside phase artifacts');

    const result = runUpgrade(tmpDir, '--apply');
    assert.ok(result.success, `apply failed: ${result.error || result.output}`);
    const json = parseJson(result);
    assert.equal(json.success, true);

    // Phase 4, no section → milestone 01, phase 04 → dir = FRD.01-04-docs
    const newDir = path.join(tmpDir, '.planning', 'phases', 'FRD.01-04-docs');
    assert.ok(fs.existsSync(newDir), `FRD.01-04-docs must exist after migration; phases: ${fs.readdirSync(path.join(tmpDir, '.planning', 'phases')).join(',')}`);
    // Free-form docs must exist unchanged
    assert.ok(fs.existsSync(path.join(newDir, 'ENHANCEMENT-ISSUE.md')), 'ENHANCEMENT-ISSUE.md must be unchanged');
    assert.ok(fs.existsSync(path.join(newDir, 'CAREKIT-DOGFOOD-FINDINGS.md')), 'CAREKIT-DOGFOOD-FINDINGS.md must be unchanged');
    assert.ok(fs.existsSync(path.join(newDir, 'NOTES.md')), 'NOTES.md must be unchanged');
    // Phase artifact file must be normalized
    assert.ok(fs.existsSync(path.join(newDir, '04-01-PLAN.md')), '04-01-PLAN.md must exist (FRD-04-01-PLAN.md normalized)');
  });

  test('[gap2] dotted milestone-prefixed dir: project+milestone prefix stripped from internal files', () => {
    // A dotted milestone-prefixed dir (legacy form PROJECT-M.P-slug) being migrated to
    // bracket form PROJECT.M-P-slug. Its internal files carry the full {PROJECT}-{M}.{P}-…
    // stale prefix and MUST normalize to the no-prefix {P}…-TYPE.md form.
    // This is the path that previously fell through to the token-only (prefix-preserving)
    // rename — the bug this test guards against.
    writeRoadmap(tmpDir, '# Roadmap\n\n### Phase 2.01: Migration\n');
    writeConfig(tmpDir, { project_code: 'GSD' });

    // Legacy dotted milestone-prefixed dir: GSD-02.01-migration (milestone=02, phase=01)
    const dir = path.join(tmpDir, '.planning', 'phases', 'GSD-02.01-migration');
    fs.mkdirSync(dir, { recursive: true });
    // Files with full {PROJECT}-{M}.{P}-… stale prefix
    fs.writeFileSync(path.join(dir, 'GSD-02.01-03-PLAN.md'), '---\nphase: 2.1\nplan: 3\nwave: 1\n---\n# Plan\n');
    fs.writeFileSync(path.join(dir, 'GSD-02.01-03-SUMMARY.md'), '# Summary\n');
    fs.writeFileSync(path.join(dir, 'GSD-02.01-CONTEXT.md'), '# Context\n');
    fs.writeFileSync(path.join(dir, 'GSD-02.01-RESEARCH.md'), '# Research\n');
    fs.writeFileSync(path.join(dir, 'GSD-02.01-DISCUSSION-LOG.md'), '# Log\n');
    // Free-form doc — must be left unchanged
    fs.writeFileSync(path.join(dir, 'ENHANCEMENT-ISSUE.md'), '# Issue\n');
    gitCommit(tmpDir, 'fixture: dotted milestone-prefixed dir with full stale prefixes');

    // Dry-run: verify the renames strip BOTH project and milestone
    const dryResult = runUpgrade(tmpDir);
    assert.ok(dryResult.success, `dry-run failed: ${dryResult.error || dryResult.output}`);
    const dryJson = parseJson(dryResult);
    const renames = (dryJson.preview && dryJson.preview.internalFileRenames) || [];
    const expectRename = (from, to) => {
      const hit = renames.find(r => r.from === from && r.to === to);
      assert.ok(hit, `expected rename {from:'${from}', to:'${to}'} in internalFileRenames; got: ${JSON.stringify(renames)}`);
    };
    // {PROJECT}-{M}.{P}-{plan}-TYPE.md → {P}-{plan}-TYPE.md
    expectRename('GSD-02.01-03-PLAN.md', '01-03-PLAN.md');
    expectRename('GSD-02.01-03-SUMMARY.md', '01-03-SUMMARY.md');
    // {PROJECT}-{M}.{P}-TYPE.md → {P}-TYPE.md
    expectRename('GSD-02.01-CONTEXT.md', '01-CONTEXT.md');
    expectRename('GSD-02.01-RESEARCH.md', '01-RESEARCH.md');
    expectRename('GSD-02.01-DISCUSSION-LOG.md', '01-DISCUSSION-LOG.md');

    // CRITICAL: no target may retain a project prefix
    for (const r of renames) {
      assert.ok(!/^GSD-/.test(r.to), `target ${r.to} must NOT retain GSD- prefix (from ${r.from})`);
    }

    // --apply: verify on-disk
    const result = runUpgrade(tmpDir, '--apply');
    assert.ok(result.success, `apply failed: ${result.error || result.output}`);
    const json = parseJson(result);
    assert.equal(json.success, true);

    const newDir = path.join(tmpDir, '.planning', 'phases', 'GSD.02-01-migration');
    assert.ok(fs.existsSync(newDir), `GSD.02-01-migration must exist; phases: ${fs.readdirSync(path.join(tmpDir, '.planning', 'phases')).join(',')}`);
    assert.ok(fs.existsSync(path.join(newDir, '01-03-PLAN.md')), '01-03-PLAN.md must exist (no prefix)');
    assert.ok(fs.existsSync(path.join(newDir, '01-03-SUMMARY.md')), '01-03-SUMMARY.md must exist (no prefix)');
    assert.ok(fs.existsSync(path.join(newDir, '01-CONTEXT.md')), '01-CONTEXT.md must exist (no prefix)');
    assert.ok(fs.existsSync(path.join(newDir, '01-RESEARCH.md')), '01-RESEARCH.md must exist (no prefix)');
    assert.ok(fs.existsSync(path.join(newDir, '01-DISCUSSION-LOG.md')), '01-DISCUSSION-LOG.md must exist (no prefix)');
    // Stale prefixed forms must be gone
    assert.ok(!fs.existsSync(path.join(newDir, 'GSD-02.01-03-SUMMARY.md')), 'stale GSD-02.01-03-SUMMARY.md must be gone');
    assert.ok(!fs.existsSync(path.join(newDir, 'GSD-02.01-CONTEXT.md')), 'stale GSD-02.01-CONTEXT.md must be gone');
    // Free-form doc untouched
    assert.ok(fs.existsSync(path.join(newDir, 'ENHANCEMENT-ISSUE.md')), 'ENHANCEMENT-ISSUE.md must be unchanged');

    // No file in the migrated dir retains a project prefix
    for (const f of fs.readdirSync(newDir)) {
      assert.ok(!/^GSD-/.test(f), `migrated file ${f} must NOT retain GSD- prefix`);
    }
  });

  // ─── Bug 2: atomic apply with rollback for untracked .planning/ ─────────

  test('[bug2] mid-apply failure leaves original tree fully intact (no partial mutation)', () => {
    // Simulates an untracked .planning/ (gitignored) scenario where rollback via
    // `git reset --hard` does not work. The content-backup rollback must restore
    // everything even when git cannot help.
    //
    // Mechanism: write .planning/ to .gitignore so none of the .planning/ content
    // is tracked. Then inject a mid-apply failure by pre-creating a file at one of the
    // dir-rename destinations so fs.renameSync throws ENOTDIR. The migrator will:
    //   1. Write ROADMAP edits (content mutation — already written before dir rename fails)
    //   2. Attempt dir rename → fail (destination is a file, not a dir)
    //   3. Content-backup rollback must restore the original ROADMAP content
    // Project code: all-uppercase letters (no digits) so parsePhaseDirName matches.
    writeRoadmap(tmpDir, '# Roadmap\n\n### Phase 2: Foo\n\n### Phase 3: Bar\n');
    writeConfig(tmpDir, { project_code: 'RBCK' });

    // Create phase dirs with internal files
    const dir2 = path.join(tmpDir, '.planning', 'phases', 'RBCK-02-foo');
    const dir3 = path.join(tmpDir, '.planning', 'phases', 'RBCK-03-bar');
    fs.mkdirSync(dir2, { recursive: true });
    fs.mkdirSync(dir3, { recursive: true });
    fs.writeFileSync(path.join(dir2, 'RBCK-02-01-PLAN.md'), '---\nphase: 2\nplan: 1\nwave: 1\n---\n# Plan\n');
    fs.writeFileSync(path.join(dir3, 'RBCK-03-01-PLAN.md'), '---\nphase: 3\nplan: 1\nwave: 1\n---\n# Plan\n');

    // Gitignore .planning/ so it is entirely UNTRACKED — git reset --hard cannot restore it
    fs.writeFileSync(path.join(tmpDir, '.gitignore'), '.planning/\n');
    execSync('git add .gitignore', { cwd: tmpDir, stdio: 'pipe' });
    execSync('git commit -m "fixture: gitignore .planning (untracked scenario)"', { cwd: tmpDir, stdio: 'pipe' });

    // Capture pre-migration state
    const roadmapBefore = fs.readFileSync(path.join(tmpDir, '.planning', 'ROADMAP.md'), 'utf8');

    // Inject collision: pre-create RBCK.01-03-bar as a FILE (not a dir) at the phases level.
    // (No section → milestone 01: Phase 3 → RBCK.01-03-bar.) When the migrator tries to
    // rename dir RBCK-03-bar → RBCK.01-03-bar, fs.renameSync will throw ENOTDIR (cannot
    // rename directory onto existing file on macOS/Linux). This failure happens AFTER the
    // ROADMAP heading edits have already been written, proving that the content-backup
    // rollback (not git reset --hard) restores the state.
    fs.writeFileSync(
      path.join(tmpDir, '.planning', 'phases', 'RBCK.01-03-bar'),
      'collision sentinel'
    );

    const result = runUpgrade(tmpDir, '--apply');
    const json = parseJson(result);
    assert.equal(json.success, false, `expected failure due to mid-apply collision, got: ${JSON.stringify(json)}`);

    // ROADMAP must be byte-for-byte identical to pre-migration content
    const roadmapAfter = fs.readFileSync(path.join(tmpDir, '.planning', 'ROADMAP.md'), 'utf8');
    assert.equal(roadmapAfter, roadmapBefore, 'ROADMAP.md must be fully restored after rollback (no partial mutation)');

    // Original dirs must still exist
    assert.ok(fs.existsSync(path.join(tmpDir, '.planning', 'phases', 'RBCK-02-foo')), 'RBCK-02-foo must still exist after rollback');
    assert.ok(fs.existsSync(path.join(tmpDir, '.planning', 'phases', 'RBCK-03-bar')), 'RBCK-03-bar must still exist after rollback');

    // No new bracket dirs should have been created (first rename rolled back too)
    assert.ok(!fs.existsSync(path.join(tmpDir, '.planning', 'phases', 'RBCK.01-02-foo')), 'RBCK.01-02-foo must NOT exist (partial rename rolled back)');
  });

  // ─── Bug 1: git mv fallback for untracked files ───────────────────────

  test('[bug1] untracked .planning/ (gitignored): apply renames dirs and files via fs fallback', () => {
    // .planning/ is gitignored → all .planning/ content is untracked.
    // The migrator must use fs.renameSync (not git mv) for .planning/ renames.
    // Project code: all-uppercase letters so parsePhaseDirName matches.
    writeRoadmap(tmpDir, '# Roadmap\n\n### Phase 2: Foo\n');
    writeConfig(tmpDir, { project_code: 'UMVD' });
    const dir = path.join(tmpDir, '.planning', 'phases', 'UMVD-02-foo');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'UMVD-02-01-PLAN.md'), '---\nphase: 2\nplan: 1\nwave: 1\n---\n# Plan\n');

    // Gitignore .planning/ — no .planning/ content tracked in git
    fs.writeFileSync(path.join(tmpDir, '.gitignore'), '.planning/\n');
    execSync('git add .gitignore', { cwd: tmpDir, stdio: 'pipe' });
    execSync('git commit -m "fixture: gitignore .planning (untracked rename test)"', { cwd: tmpDir, stdio: 'pipe' });

    // Git status --porcelain must be clean (gitignored, not dirty)
    const status = execSync('git status --porcelain', { cwd: tmpDir, encoding: 'utf8' }).trim();
    assert.equal(status, '', 'git status must be clean when .planning/ is gitignored');

    const result = runUpgrade(tmpDir, '--apply');
    assert.ok(result.success, `gsd-tools failed: ${result.error || result.output}`);
    const json = parseJson(result);
    assert.equal(json.success, true, `apply must succeed on untracked .planning/; got: ${JSON.stringify(json)}`);

    // Dir must be renamed via fs fallback
    assert.ok(
      fs.existsSync(path.join(tmpDir, '.planning', 'phases', 'UMVD.01-02-foo')),
      'UMVD.01-02-foo must exist after fs-fallback rename'
    );
    assert.ok(
      !fs.existsSync(path.join(tmpDir, '.planning', 'phases', 'UMVD-02-foo')),
      'old UMVD-02-foo must be gone'
    );

    // Internal file must be renamed via fs fallback
    const newDir = path.join(tmpDir, '.planning', 'phases', 'UMVD.01-02-foo');
    assert.ok(
      fs.existsSync(path.join(newDir, '02-01-PLAN.md')),
      '02-01-PLAN.md must exist (renamed from UMVD-02-01-PLAN.md via fs fallback)'
    );
    assert.ok(
      !fs.existsSync(path.join(newDir, 'UMVD-02-01-PLAN.md')),
      'stale UMVD-02-01-PLAN.md must be gone'
    );

    // ROADMAP heading rewritten
    const roadmap = fs.readFileSync(path.join(tmpDir, '.planning', 'ROADMAP.md'), 'utf8');
    assert.match(roadmap, /### \[UMVD\.01\] 02: Foo/, 'ROADMAP heading must be updated to bracket form');
  });

  test('[bug1] mixed tracked/untracked: tracked file uses git mv, untracked uses fs.renameSync', () => {
    // Two phase dirs: one tracked, one untracked. Per-file decision is made individually.
    // Project code: all-uppercase letters so parsePhaseDirName matches.
    writeRoadmap(tmpDir, '# Roadmap\n\n### Phase 2: Foo\n\n### Phase 3: Bar\n');
    writeConfig(tmpDir, { project_code: 'MXTD' });

    // Phase 2: tracked (committed before gitignore)
    const dir2 = path.join(tmpDir, '.planning', 'phases', 'MXTD-02-foo');
    fs.mkdirSync(dir2, { recursive: true });
    fs.writeFileSync(path.join(dir2, 'MXTD-02-PLAN.md'), '# Plan\n');
    execSync('git add -A', { cwd: tmpDir, stdio: 'pipe' });
    execSync('git commit -m "fixture: tracked phase 2"', { cwd: tmpDir, stdio: 'pipe' });

    // Phase 3: add AFTER gitignore is in place → untracked
    fs.writeFileSync(path.join(tmpDir, '.gitignore'), '.planning/phases/MXTD-03-bar/\n');
    execSync('git add .gitignore', { cwd: tmpDir, stdio: 'pipe' });
    execSync('git commit -m "fixture: gitignore phase 3"', { cwd: tmpDir, stdio: 'pipe' });

    const dir3 = path.join(tmpDir, '.planning', 'phases', 'MXTD-03-bar');
    fs.mkdirSync(dir3, { recursive: true });
    fs.writeFileSync(path.join(dir3, 'MXTD-03-PLAN.md'), '# Plan\n');

    // Now apply: phase 2 (tracked) uses git mv; phase 3 (untracked) uses fs.renameSync
    const result = runUpgrade(tmpDir, '--apply');
    assert.ok(result.success, `apply failed: ${result.error || result.output}`);
    const json = parseJson(result);
    assert.equal(json.success, true, `apply must succeed; got: ${JSON.stringify(json)}`);

    // Both dirs must be renamed regardless of tracking status
    assert.ok(fs.existsSync(path.join(tmpDir, '.planning', 'phases', 'MXTD.01-02-foo')), 'MXTD.01-02-foo must exist');
    assert.ok(fs.existsSync(path.join(tmpDir, '.planning', 'phases', 'MXTD.01-03-bar')), 'MXTD.01-03-bar must exist');
    assert.ok(!fs.existsSync(path.join(tmpDir, '.planning', 'phases', 'MXTD-02-foo')), 'old MXTD-02-foo must be gone');
    assert.ok(!fs.existsSync(path.join(tmpDir, '.planning', 'phases', 'MXTD-03-bar')), 'old MXTD-03-bar must be gone');
  });

  // ─── Bug 3: cross-ref rewrite scoped to structured positions only ──────

  test('[bug3] prose display example in doc body is byte-unchanged after migrating same-token phase', () => {
    // A CONTEXT doc contains a grammar display example: `[XX.02] 02.02-00`
    // When migrating a phase whose token is `02.02`, the old bare-regex path would
    // replace `02.02-` globally, mangling prose examples like `02.02-00` to `02-00`.
    // After the fix: only literal dir-name swaps are applied (no bare phase-token regex);
    // prose display examples are byte-for-byte unchanged.
    // The structured ROADMAP heading IS rewritten (literal replacement applies there via
    // the roadmapEdits path, which is unaffected by this change).
    writeRoadmap(tmpDir, '# Roadmap\n\n### Phase 2.02: Context\n');
    writeConfig(tmpDir, { project_code: 'XX' });

    const dir = path.join(tmpDir, '.planning', 'phases', 'XX-02.02-context');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'XX-02.02-CONTEXT.md'), '# Context\n');

    // Write a separate doc with a prose display example that should NOT be rewritten.
    // This simulates a CONTEXT.md or RESEARCH.md that documents the grammar itself.
    const proseContent = [
      '# Research',
      '',
      'The bracket grammar uses the form `[CK.02] 02.02-00` as display example.',
      'See also [XX.02] 02.02-00 in the grammar reference.',
      '',
    ].join('\n');
    fs.writeFileSync(path.join(dir, 'RESEARCH.md'), proseContent);
    gitCommit(tmpDir, 'fixture: phase with prose grammar display example');

    const result = runUpgrade(tmpDir, '--apply');
    assert.ok(result.success, `apply failed: ${result.error || result.output}`);
    const json = parseJson(result);
    assert.equal(json.success, true, `apply must succeed; got: ${JSON.stringify(json)}`);

    // ROADMAP heading IS rewritten (structured position via roadmapEdits path)
    const roadmap = fs.readFileSync(path.join(tmpDir, '.planning', 'ROADMAP.md'), 'utf8');
    assert.match(roadmap, /### \[XX\.02\]/, 'ROADMAP heading must be updated to bracket form');
    assert.ok(!roadmap.includes('Phase 2.02:'), 'ROADMAP must not retain legacy Phase 2.02 heading');

    // Prose doc is byte-for-byte unchanged — the `02.02-00` display example must NOT become `02-00`
    const newDir = path.join(tmpDir, '.planning', 'phases', 'XX.02-02-context');
    const proseAfter = fs.readFileSync(path.join(newDir, 'RESEARCH.md'), 'utf8');
    assert.equal(proseAfter, proseContent, 'prose display example in RESEARCH.md must be byte-unchanged after migration');
  });

  test('[gap1+gap2] idempotence: second --apply on migrated bare-int-dir project is no-op', () => {
    // Full scenario: bare-int dir under ## vN.M heading, internal files stale.
    // After first --apply everything is migrated.
    // Second --apply must return alreadyMigrated: true (no-op).
    const roadmap = [
      '# Roadmap',
      '',
      '## v3.0',
      '',
      '- [ ] **Phase 7: Jobs** — background jobs',
      '',
    ].join('\n');
    writeRoadmap(tmpDir, roadmap);
    writeConfig(tmpDir, { project_code: 'IDM' });

    const dir = path.join(tmpDir, '.planning', 'phases', 'IDM-07-jobs');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'IDM-07-01-PLAN.md'), '---\nphase: 7\nplan: 1\nwave: 1\n---\n# Plan\n');
    fs.writeFileSync(path.join(dir, 'IDM-07-CONTEXT.md'), '# Context\n');
    gitCommit(tmpDir, 'fixture: idempotence test');

    // First apply
    const first = runUpgrade(tmpDir, '--apply');
    assert.ok(first.success, `first apply failed: ${first.error || first.output}`);
    const firstJson = parseJson(first);
    assert.equal(firstJson.success, true);

    // Commit the migration so tree is clean
    gitCommit(tmpDir, 'first migration applied');

    // Second apply must be no-op
    const second = runUpgrade(tmpDir, '--apply');
    assert.ok(second.success, `second apply failed: ${second.error || second.output}`);
    const secondJson = parseJson(second);
    assert.equal(secondJson.success, true);
    assert.equal(secondJson.alreadyMigrated, true,
      `second --apply must return alreadyMigrated: true; got: ${JSON.stringify(secondJson)}`);
  });
});

// ─── D-22: detectConventionDrift predicate ──────────────────────────────

describe('detectConventionDrift', () => {
  let tmpDir;
  beforeEach(() => { tmpDir = createTempGitProject(); });
  afterEach(() => { cleanup(tmpDir); });

  test('[D-22] drifted repo: returns { drifted: true, summary, command }', () => {
    // A repo that opted into bracket convention but still has legacy phase IDs = drift
    writeRoadmap(tmpDir, '# Roadmap\n\n### Phase 2: Foo\n');
    writeConfig(tmpDir, { project_code: 'GSD', phase_id_convention: 'bracket' });
    mkPhaseDir(tmpDir, 'GSD-02-foo');
    gitCommit(tmpDir, 'fixture: legacy phase IDs with bracket convention set');

    const { detectConventionDrift } = require('../get-shit-done/bin/lib/roadmap-upgrade.cjs');
    assert.equal(typeof detectConventionDrift, 'function', 'detectConventionDrift must be exported');

    const result = detectConventionDrift(tmpDir);
    assert.equal(result.drifted, true, 'drifted repo should return drifted: true');
    assert.ok(typeof result.summary === 'string' && result.summary.length > 0, 'summary must be a non-empty string');
    assert.ok(
      result.command === 'gsd-tools roadmap upgrade --convention bracket',
      `command must be exact bracket recovery invocation, got: ${result.command}`
    );
  });

  test('[D-22] canonical repo: returns { drifted: false }', () => {
    // A repo already on bracket convention with no migration work needed
    writeRoadmap(tmpDir, '# Roadmap\n\n### [GSD.02] 02-01: Foo\n');
    writeConfig(tmpDir, { project_code: 'GSD', phase_id_convention: 'bracket' });
    mkPhaseDir(tmpDir, 'GSD.02-02-foo');
    gitCommit(tmpDir, 'fixture: already canonical bracket');

    const { detectConventionDrift } = require('../get-shit-done/bin/lib/roadmap-upgrade.cjs');
    const result = detectConventionDrift(tmpDir);
    assert.equal(result.drifted, false, 'canonical repo should return drifted: false');
    assert.ok(!result.summary, 'canonical repo should not include summary');
    assert.ok(!result.command, 'canonical repo should not include command');
  });

  test('[D-22] detectConventionDrift is READ-ONLY — does not mutate the repo', () => {
    writeRoadmap(tmpDir, '# Roadmap\n\n### Phase 2: Foo\n');
    writeConfig(tmpDir, { project_code: 'GSD', phase_id_convention: 'bracket' });
    mkPhaseDir(tmpDir, 'GSD-02-foo');
    gitCommit(tmpDir, 'fixture: drift pre-check');

    const roadmapBefore = fs.readFileSync(
      path.join(tmpDir, '.planning', 'ROADMAP.md'), 'utf8'
    );
    const dirsBefore = fs.readdirSync(path.join(tmpDir, '.planning', 'phases'));

    const { detectConventionDrift } = require('../get-shit-done/bin/lib/roadmap-upgrade.cjs');
    detectConventionDrift(tmpDir);

    // Repo unchanged after detection
    const roadmapAfter = fs.readFileSync(
      path.join(tmpDir, '.planning', 'ROADMAP.md'), 'utf8'
    );
    const dirsAfter = fs.readdirSync(path.join(tmpDir, '.planning', 'phases'));
    assert.deepEqual(dirsAfter.sort(), dirsBefore.sort(), 'no dirs should change after detectConventionDrift');
    assert.equal(roadmapAfter, roadmapBefore, 'ROADMAP.md must not change after detectConventionDrift');

    // git working tree still clean
    const { execSync } = require('child_process');
    const status = execSync('git status --porcelain', { cwd: tmpDir, encoding: 'utf8' }).trim();
    assert.equal(status, '', 'git working tree must be clean after detectConventionDrift');
  });

  test('[D-22] repo with no convention set (legacy): drifted: false (D-09 opt-in posture)', () => {
    // Pre-opt-in repos (no phase_id_convention in config) must NOT trigger the drift gate.
    writeRoadmap(tmpDir, '# Roadmap\n\n### Phase 2: Foo\n');
    writeConfig(tmpDir, { project_code: 'GSD' }); // no phase_id_convention
    mkPhaseDir(tmpDir, 'GSD-02-foo');
    gitCommit(tmpDir, 'fixture: legacy repo no convention');

    const { detectConventionDrift } = require('../get-shit-done/bin/lib/roadmap-upgrade.cjs');
    const result = detectConventionDrift(tmpDir);
    assert.equal(result.drifted, false, 'legacy repo without convention set must not trigger drift gate');
  });
});

// ─── Pre-dispatch drift gate in gsd-tools.cjs ─────────────────────────────

describe('pre-dispatch drift gate', () => {
  let tmpDir;
  beforeEach(() => { tmpDir = createTempGitProject(); });
  afterEach(() => { cleanup(tmpDir); });

  test('[D-22] drifted repo: non-recovery command is blocked with bracket recovery command in output', () => {
    writeRoadmap(tmpDir, '# Roadmap\n\n### Phase 2: Foo\n');
    writeConfig(tmpDir, { project_code: 'GSD', phase_id_convention: 'bracket' });
    mkPhaseDir(tmpDir, 'GSD-02-foo');
    gitCommit(tmpDir, 'fixture: drift for gate test');

    // `state json` is a normal read command — should be blocked on drift
    const result = runGsdTools(['state', 'json'], tmpDir);
    assert.equal(result.success, false, 'gate must block non-recovery command on drifted repo');

    const combined = (result.output || '') + (result.error || '');
    assert.ok(
      combined.includes('gsd-tools roadmap upgrade --convention bracket'),
      `output must contain bracket recovery command, got: ${combined}`
    );
  });

  test('[D-22] drifted repo: recovery command (roadmap upgrade --convention bracket) is NOT blocked', () => {
    writeRoadmap(tmpDir, '# Roadmap\n\n### Phase 2: Foo\n');
    writeConfig(tmpDir, { project_code: 'GSD', phase_id_convention: 'bracket' });
    mkPhaseDir(tmpDir, 'GSD-02-foo');
    gitCommit(tmpDir, 'fixture: drift for recovery exempt test');

    // `roadmap upgrade --convention bracket` dry-run — must not be blocked
    const result = runGsdTools(
      ['roadmap', 'upgrade', '--convention', 'bracket'],
      tmpDir
    );
    assert.ok(result.success, `roadmap upgrade must not be blocked on drifted repo; got: ${result.error || result.output}`);
    const out = (result.output || '').trim();
    // Should be a valid JSON response from the migrator (dry-run)
    let json;
    try { json = JSON.parse(out.startsWith('@file:') ? fs.readFileSync(out.slice('@file:'.length), 'utf8') : out); }
    catch { json = null; }
    assert.ok(json && json.success === true, `expected success JSON from upgrade, got: ${out}`);
  });

  test('[D-22] drifted repo: recovery command (roadmap validate) is NOT blocked', () => {
    writeRoadmap(tmpDir, '# Roadmap\n\n### Phase 2: Foo\n');
    writeConfig(tmpDir, { project_code: 'GSD', phase_id_convention: 'bracket' });
    mkPhaseDir(tmpDir, 'GSD-02-foo');
    gitCommit(tmpDir, 'fixture: drift for validate exempt test');

    // `roadmap validate` — must not be blocked
    const result = runGsdTools(['roadmap', 'validate'], tmpDir);
    // validate may succeed or return warnings, but must not be blocked by the gate
    const combined = (result.output || '') + (result.error || '');
    assert.ok(
      !combined.includes('Phase ID naming drift detected'),
      `roadmap validate must not be blocked by drift gate, got: ${combined}`
    );
  });

  test('[D-22] canonical repo: no command is blocked', () => {
    writeRoadmap(tmpDir, '# Roadmap\n\n### [GSD.02] 02-01: Foo\n');
    writeConfig(tmpDir, { project_code: 'GSD', phase_id_convention: 'bracket' });
    mkPhaseDir(tmpDir, 'GSD.02-02-foo');
    gitCommit(tmpDir, 'fixture: canonical bracket for gate passthrough test');

    // `state json` in a canonical repo — must pass through
    const result = runGsdTools(['state', 'json'], tmpDir);
    const combined = (result.output || '') + (result.error || '');
    assert.ok(
      !combined.includes('Phase ID naming drift detected'),
      `canonical bracket repo must not trigger gate, got: ${combined}`
    );
  });

  test('[D-22] drifted repo: blocked command leaves repo UNMODIFIED', () => {
    writeRoadmap(tmpDir, '# Roadmap\n\n### Phase 2: Foo\n');
    writeConfig(tmpDir, { project_code: 'GSD', phase_id_convention: 'bracket' });
    mkPhaseDir(tmpDir, 'GSD-02-foo');
    gitCommit(tmpDir, 'fixture: drift repo for unmodified test');

    const roadmapBefore = fs.readFileSync(path.join(tmpDir, '.planning', 'ROADMAP.md'), 'utf8');
    const dirsBefore = fs.readdirSync(path.join(tmpDir, '.planning', 'phases')).sort();

    // Blocked command
    runGsdTools(['state', 'json'], tmpDir);

    const roadmapAfter = fs.readFileSync(path.join(tmpDir, '.planning', 'ROADMAP.md'), 'utf8');
    const dirsAfter = fs.readdirSync(path.join(tmpDir, '.planning', 'phases')).sort();
    const { execSync } = require('child_process');
    const status = execSync('git status --porcelain', { cwd: tmpDir, encoding: 'utf8' }).trim();

    assert.equal(roadmapAfter, roadmapBefore, 'ROADMAP.md must be unmodified after blocked command');
    assert.deepEqual(dirsAfter, dirsBefore, 'phase dirs must be unmodified after blocked command');
    assert.equal(status, '', 'git working tree must be clean after blocked command');
  });
});

// ─── Gap #1: gitAwareRename must not leak git stderr on untracked paths ─────
//
// gitAwareRename probes `git ls-files --error-unmatch <src>` to decide tracked
// vs untracked. On an untracked path that probe exits non-zero and — because
// execFileSync inherits the child's stderr to fd 2 — git's "pathspec ... did
// not match" text leaks to the parent process's stderr, polluting the command's
// JSON output for programmatic callers. The probe's exit code is all we need;
// its stderr must be suppressed. Subprocess test because inherited fd-2 output
// bypasses any in-process process.stderr.write spy.
const { spawnSync } = require('child_process');
const RU_MOD = path.resolve(__dirname, '../get-shit-done/bin/lib/roadmap-upgrade.cjs');

describe('gitAwareRename — untracked stderr suppression (gap #1)', () => {
  let tmpDir;
  beforeEach(() => { tmpDir = createTempGitProject(); });
  afterEach(() => { cleanup(tmpDir); });

  test('renames an UNTRACKED file with zero git stderr noise', () => {
    const src = path.join(tmpDir, 'untracked-src.txt');
    const dst = path.join(tmpDir, 'untracked-dst.txt');
    fs.writeFileSync(src, 'hello');
    const script =
      `const {gitAwareRename}=require(${JSON.stringify(RU_MOD)});` +
      `gitAwareRename(${JSON.stringify(src)},${JSON.stringify(dst)},${JSON.stringify(tmpDir)});`;
    const res = spawnSync(process.execPath, ['-e', script], { cwd: tmpDir, encoding: 'utf8' });

    assert.equal(res.status, 0, `child exited non-zero: ${res.stderr}`);
    assert.ok(fs.existsSync(dst), 'dst should exist after rename');
    assert.ok(!fs.existsSync(src), 'src should be gone after rename');
    assert.equal(
      res.stderr.trim(), '',
      `expected clean stderr on untracked rename, got: ${JSON.stringify(res.stderr)}`
    );
  });

  test('renames a TRACKED file (git mv path still works)', () => {
    const src = path.join(tmpDir, 'tracked-src.txt');
    fs.writeFileSync(src, 'hi');
    execSync('git add -A', { cwd: tmpDir, stdio: 'pipe' });
    execSync('git commit -m "track file"', { cwd: tmpDir, stdio: 'pipe' });
    const dst = path.join(tmpDir, 'tracked-dst.txt');
    const script =
      `const {gitAwareRename}=require(${JSON.stringify(RU_MOD)});` +
      `gitAwareRename(${JSON.stringify(src)},${JSON.stringify(dst)},${JSON.stringify(tmpDir)});`;
    const res = spawnSync(process.execPath, ['-e', script], { cwd: tmpDir, encoding: 'utf8' });

    assert.equal(res.status, 0, `child exited non-zero: ${res.stderr}`);
    assert.ok(fs.existsSync(dst), 'dst should exist after git mv');
    assert.ok(!fs.existsSync(src), 'src should be gone after git mv');
    // git mv stages the rename — porcelain shows a staged R/A, not untracked '??'
    const porcelain = execSync('git status --porcelain', { cwd: tmpDir, encoding: 'utf8' });
    assert.ok(/tracked-dst\.txt/.test(porcelain), 'rename should be staged by git mv');
  });
});

// ─── Gap #3: bold-bullet phase entries preserved, not corrupted into headings ─
//
// Real ROADMAPs list shipped phases as status bullets carrying rich trailing
// prose: `- [x] **Phase 2.1: Name** — COMPLETE …details…`. The migrator must
// swap only the inline identity token (`**Phase 2.1: Name**` → `**[CK.02] 01:
// Name**`), preserving the bullet, checkbox, and ALL trailing prose. Converting
// the line into a `### heading` (the prior behavior) destroyed structure, dropped
// prose, and created duplicate headings. (Surfaced by the carekit dogfood.)
describe('bold-bullet phase entries preserved, not converted to headings (gap #3)', () => {
  let tmpDir;
  beforeEach(() => { tmpDir = createTempGitProject(); });
  afterEach(() => { cleanup(tmpDir); });

  test('--apply swaps inline token, keeps bullet + checkbox + trailing prose', () => {
    const roadmap = [
      '# Roadmap',
      '',
      '## v2.0',
      '',
      '### v2.0 Active',
      '- [x] **Phase 2.1: Business Listings** — COMPLETE 2026-01-01, shipped via PR #9. Keep this prose.',
      '',
      '## Phase Details',
      '',
      '### Phase 2.1: Business Listings',
      '**Goal:** stuff',
      '',
    ].join('\n');
    writeRoadmap(tmpDir, roadmap);
    writeConfig(tmpDir, { project_code: 'CK' });
    mkPhaseDir(tmpDir, 'CK-02.1-business-listings');
    gitCommit(tmpDir, 'fixture: bold-bullet + detail heading');

    const json = parseJson(runUpgrade(tmpDir, '--apply'));
    assert.equal(json.success, true, `apply failed: ${JSON.stringify(json)}`);

    const rm = fs.readFileSync(path.join(tmpDir, '.planning', 'ROADMAP.md'), 'utf8');
    const bulletLine = rm.split('\n').find(
      l => l.includes('Business Listings') && l.trimStart().startsWith('- ')
    );
    assert.ok(bulletLine, 'bullet must still exist as a list item (not converted to heading)');
    assert.match(bulletLine, /^- \[x\] \*\*/, 'bullet checkbox + bold-open preserved');
    assert.match(bulletLine, /\[CK\.02\] 01: Business Listings/, 'identity token swapped to bracket form');
    assert.ok(bulletLine.includes('Keep this prose.'), 'trailing prose preserved');
    assert.ok(!/Phase 2\.1\b/.test(bulletLine), 'old "Phase 2.1" token removed from bullet');
    // No leftover old-form anywhere in the ROADMAP
    assert.ok(!/Phase 2\.1\b/.test(rm), 'no leftover "Phase 2.1" old-form in ROADMAP');
    // The Phase-Details entry remains a proper ### heading
    assert.match(rm, /^### \[CK\.02\] 01: Business Listings$/m, 'detail heading migrated to ### bracket form');
  });
});

// ─── Gap #2: heading-form entries — old-bracket skip + section-milestone derive ─
//
// v1.0-shaped ROADMAPs carry old-bracket bare-integer detail headings
// (`### [GSD] Phase 1:`). Two prior bugs: (a) the scanner skipped ANY bracketed
// heading, dropping old-form `[GSD]` headings entirely; (b) heading-form entries
// ignored the enclosing `## vN.M` milestone, so a multi-phase milestone derived
// the wrong milestone (Phase 2 → milestone 02 instead of 01). Plus oldHeading was
// reconstructed without the original bracket, so the replace wouldn't match.
describe('heading-form entries: old-bracket skip + section-milestone derivation (gap #2)', () => {
  let tmpDir;
  beforeEach(() => { tmpDir = createTempGitProject(); });
  afterEach(() => { cleanup(tmpDir); });

  test('--apply migrates old-bracket bare-int headings; multi-phase milestone derives from section', () => {
    const roadmap = [
      '# Roadmap',
      '',
      '## v1.0 — Foundation',
      '',
      '### [GSD] Phase 1: Banners',
      '**Goal:** a',
      '',
      '### [GSD] Phase 2: File Prefix',
      '**Goal:** b',
      '',
      '## v2.0 — Next',
      '',
      '### [GSD] Phase 1: Bracket Model',
      '**Goal:** c',
      '',
    ].join('\n');
    writeRoadmap(tmpDir, roadmap);
    writeConfig(tmpDir, { project_code: 'GSD' });
    gitCommit(tmpDir, 'fixture: v1.0 multi-phase + v2.0 old-bracket headings');

    const json = parseJson(runUpgrade(tmpDir, '--apply'));
    assert.equal(json.success, true, `apply failed: ${JSON.stringify(json)}`);
    const rm = fs.readFileSync(path.join(tmpDir, '.planning', 'ROADMAP.md'), 'utf8');

    assert.match(rm, /^### \[GSD\.01\] 01: Banners$/m, 'v1.0 Phase 1 → [GSD.01] 01');
    assert.match(rm, /^### \[GSD\.01\] 02: File Prefix$/m,
      'v1.0 Phase 2 → [GSD.01] 02 (milestone from section, not phase number)');
    assert.match(rm, /^### \[GSD\.02\] 01: Bracket Model$/m, 'v2.0 Phase 1 → [GSD.02] 01');
    assert.ok(!/\] Phase \d/.test(rm), 'no leftover old-bracket "[GSD] Phase N" headings');
  });
});

// ─── Gap #6: status-bullets with an emoji/marker between dash and `**` ────────
//
// Real ROADMAPs mark moved/done phases with an emoji marker, not a checkbox:
// `- ➡ **Phase 2.1: …**`, `- ✓ **Phase 2.5: …**`. The bullet scanner only
// tolerated an optional `[ ]`/`[x]` checkbox, so these were skipped and kept
// old-form. (Surfaced by the carekit dogfood.)
describe('status-bullets with emoji/marker prefix are migrated (gap #6)', () => {
  let tmpDir;
  beforeEach(() => { tmpDir = createTempGitProject(); });
  afterEach(() => { cleanup(tmpDir); });

  test('--apply migrates `- ➡ **Phase N**` and `- ✓ **Phase N**` bullets', () => {
    const roadmap = [
      '# Roadmap',
      '',
      '## v2.0',
      '',
      '- ➡ **Phase 2.1: Listings** — MOVED TO v2.1. blocked on signage.',
      '- ✓ **Phase 2.5: Design** — COMPLETE-as-shipped.',
      '',
    ].join('\n');
    writeRoadmap(tmpDir, roadmap);
    writeConfig(tmpDir, { project_code: 'CK' });
    gitCommit(tmpDir, 'fixture: emoji-marker status bullets');

    const json = parseJson(runUpgrade(tmpDir, '--apply'));
    assert.equal(json.success, true, `apply failed: ${JSON.stringify(json)}`);
    const rm = fs.readFileSync(path.join(tmpDir, '.planning', 'ROADMAP.md'), 'utf8');

    assert.match(rm, /- ➡ \*\*\[CK\.02\] 01: Listings\*\* — MOVED TO v2\.1\. blocked on signage\./, 'arrow bullet token swapped, marker + prose preserved');
    assert.match(rm, /- ✓ \*\*\[CK\.02\] 05: Design\*\* — COMPLETE-as-shipped\./, 'check bullet token swapped, marker + prose preserved');
    assert.ok(!/Phase 2\.[15]/.test(rm), 'no leftover old-form Phase tokens');
  });
});

// ─── Gap #7 + #8: idempotence on canonical files + full artifact-type coverage ─
//
// #7: a file already in canonical `{token}-{plan}-{slug}` form (e.g.
// `06-06-acknowledge-endpoint-PLAN.md`) must be left alone — the prior
// isAlreadyCanonical check rejected slugs and re-stripped the phase number.
// #8: VERIFICATION / REVIEW / UI-REVIEW / EVAL-REVIEW / SECURITY / HUMAN-UAT are
// canonical GSD artifact types and must get their milestone prefix stripped.
describe('idempotence on canonical files + full artifact-type coverage (gaps #7/#8)', () => {
  let tmpDir;
  beforeEach(() => { tmpDir = createTempGitProject(); });
  afterEach(() => { cleanup(tmpDir); });

  test('--apply strips all canonical artifact types; second --apply is a no-op', () => {
    writeRoadmap(tmpDir, '# Roadmap\n\n## v2.0\n\n### Phase 2.6: Ack\n');
    writeConfig(tmpDir, { project_code: 'CK' });
    const dir = path.join(tmpDir, '.planning', 'phases', 'CK-02.06-ack');
    fs.mkdirSync(dir, { recursive: true });
    // Plan with a plan-number + slug (the idempotence trap: phase 06, plan 06)
    fs.writeFileSync(path.join(dir, '02.06-06-acknowledge-endpoint-PLAN.md'), '---\nwave: 1\n---\n# Plan\n');
    // Artifact types that were previously NOT recognized → kept old prefix
    for (const t of ['VERIFICATION', 'REVIEW', 'HUMAN-UAT', 'UI-REVIEW', 'EVAL-REVIEW', 'SECURITY']) {
      fs.writeFileSync(path.join(dir, `02.06-${t}.md`), `# ${t}\n`);
    }
    gitCommit(tmpDir, 'fixture: canonical artifact types + plan-slug file');

    const first = parseJson(runUpgrade(tmpDir, '--apply'));
    assert.equal(first.success, true, `first apply failed: ${JSON.stringify(first)}`);
    gitCommit(tmpDir, 'first migration applied');

    const newDir = path.join(tmpDir, '.planning', 'phases', 'CK.02-06-ack');
    // #7: plan-slug file keeps its plan number (phase 06, plan 06)
    assert.ok(fs.existsSync(path.join(newDir, '06-06-acknowledge-endpoint-PLAN.md')),
      '02.06-06-…-PLAN.md → 06-06-acknowledge-endpoint-PLAN.md (plan number preserved)');
    // #8: every canonical type stripped of milestone prefix
    for (const t of ['VERIFICATION', 'REVIEW', 'HUMAN-UAT', 'UI-REVIEW', 'EVAL-REVIEW', 'SECURITY']) {
      assert.ok(fs.existsSync(path.join(newDir, `06-${t}.md`)), `02.06-${t}.md → 06-${t}.md`);
      assert.ok(!fs.existsSync(path.join(newDir, `02.06-${t}.md`)), `stale 02.06-${t}.md must be gone`);
    }

    // #7: second --apply must be a no-op (idempotent)
    const second = parseJson(runUpgrade(tmpDir, '--apply'));
    assert.equal(second.success, true, `second apply failed: ${JSON.stringify(second)}`);
    assert.equal(second.alreadyMigrated, true,
      `second --apply must be no-op; got: ${JSON.stringify(second)}`);
  });

  test('--apply normalizes UNPADDED file prefixes to the padded canonical token (gap #9)', () => {
    // Dir `CK-03.1` migrates to `CK.03-01` (phase padded), but its files carry the
    // unpadded `03.1-` prefix. After milestone-strip the remainder `1` must match
    // the padded canonical token `01` (pad-tolerant), else the file keeps old-form.
    writeRoadmap(tmpDir, '# Roadmap\n\n## v3.0\n\n### Phase 3.1: Editorial\n');
    writeConfig(tmpDir, { project_code: 'CK' });
    const dir = path.join(tmpDir, '.planning', 'phases', 'CK-03.1-editorial');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, '03.1-CONTEXT.md'), '# Context\n');
    fs.writeFileSync(path.join(dir, '03.1-PATTERNS.md'), '# Patterns\n');
    gitCommit(tmpDir, 'fixture: unpadded subphase dir + files');

    const json = parseJson(runUpgrade(tmpDir, '--apply'));
    assert.equal(json.success, true, `apply failed: ${JSON.stringify(json)}`);
    const newDir = path.join(tmpDir, '.planning', 'phases', 'CK.03-01-editorial');
    assert.ok(fs.existsSync(path.join(newDir, '01-CONTEXT.md')), '03.1-CONTEXT.md → 01-CONTEXT.md');
    assert.ok(fs.existsSync(path.join(newDir, '01-PATTERNS.md')), '03.1-PATTERNS.md → 01-PATTERNS.md');
    assert.ok(!fs.existsSync(path.join(newDir, '03.1-CONTEXT.md')), 'stale 03.1-CONTEXT.md must be gone');
  });
});

// ─── Install-level default convention (auto-prompt enabler) ──────────────────
//
// A gsd INSTALL can declare bracket as the expected convention via
// GSD_DEFAULT_PHASE_ID_CONVENTION, so the drift gate auto-prompts migration the
// first time gsd is invoked in any old-form repo — without per-repo opt-in.
// Repos that set their own `phase_id_convention` win; the env var is only a
// fallback. Test fixtures + upstream (no env var) keep opt-in behavior.
describe('install-level default convention (GSD_DEFAULT_PHASE_ID_CONVENTION)', () => {
  let tmpDir;
  const ENV_KEY = 'GSD_DEFAULT_PHASE_ID_CONVENTION';
  let savedEnv, savedHome;
  beforeEach(() => {
    tmpDir = createTempGitProject();
    savedEnv = process.env[ENV_KEY];
    savedHome = process.env.HOME;
  });
  afterEach(() => {
    if (savedEnv === undefined) delete process.env[ENV_KEY]; else process.env[ENV_KEY] = savedEnv;
    if (savedHome === undefined) delete process.env.HOME; else process.env.HOME = savedHome;
    cleanup(tmpDir);
  });

  const { detectConventionDrift, resolvePhaseIdConvention } =
    require('../get-shit-done/bin/lib/roadmap-upgrade.cjs');

  test('resolver precedence: repo config wins; else env default; else none', () => {
    // env='' = explicit "none" (also skips the ~/.gsd file) — deterministic.
    process.env[ENV_KEY] = '';
    writeConfig(tmpDir, { project_code: 'GSD' }); // no phase_id_convention
    assert.equal(resolvePhaseIdConvention(tmpDir), null, 'unset repo + env="" → null (opt-in)');

    process.env[ENV_KEY] = 'bracket';
    assert.equal(resolvePhaseIdConvention(tmpDir), 'bracket', 'unset repo + env → env default');

    writeConfig(tmpDir, { project_code: 'GSD', phase_id_convention: 'legacy' });
    assert.equal(resolvePhaseIdConvention(tmpDir), 'legacy', 'repo config wins over env default');
  });

  test('install default via ~/.gsd/defaults.json file (no env) drives the resolver', () => {
    // Isolate HOME to a temp dir so the real ~/.gsd is never touched.
    delete process.env[ENV_KEY]; // no env → file fallback path
    const fakeHome = fs.mkdtempSync(path.join(require('os').tmpdir(), 'gsd-home-'));
    process.env.HOME = fakeHome;
    writeConfig(tmpDir, { project_code: 'GSD' }); // repo unset
    assert.equal(resolvePhaseIdConvention(tmpDir), null, 'no env + no file → null');

    fs.mkdirSync(path.join(fakeHome, '.gsd'), { recursive: true });
    fs.writeFileSync(path.join(fakeHome, '.gsd', 'defaults.json'),
      JSON.stringify({ phase_id_convention: 'bracket' }));
    assert.equal(resolvePhaseIdConvention(tmpDir), 'bracket', '~/.gsd/defaults.json → install default');
    fs.rmSync(fakeHome, { recursive: true, force: true });
  });

  test('un-opted-in repo with old-form does NOT drift when no install default (opt-in preserved)', () => {
    process.env[ENV_KEY] = ''; // explicit none (skips file) — deterministic opt-in posture
    writeRoadmap(tmpDir, '# Roadmap\n\n## v2.0\n\n### Phase 2: Foo\n');
    writeConfig(tmpDir, { project_code: 'GSD' }); // no convention
    mkPhaseDir(tmpDir, 'GSD-02-foo');
    gitCommit(tmpDir, 'fixture: old-form, no opt-in, no install default');
    assert.equal(detectConventionDrift(tmpDir).drifted, false,
      'no install default → gate silent (D-09 opt-in preserved)');
  });

  test('install default = bracket → un-opted-in old-form repo DOES drift (auto-prompt)', () => {
    process.env[ENV_KEY] = 'bracket';
    writeRoadmap(tmpDir, '# Roadmap\n\n## v2.0\n\n### Phase 2: Foo\n');
    writeConfig(tmpDir, { project_code: 'GSD' }); // no convention — relies on install default
    mkPhaseDir(tmpDir, 'GSD-02-foo');
    gitCommit(tmpDir, 'fixture: old-form, install default bracket');
    const drift = detectConventionDrift(tmpDir);
    assert.equal(drift.drifted, true, 'install default bracket + old-form → drifted (auto-prompt)');
    assert.ok(/roadmap upgrade --convention bracket/.test(drift.command), 'prompts the migrate command');
  });

  test('install default = bracket → already-clean repo does NOT drift (no false prompt)', () => {
    process.env[ENV_KEY] = 'bracket';
    writeRoadmap(tmpDir, '# Roadmap\n\n## v2.0\n\n### [GSD.02] 02: Foo\n');
    writeConfig(tmpDir, { project_code: 'GSD' });
    mkPhaseDir(tmpDir, 'GSD.02-02-foo');
    gitCommit(tmpDir, 'fixture: already bracket, install default set');
    assert.equal(detectConventionDrift(tmpDir).drifted, false,
      'clean bracket repo → no drift even with install default set');
  });

  test('[integration] gate fires through gsd-tools CLI when env default is inherited', () => {
    // End-to-end: a non-opted-in old-form repo + the install default env var passed
    // to the child process → the pre-dispatch drift gate blocks a normal command.
    writeRoadmap(tmpDir, '# Roadmap\n\n## v2.0\n\n### Phase 2: Foo\n');
    writeConfig(tmpDir, { project_code: 'GSD' }); // NO phase_id_convention — relies on install default
    mkPhaseDir(tmpDir, 'GSD-02-foo');
    gitCommit(tmpDir, 'fixture: old-form, env-default drives the gate');

    // Without the env default → not blocked (opt-in posture).
    const baseline = runGsdTools(['state', 'json'], tmpDir);
    assert.ok(baseline.success, `no install default → command should run; got: ${baseline.error}`);

    // With the install default inherited → gate blocks + prints the recovery command.
    const gated = runGsdTools(['state', 'json'], tmpDir, { GSD_DEFAULT_PHASE_ID_CONVENTION: 'bracket' });
    assert.equal(gated.success, false, 'install default bracket → gate must block on drifted repo');
    const combined = (gated.output || '') + (gated.error || '');
    assert.ok(
      combined.includes('gsd-tools roadmap upgrade --convention bracket'),
      `gate output must prompt the migrate command, got: ${combined}`
    );
  });
});

// ─── Finding #1: project_code inference (design-desk: config project_code unset) ──
//
// When `.planning/config.json` has no `project_code`, the migrator previously
// emitted brackets with an EMPTY project segment (`### 02: Foo`, dir `02-foo`),
// silently dropping the `[DD.01]` identity. For a zero-touch repo-open migration
// the migrator must INFER project_code via a prefix-first cascade:
//   1. existing phase-dir prefix (`DD-01-…` or `DD.01-…`)  → strongest signal
//   2. initials of the repo dir name (`design-desk` → DD)
//   3. git remote slug initials
//   4. else null → caller prompts
// The resolved code is written back to config.json so it persists.
describe('roadmap upgrade — project_code inference (finding #1)', () => {
  const {
    deriveCodeFromDirPrefix,
    deriveCodeFromRepoName,
    deriveCodeFromGitRemote,
  } = require('../get-shit-done/bin/lib/roadmap-upgrade.cjs');

  describe('deriveCodeFromDirPrefix (pure)', () => {
    test('picks an uppercase prefix from a D-20 one-hyphen dir', () => {
      assert.equal(deriveCodeFromDirPrefix(['01-foo', 'DD-01-bar']), 'DD');
    });
    test('picks an uppercase prefix from a bracket dot-form dir', () => {
      assert.equal(deriveCodeFromDirPrefix(['CK.02-01-foo']), 'CK');
    });
    test('returns the most common prefix when several disagree', () => {
      assert.equal(deriveCodeFromDirPrefix(['DD-01-a', 'DD-02-b', 'XX-03-c']), 'DD');
    });
    test('returns empty when no dir carries an uppercase prefix', () => {
      assert.equal(deriveCodeFromDirPrefix(['01-foo', '02-bar']), '');
    });
  });

  describe('deriveCodeFromRepoName (pure)', () => {
    test('multi-word repo → initials, uppercased', () => {
      assert.equal(deriveCodeFromRepoName('design-desk'), 'DD');
      assert.equal(deriveCodeFromRepoName('get-shit-done'), 'GSD');
      assert.equal(deriveCodeFromRepoName('uc-planner'), 'UP');
    });
    test('single-word repo → first chars uppercased (best-effort fallback)', () => {
      assert.equal(deriveCodeFromRepoName('carekit'), 'CARE');
    });
    test('strips a trailing tmp-style hex suffix before deriving', () => {
      // createTempGitProject('design-desk-') yields design-desk-AbC123; the random
      // suffix must not pollute the derived code.
      assert.equal(deriveCodeFromRepoName('design-desk-AbC123'), 'DD');
    });
  });

  describe('deriveCodeFromGitRemote (reads git)', () => {
    test('returns empty for a repo with no remote', () => {
      const tmpDir = createTempGitProject();
      try {
        assert.equal(deriveCodeFromGitRemote(tmpDir), '');
      } finally {
        cleanup(tmpDir);
      }
    });
  });

  describe('end-to-end: prefix-first inference + write-back', () => {
    let tmpDir;
    beforeEach(() => { tmpDir = createTempGitProject(); });
    afterEach(() => { cleanup(tmpDir); });

    test('config has no project_code → infers from existing dir prefix, emits bracket, persists to config', () => {
      // Half-migrated repo: one dir already bracketed (the prefix signal), one legacy
      // dir still to migrate, and a config that lost its project_code.
      writeRoadmap(tmpDir, '# Roadmap\n\n## v1.0\n\n### Phase 2: Foo\n');
      writeConfig(tmpDir, {}); // NO project_code
      mkPhaseDir(tmpDir, 'DD.01-09-seed');   // already-bracket → prefix signal 'DD', skipped
      mkPhaseDir(tmpDir, '02-foo');          // legacy bare-integer → to migrate
      gitCommit(tmpDir, 'fixture: half-migrated, project_code lost');

      const result = runUpgrade(tmpDir, '--apply');
      assert.ok(result.success, `gsd-tools failed: ${result.error || result.output}`);
      const json = parseJson(result);
      assert.equal(json.success, true);

      // Inferred project_code is persisted to config.json.
      const cfg = JSON.parse(fs.readFileSync(path.join(tmpDir, '.planning', 'config.json'), 'utf8'));
      assert.equal(cfg.project_code, 'DD', 'inferred project_code must be written back to config');

      // Legacy dir migrated WITH the inferred bracket (milestone 01 from `## v1.0`, phase 02).
      assert.ok(
        fs.existsSync(path.join(tmpDir, '.planning', 'phases', 'DD.01-02-foo')),
        '02-foo → DD.01-02-foo (project inferred, not dropped)'
      );

      // ROADMAP heading carries the inferred bracket — NOT the empty-project form `### 02: Foo`.
      const roadmap = fs.readFileSync(path.join(tmpDir, '.planning', 'ROADMAP.md'), 'utf8');
      assert.match(roadmap, /### \[DD\.01\] 02: Foo/);
      assert.doesNotMatch(roadmap, /### 02: Foo/, 'must not emit an empty-project heading');
    });
  });
});

// ─── Finding #2: duplicate half-migrated dir collisions (design-desk) ─────────
//
// A prior partial migration can leave BOTH a bare `NN-slug` dir AND a prefixed
// `XX-NN-slug` twin — and both schedule a rename to the SAME canonical
// `XX.MM-NN-slug` target, which collides on apply. Policy (Brandon): pick the
// most-canonical dir as SURVIVOR (bracket > hyphen-prefixed > bare); if every
// other twin is a strict content-subset of the survivor, COLLAPSE (survivor
// renames to target, subset twins are dropped). If any twin has a unique or
// byte-differing file, REFUSE with an actionable error — never clobber data.
describe('roadmap upgrade — duplicate dir collisions (finding #2)', () => {
  let tmpDir;
  beforeEach(() => { tmpDir = createTempGitProject(); });
  afterEach(() => { cleanup(tmpDir); });

  // Write a phase dir with explicit { filename: content } files (bypasses the
  // single-placeholder mkPhaseDir helper so we can craft subset/superset pairs).
  function mkPhaseDirWithFiles(dirName, files) {
    const dir = path.join(tmpDir, '.planning', 'phases', dirName);
    fs.mkdirSync(dir, { recursive: true });
    for (const [name, content] of Object.entries(files)) {
      fs.writeFileSync(path.join(dir, name), content);
    }
    return dir;
  }
  const phasePath = (name) => path.join(tmpDir, '.planning', 'phases', name);

  test('collapse: bare subset twin dropped, prefixed superset survives to canonical target', () => {
    writeRoadmap(tmpDir, '# Roadmap\n\n## v1.0\n\n### Phase 1: Foo\n');
    writeConfig(tmpDir, { project_code: 'DD' });
    // bare twin = strict subset; prefixed twin = canonical + superset (extra file)
    mkPhaseDirWithFiles('01-foo', { 'shared.md': 'X' });
    mkPhaseDirWithFiles('DD-01-foo', { 'shared.md': 'X', 'extra.md': 'Y' });
    gitCommit(tmpDir, 'fixture: half-migrated dup pair (subset)');

    const result = runUpgrade(tmpDir, '--apply');
    assert.ok(result.success, `gsd-tools failed: ${result.error || result.output}`);
    const json = parseJson(result);
    assert.equal(json.success, true);
    assert.ok((json.dirsCollapsed || 0) >= 1, `expected >=1 collapse, got ${json.dirsCollapsed}`);

    // Survivor (DD-01-foo, superset) lands at the canonical target WITH all its files.
    assert.ok(fs.existsSync(phasePath('DD.01-01-foo')), 'survivor renamed to DD.01-01-foo');
    assert.ok(fs.existsSync(path.join(phasePath('DD.01-01-foo'), 'shared.md')), 'shared.md preserved');
    assert.ok(fs.existsSync(path.join(phasePath('DD.01-01-foo'), 'extra.md')), 'superset extra.md preserved');
    // Both source dirs are gone (no leftover bare twin).
    assert.ok(!fs.existsSync(phasePath('01-foo')), 'bare subset twin removed');
    assert.ok(!fs.existsSync(phasePath('DD-01-foo')), 'prefixed source consumed by rename');
  });

  test('refuse: non-survivor twin has a UNIQUE file → error, filesystem untouched', () => {
    writeRoadmap(tmpDir, '# Roadmap\n\n## v1.0\n\n### Phase 1: Foo\n');
    writeConfig(tmpDir, { project_code: 'DD' });
    mkPhaseDirWithFiles('01-foo', { 'shared.md': 'X', 'only-in-bare.md': 'Z' }); // unique file
    mkPhaseDirWithFiles('DD-01-foo', { 'shared.md': 'X', 'extra.md': 'Y' });
    gitCommit(tmpDir, 'fixture: divergent dup pair (unique file in non-survivor)');

    const result = runUpgrade(tmpDir, '--apply');
    const json = parseJson(result);
    assert.equal(json.success, false, 'divergent collision must refuse');
    const msg = (json.error || '') + JSON.stringify(json.collisions || []);
    assert.match(msg, /only-in-bare\.md/, 'error must name the divergent file');

    // Nothing applied: both sources still present, no canonical target created.
    assert.ok(fs.existsSync(phasePath('01-foo')), '01-foo untouched');
    assert.ok(fs.existsSync(phasePath('DD-01-foo')), 'DD-01-foo untouched');
    assert.ok(!fs.existsSync(phasePath('DD.01-01-foo')), 'no partial migration target');
  });

  test('refuse: same filename with DIFFERENT bytes → error, filesystem untouched', () => {
    writeRoadmap(tmpDir, '# Roadmap\n\n## v1.0\n\n### Phase 1: Foo\n');
    writeConfig(tmpDir, { project_code: 'DD' });
    mkPhaseDirWithFiles('01-foo', { 'shared.md': 'BARE-VERSION' });
    mkPhaseDirWithFiles('DD-01-foo', { 'shared.md': 'PREFIXED-VERSION', 'extra.md': 'Y' });
    gitCommit(tmpDir, 'fixture: dup pair with byte-divergent shared file');

    const result = runUpgrade(tmpDir, '--apply');
    const json = parseJson(result);
    assert.equal(json.success, false, 'byte-divergent shared file must refuse');
    const msg = (json.error || '') + JSON.stringify(json.collisions || []);
    assert.match(msg, /shared\.md/, 'error must name the conflicting file');
    assert.ok(fs.existsSync(phasePath('01-foo')) && fs.existsSync(phasePath('DD-01-foo')), 'sources untouched');
    assert.ok(!fs.existsSync(phasePath('DD.01-01-foo')), 'no partial migration target');
  });

  test('rollback: a fault after the twin is staged restores the dropped subset twin', () => {
    writeRoadmap(tmpDir, '# Roadmap\n\n## v1.0\n\n### Phase 1: Foo\n');
    writeConfig(tmpDir, { project_code: 'DD' });
    mkPhaseDirWithFiles('01-foo', { 'shared.md': 'X' });                       // subset twin (staged out)
    mkPhaseDirWithFiles('DD-01-foo', { 'shared.md': 'X', 'extra.md': 'Y' });   // survivor
    // Inject fault: a FILE squatting at the survivor's rename target makes the
    // dir rename throw AFTER the twin has been staged aside — exercising the
    // stagedRemovals restoration path in rollbackContent.
    fs.writeFileSync(phasePath('DD.01-01-foo'), 'squatter');
    gitCommit(tmpDir, 'fixture: rollback bait at survivor target');

    const result = runUpgrade(tmpDir, '--apply');
    const json = parseJson(result);
    assert.equal(json.success, false, 'rename collision must fail the apply');

    // The staged subset twin is restored to its original location.
    assert.ok(fs.existsSync(phasePath('01-foo')), 'staged twin 01-foo restored after rollback');
    assert.ok(fs.existsSync(path.join(phasePath('01-foo'), 'shared.md')), 'twin contents intact');
    assert.ok(fs.existsSync(phasePath('DD-01-foo')), 'survivor source restored after rollback');
  });
});

// ─── Finding #3: sentinel-range phase dirs (0.x pre-work, 999.x backlog) ──────
//
// GSD reserves phase top-integers 0 and 999 as sentinels (0.x = urgent pre-work
// inserted before Phase 1; 999.x = backlog). The migrator previously DROPPED
// them entirely (migrateRoadmapPhaseId returned null), leaving e.g. TCCC's
// `00.1-blake-server-…` dir as a convention orphan. Decision (Brandon): migrate
// sentinels into the FULL bracket convention with the milestone attached
// (section, else default 01), keeping the sentinel token as the phase token:
//   `00.1-slug`  → `TCCC.01-00.1-slug`   heading `[TCCC.01] 00.1: …`
// The token stays `00.1` so isSentinelPhaseId still flags it as pre-work, and
// the dir now follows the convention (LLM/tooling-legible).
describe('roadmap upgrade — sentinel-range phase dirs (finding #3)', () => {
  let tmpDir;
  beforeEach(() => { tmpDir = createTempGitProject(); });
  afterEach(() => { cleanup(tmpDir); });

  function mkPhaseDirWithFiles(dirName, files) {
    const dir = path.join(tmpDir, '.planning', 'phases', dirName);
    fs.mkdirSync(dir, { recursive: true });
    for (const [name, content] of Object.entries(files)) {
      fs.writeFileSync(path.join(dir, name), content);
    }
    return dir;
  }
  const phasePath = (name) => path.join(tmpDir, '.planning', 'phases', name);

  test('0.x pre-work: migrates to [PROJECT.01] token, milestone attached, token preserved', () => {
    // TCCC shape: no `## vN.M` section → milestone defaults to 01.
    writeRoadmap(tmpDir, '# Roadmap\n\n## Phases\n\n### Phase 0.1: Blake Server Access\n\n### Phase 1: Signage\n');
    writeConfig(tmpDir, { project_code: 'TCCC' });
    // Internal files already carry the canonical token prefix (00.1-…) — must be preserved, not corrupted.
    mkPhaseDirWithFiles('00.1-blake-server-access', { '00.1-01-PLAN.md': 'plan', '00.1-CONTEXT.md': 'ctx' });
    gitCommit(tmpDir, 'fixture: 0.x sentinel pre-work dir');

    const result = runUpgrade(tmpDir, '--apply');
    assert.ok(result.success, `gsd-tools failed: ${result.error || result.output}`);
    assert.equal(parseJson(result).success, true);

    // Dir now follows the full convention, milestone 01, sentinel token intact.
    assert.ok(fs.existsSync(phasePath('TCCC.01-00.1-blake-server-access')), '00.1 dir → TCCC.01-00.1-… (milestone attached, token kept)');
    assert.ok(!fs.existsSync(phasePath('00.1-blake-server-access')), 'bare sentinel dir gone');
    // Internal files preserved verbatim (already canonical token form).
    assert.ok(fs.existsSync(path.join(phasePath('TCCC.01-00.1-blake-server-access'), '00.1-01-PLAN.md')), 'plan file preserved');
    assert.ok(fs.existsSync(path.join(phasePath('TCCC.01-00.1-blake-server-access'), '00.1-CONTEXT.md')), 'context file preserved');

    // ROADMAP heading rewritten to bracket form WITH the sentinel token.
    const roadmap = fs.readFileSync(path.join(tmpDir, '.planning', 'ROADMAP.md'), 'utf8');
    assert.match(roadmap, /### \[TCCC\.01\] 00\.1: Blake Server Access/);
    // The sentinel token still parses as a sentinel (pre-work detection survives).
    const { parsePhaseDirName, isSentinelPhaseId } = require('../get-shit-done/bin/lib/roadmap-upgrade.cjs');
    const sentinelHelper = require('../get-shit-done/bin/lib/helpers.generated.cjs').isSentinelPhaseId;
    const parsed = parsePhaseDirName('TCCC.01-00.1-blake-server-access');
    assert.equal(sentinelHelper(parsed.phaseToken), true, 'migrated token still detected as sentinel');
  });

  test('idempotent: re-running on a migrated sentinel dir is a no-op', () => {
    writeRoadmap(tmpDir, '# Roadmap\n\n## Phases\n\n### [TCCC.01] 00.1: Blake Server Access\n');
    writeConfig(tmpDir, { project_code: 'TCCC', phase_id_convention: 'bracket' });
    mkPhaseDirWithFiles('TCCC.01-00.1-blake-server-access', { '00.1-01-PLAN.md': 'plan' });
    gitCommit(tmpDir, 'fixture: already-migrated sentinel');

    const result = runUpgrade(tmpDir, '--apply');
    assert.ok(result.success, `gsd-tools failed: ${result.error || result.output}`);
    const json = parseJson(result);
    assert.equal(json.alreadyMigrated, true, 're-run on migrated sentinel must be a no-op');
    assert.ok(fs.existsSync(phasePath('TCCC.01-00.1-blake-server-access')), 'dir unchanged');
  });

  test('999.x backlog under a section: milestone derives from the section, token preserved', () => {
    writeRoadmap(tmpDir, '# Roadmap\n\n## v2.0\n\n### Phase 999.1: Backlog Item\n');
    writeConfig(tmpDir, { project_code: 'CK' });
    mkPhaseDirWithFiles('999.1-backlog-item', { '999.1-01-PLAN.md': 'plan' });
    gitCommit(tmpDir, 'fixture: 999.x sentinel backlog dir under v2.0');

    const result = runUpgrade(tmpDir, '--apply');
    assert.ok(result.success, `gsd-tools failed: ${result.error || result.output}`);
    assert.equal(parseJson(result).success, true);

    // Section `## v2.0` → milestone 02; sentinel token 999.1 preserved.
    assert.ok(fs.existsSync(phasePath('CK.02-999.1-backlog-item')), '999.1 dir → CK.02-999.1-… (section milestone, token kept)');
    assert.ok(!fs.existsSync(phasePath('999.1-backlog-item')), 'bare sentinel backlog dir gone');
    const roadmap = fs.readFileSync(path.join(tmpDir, '.planning', 'ROADMAP.md'), 'utf8');
    assert.match(roadmap, /### \[CK\.02\] 999\.1: Backlog Item/);
  });
});
