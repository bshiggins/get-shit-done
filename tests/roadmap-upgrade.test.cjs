/**
 * GSD Tools Tests — roadmap upgrade migration tool
 *
 * Covers GSD-02.01-06 (D-10/D-11/D-12/D-13):
 *   1. happy path:        --apply renames dirs, rewrites headings + refs, sets config flag
 *   2. idempotent:        re-running on already-migrated project is a no-op
 *   3. dirty-tree:        --apply on uncommitted changes refuses; FS unchanged
 *   4. rollback:          mid-migration fault triggers atomic rollback via HEAD-sha sentinel
 *   5. dry-run default:   no `--apply` returns preview JSON; FS unchanged
 *   6. sentinel skipped:  `Phase 999.1` entries (D-07 sentinel ranges) are not renamed
 *   7. path traversal:    guard rejects phase IDs containing `..`, `/`, `\\`, etc.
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
  return runGsdTools(['roadmap', 'upgrade', '--convention', 'milestone-prefixed', ...flags], tmpDir);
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

describe('roadmap upgrade --convention milestone-prefixed', () => {
  let tmpDir;
  beforeEach(() => { tmpDir = createTempGitProject(); });
  afterEach(() => { cleanup(tmpDir); });

  test('happy path: --apply renames dirs, rewrites heading, sets config flag', () => {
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
    assert.equal(json.convention, 'milestone-prefixed');

    // Verify FS state
    // D-20: one-hyphen-then-dots — dir uses one hyphen after milestone integer
    assert.ok(fs.existsSync(path.join(tmpDir, '.planning', 'phases', 'GSD-02-01-foo')), 'GSD-02-foo should be renamed to GSD-02-01-foo (one-hyphen form)');
    assert.ok(fs.existsSync(path.join(tmpDir, '.planning', 'phases', 'GSD-03-01-bar')), 'GSD-03-bar should be renamed to GSD-03-01-bar (one-hyphen form)');
    assert.ok(!fs.existsSync(path.join(tmpDir, '.planning', 'phases', 'GSD-02-foo')), 'old GSD-02-foo should be gone');

    // ROADMAP heading rewritten (D-20: one-hyphen separator; D-06: unpadded sub-index in ROADMAP)
    const roadmap = fs.readFileSync(path.join(tmpDir, '.planning', 'ROADMAP.md'), 'utf8');
    assert.match(roadmap, /### Phase 2-1:/);
    assert.match(roadmap, /### Phase 3-1:/);

    // Config flag set
    const cfg = JSON.parse(fs.readFileSync(path.join(tmpDir, '.planning', 'config.json'), 'utf8'));
    assert.equal(cfg.phase_id_convention, 'milestone-prefixed');
  });

  test('idempotent: re-run on already-migrated project returns alreadyMigrated: true', () => {
    // D-20: already-migrated uses one-hyphen form
    writeRoadmap(tmpDir, '# Roadmap\n\n### Phase 2-1: Foo\n');
    writeConfig(tmpDir, { project_code: 'GSD', phase_id_convention: 'milestone-prefixed' });
    mkPhaseDir(tmpDir, 'GSD-02-01-foo');
    gitCommit(tmpDir, 'fixture: already migrated');

    const result = runUpgrade(tmpDir, '--apply');
    assert.ok(result.success, `gsd-tools failed: ${result.error || result.output}`);
    const json = parseJson(result);
    assert.equal(json.success, true);
    assert.equal(json.alreadyMigrated, true);

    // Config flag unchanged
    const cfg = JSON.parse(fs.readFileSync(path.join(tmpDir, '.planning', 'config.json'), 'utf8'));
    assert.equal(cfg.phase_id_convention, 'milestone-prefixed');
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
    assert.notEqual(cfg.phase_id_convention, 'milestone-prefixed');
  });

  test('rollback: mid-migration fault triggers atomic rollback to pre-migration state', () => {
    // Inject fault: pre-create the rename target dir `GSD-03-01-bar` alongside
    // the legacy `GSD-03-bar` source. The migration plans renames for both
    // Phase 2 and Phase 3; the second (`git mv GSD-03-bar GSD-03-01-bar`) fails
    // because the destination already exists. The catch-block rolls back via
    // `git reset --hard <sentinel>`, restoring the first (already-completed)
    // rename of GSD-02-foo too. End state: pre-migration baseline.
    // D-20: collision target is now the one-hyphen form `GSD-03-01-bar`.
    writeRoadmap(tmpDir,
      '# Roadmap\n\n### Phase 2: Foo\n\n### Phase 3: Bar\n'
    );
    writeConfig(tmpDir, { project_code: 'GSD' });
    mkPhaseDir(tmpDir, 'GSD-02-foo');
    mkPhaseDir(tmpDir, 'GSD-03-bar');
    // Collision target — a file (not a dir) at the rename destination. Git's
    // `git mv source-dir dest-dir` will move source INTO dest if dest is a dir
    // (surprising but documented), so we use a FILE at the dest path. `git mv
    // source-dir dest-file` fails because the destination is a file, not a
    // directory.
    // D-20: collision target uses the one-hyphen form (not the old dot form).
    fs.writeFileSync(path.join(tmpDir, '.planning', 'phases', 'GSD-03-01-bar'), 'collision sentinel');
    gitCommit(tmpDir, 'fixture: rollback bait (file at rename destination)');

    // Capture pre-migration ROADMAP + dir set for rollback verification
    const roadmapBefore = fs.readFileSync(path.join(tmpDir, '.planning', 'ROADMAP.md'), 'utf8');

    const result = runUpgrade(tmpDir, '--apply');
    const json = parseJson(result);
    assert.equal(json.success, false, `expected success=false, got: ${JSON.stringify(json)}`);
    assert.ok(json.rolledBackTo, `expected rolledBackTo in payload, got ${JSON.stringify(json)}`);

    // FS rolled back: both legacy dirs restored, no .01-foo dir, config flag unset,
    // ROADMAP content matches baseline.
    assert.ok(fs.existsSync(path.join(tmpDir, '.planning', 'phases', 'GSD-02-foo')), 'rollback should restore GSD-02-foo');
    assert.ok(fs.existsSync(path.join(tmpDir, '.planning', 'phases', 'GSD-03-bar')), 'rollback should restore GSD-03-bar');
    const roadmapAfter = fs.readFileSync(path.join(tmpDir, '.planning', 'ROADMAP.md'), 'utf8');
    assert.equal(roadmapAfter, roadmapBefore, 'ROADMAP.md should be restored to pre-migration content');
    const cfg = JSON.parse(fs.readFileSync(path.join(tmpDir, '.planning', 'config.json'), 'utf8'));
    assert.notEqual(cfg.phase_id_convention, 'milestone-prefixed');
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
    // D-20: target one-hyphen form (not dot form)
    assert.ok(!fs.existsSync(path.join(tmpDir, '.planning', 'phases', 'GSD-02-01-foo')));
    const cfg = JSON.parse(fs.readFileSync(path.join(tmpDir, '.planning', 'config.json'), 'utf8'));
    assert.notEqual(cfg.phase_id_convention, 'milestone-prefixed');
  });

  test('sentinel skipped: Phase 999.1 backlog entries are not renamed (D-07)', () => {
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

    // D-20: non-sentinel renamed to one-hyphen form; sentinel left alone
    assert.ok(fs.existsSync(path.join(tmpDir, '.planning', 'phases', 'GSD-02-01-foo')), 'non-sentinel should migrate to GSD-02-01-foo (one-hyphen form)');
    assert.ok(fs.existsSync(path.join(tmpDir, '.planning', 'phases', 'GSD-999.1-backlog')), 'sentinel phase dir should NOT be renamed');

    // ROADMAP heading for sentinel unchanged; non-sentinel gets hyphen form
    const roadmap = fs.readFileSync(path.join(tmpDir, '.planning', 'ROADMAP.md'), 'utf8');
    assert.match(roadmap, /### Phase 999\.1: Backlog/);
    assert.match(roadmap, /### Phase 2-1: Foo/);
  });

  test('[D-20] deep-decomp: Phase 2.4.3 migrates to Phase 2-04.03 (one hyphen + dot)', () => {
    // The critical deep-decomp test per plan acceptance criteria.
    // The output ROADMAP heading must use hyphen for FIRST sep only.
    // Deep dir migrates: CK-02.4.3-x → CK-02-04.03-x (one hyphen).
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

    // Deep dir renamed to one-hyphen-then-dot form (NOT 02-04-03)
    const deepDir = path.join(tmpDir, '.planning', 'phases', 'TEST-02-04.03-deep');
    assert.ok(fs.existsSync(deepDir), `expected TEST-02-04.03-deep (one hyphen), but not found`);
    assert.ok(!fs.existsSync(path.join(tmpDir, '.planning', 'phases', 'TEST-02-04-03-deep')), 'must NOT produce double-hyphen TEST-02-04-03-deep');

    // ROADMAP heading uses one-hyphen-unpadded form (D-06 + D-20)
    const roadmap = fs.readFileSync(path.join(tmpDir, '.planning', 'ROADMAP.md'), 'utf8');
    assert.match(roadmap, /### Phase 2-04\.03: Deep/, 'ROADMAP heading must be Phase 2-04.03 (one hyphen)');
    assert.ok(!roadmap.includes('Phase 2-04-03'), 'ROADMAP must NOT contain double-hyphen Phase 2-04-03');
  });

  test('path traversal guard rejects phase IDs containing ".." / "/" / "\\"', () => {
    // Unit-test the guard function directly — a malformed phase ID can't
    // reach `git mv` through normal fixture input because the ROADMAP heading
    // regex `Phase \d+[A-Z]?(?:\.\d+)*` rejects non-numeric tokens. Test the
    // guard at its origin so the mitigation has explicit coverage (T-2.01-06-01).
    const { isValidPhaseId } = require('../get-shit-done/bin/lib/roadmap-upgrade.cjs');
    assert.equal(typeof isValidPhaseId, 'function', 'isValidPhaseId must be exported');
    // D-20: one-hyphen forms are also valid phase IDs for the guard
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
});
