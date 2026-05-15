'use strict';

/**
 * roadmap-upgrade.cjs — `gsd-tools roadmap upgrade --convention milestone-prefixed`
 *
 * Migrates a project from free-form `Phase N` IDs to milestone-prefixed `Phase N.NN`
 * IDs per GSD-02.01 (D-06/D-07/D-10/D-11/D-12/D-13).
 *
 * Surface:
 *   gsd-tools roadmap upgrade --convention milestone-prefixed             # dry-run
 *   gsd-tools roadmap upgrade --convention milestone-prefixed --apply     # apply
 *   gsd-tools roadmap upgrade --convention milestone-prefixed --dry-run   # explicit dry-run
 *
 * Atomicity transport (D-13, planner pick):
 *   HEAD-sha sentinel. Before any mutation we capture `git rev-parse HEAD`.
 *   On error we `git reset --hard <sha>` and `git clean -fd .planning/phases/`
 *   restricted to the phases subtree (where renames happen). We do NOT use
 *   `git stash push -u` because the dirty-tree guard (D-12) has already
 *   guaranteed a clean tree at this point — `stash push` would be a no-op
 *   and `stash pop` would later find no stash to pop. HEAD-sha is simpler
 *   and fully reverses the renames + edits in one `reset --hard`.
 *
 * Rollback note vs installer-migrations.cjs: that tool uses an FS-journal
 * because it operates on the user's install dir (not necessarily a git repo).
 * Migration here is git-tree-local by precondition (D-12 clean-tree guard),
 * so the git transport is sound. Documented in CONTEXT.md §D-13.
 *
 * Security:
 *   - All git invocations use `execFileSync` with array args (T-2.01-06-02).
 *   - Phase IDs validated against `/^[0-9]+([A-Z])?(?:\.[0-9]+)*$/` before any
 *     FS-path construction (T-2.01-06-01 / `isValidPhaseId`).
 */

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const {
  getMilestoneFromPhaseId,
  getPhaseDirFromPhaseId,
  isSentinelPhaseId,
} = require('./helpers.generated.cjs');
const { output } = require('./core.cjs');

// Read `.planning/config.json` raw from disk for fields that `loadConfig`
// does not surface in its return object. The CJS adapter's `loadConfig`
// exposes an explicit allow-list of keys (core.cjs ~line 453), and
// `phase_id_convention` (added in GSD-02.01-03 to the schema + defaults
// manifests) is not yet on that allow-list. Reading raw avoids coupling
// this migration tool to a `loadConfig` extension that is out-of-scope
// for Plan 06 (the loadConfig surface change belongs to a follow-up). The
// idempotence guard (D-11) needs `phase_id_convention`, so raw-read here.
function readPhaseIdConventionFromDisk(cwd) {
  const p = path.join(cwd, '.planning', 'config.json');
  if (!fs.existsSync(p)) return null;
  try {
    const obj = JSON.parse(fs.readFileSync(p, 'utf8'));
    return obj.phase_id_convention ?? null;
  } catch {
    return null;
  }
}

// ─── Constants ───────────────────────────────────────────────────────────

// T-2.01-06-01: allow-list of characters acceptable in a phase ID. Anything
// else (`..`, `/`, `\`, shell metachars, spaces) is rejected before reaching
// `git mv` or any FS-path construction.
const VALID_PHASE_ID_RE = /^[0-9]+[A-Z]?(?:\.[0-9]+)*$/;

// ROADMAP heading scanner — matches "### Phase N[.NN]: Name". Tolerates the
// `[bracket-token] ` prefix between hashes and "Phase" (D-03).
const ROADMAP_HEADING_RE = /^(#{2,4})\s*(?:\[[^\]]+\]\s*)?Phase\s+(\d+[A-Z]?(?:\.\d+)*)\s*:\s*([^\n]+)$/gm;

// Legacy ROADMAP heading: top integer with NO decimal (e.g., `Phase 2:`, not `Phase 2.1:`).
// These are the entries the migration rewrites.
const ROADMAP_LEGACY_RE = /^(\d+)([A-Z])?$/;

// Cross-ref dir-name pattern in STATE.md / PROJECT.md, e.g. `GSD-02-foo`.
// Matches a token starting with optional project_code, then phase ID, then slug.
function buildCrossRefRegex(oldDirName) {
  // Escape regex specials in the dir name. Word-boundary on both ends so we
  // don't accidentally rewrite a longer name that happens to start with this.
  const escaped = oldDirName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`\\b${escaped}\\b`, 'g');
}

// ─── Pure helpers (exported for unit tests) ──────────────────────────────

function isValidPhaseId(phaseId) {
  if (typeof phaseId !== 'string' || phaseId.length === 0) return false;
  return VALID_PHASE_ID_RE.test(phaseId);
}

// Detect if a ROADMAP phase ID needs migration. Returns the canonical
// ROADMAP-form successor (unpadded sub-index per D-06) or null if already
// migrated / sentinel / invalid.
function migrateRoadmapPhaseId(phaseId) {
  if (!isValidPhaseId(phaseId)) return null;
  if (isSentinelPhaseId(phaseId)) return null;
  const m = phaseId.match(ROADMAP_LEGACY_RE);
  if (!m) return null; // already has a decimal — already migrated
  return `${m[1]}${m[2] || ''}.1`;
}

// Extract the phase ID from a dir basename like `GSD-02-foo` or `02.01-bar`.
// Returns `{ projectCode, phaseId, slug }` or null if not a phase-dir shape.
function parsePhaseDirName(dirName) {
  const m = dirName.match(/^(?:([A-Z]{1,6})-)?(\d+[A-Z]?(?:\.\d+)*)-(.+)$/);
  if (!m) return null;
  return { projectCode: m[1] || '', phaseId: m[2], slug: m[3] };
}

// ─── Dry-run plan computation ────────────────────────────────────────────

function readRoadmap(cwd) {
  const p = path.join(cwd, '.planning', 'ROADMAP.md');
  if (!fs.existsSync(p)) return null;
  return fs.readFileSync(p, 'utf8');
}

function listPhaseDirs(cwd) {
  const phasesDir = path.join(cwd, '.planning', 'phases');
  if (!fs.existsSync(phasesDir)) return [];
  return fs.readdirSync(phasesDir, { withFileTypes: true })
    .filter(e => e.isDirectory())
    .map(e => e.name);
}

function computeMigrationPlan(cwd) {
  const roadmap = readRoadmap(cwd);
  const dirs = listPhaseDirs(cwd);
  const dirsToRename = [];
  const roadmapEdits = [];
  const crossRefRewrites = [];

  // Collect rename plan from ROADMAP headings (source of truth per D-06).
  // The heading drives the new sub-index ".1" assignment; phase dirs are
  // renamed to match.
  if (roadmap) {
    const headings = [];
    let mm;
    const re = new RegExp(ROADMAP_HEADING_RE.source, ROADMAP_HEADING_RE.flags);
    while ((mm = re.exec(roadmap)) !== null) {
      headings.push({ hashes: mm[1], phaseId: mm[2], name: mm[3].trim() });
    }

    for (const h of headings) {
      const newPhaseId = migrateRoadmapPhaseId(h.phaseId);
      if (newPhaseId === null) continue;
      roadmapEdits.push({
        oldHeading: `${h.hashes} Phase ${h.phaseId}: ${h.name}`,
        newHeading: `${h.hashes} Phase ${newPhaseId}: ${h.name}`,
        oldPhaseId: h.phaseId,
        newPhaseId,
      });
    }
  }

  // Map each rename target to matching dirs on disk.
  // A dir is in-scope when its phase-ID portion exactly matches the legacy
  // ROADMAP id (e.g., ROADMAP says `Phase 2: Foo` and dir is `GSD-02-foo`).
  for (const edit of roadmapEdits) {
    for (const dirName of dirs) {
      const parsed = parsePhaseDirName(dirName);
      if (!parsed) continue;
      // Normalize for compare: strip leading zeros from the integer portion.
      const dirTopInt = parsed.phaseId.match(/^0*(\d+)/);
      const editTopInt = edit.oldPhaseId.match(/^(\d+)/);
      // Only migrate dirs whose phaseId has NO decimal (legacy form)
      if (!dirTopInt || !editTopInt) continue;
      if (parsed.phaseId.includes('.')) continue;
      if (dirTopInt[1] !== editTopInt[1]) continue;

      // Build new dir name. Reuse the heading's name for slug fidelity, but
      // honor the existing slug to avoid renaming filesystem identity.
      // Pattern: `${projectCode}-${paddedNewId}-${existingSlug}`.
      const padded = String(editTopInt[1]).padStart(2, '0') + '.01';
      const prefix = parsed.projectCode ? `${parsed.projectCode}-` : '';
      const newDirName = `${prefix}${padded}-${parsed.slug}`;

      if (dirName === newDirName) continue; // already migrated
      dirsToRename.push({ from: dirName, to: newDirName });

      // Schedule cross-ref rewrites in STATE.md / PROJECT.md.
      for (const refFile of ['STATE.md', 'PROJECT.md']) {
        const refPath = path.join(cwd, '.planning', refFile);
        if (!fs.existsSync(refPath)) continue;
        const content = fs.readFileSync(refPath, 'utf8');
        if (content.includes(dirName)) {
          crossRefRewrites.push({ file: refFile, oldRef: dirName, newRef: newDirName });
        }
      }
    }
  }

  return { dirsToRename, roadmapEdits, crossRefRewrites };
}

// ─── Apply phase: mutation primitives ────────────────────────────────────

function writeRoadmapEdits(cwd, edits) {
  if (edits.length === 0) return;
  const p = path.join(cwd, '.planning', 'ROADMAP.md');
  let content = fs.readFileSync(p, 'utf8');
  for (const e of edits) {
    // Replace exact heading line (preserve other matches on different lines).
    content = content.replace(e.oldHeading, e.newHeading);
  }
  fs.writeFileSync(p, content);
}

function writeCrossRefRewrites(cwd, rewrites) {
  // Group by file then apply all replacements per file once.
  const byFile = new Map();
  for (const r of rewrites) {
    if (!byFile.has(r.file)) byFile.set(r.file, []);
    byFile.get(r.file).push(r);
  }
  for (const [file, rs] of byFile.entries()) {
    const p = path.join(cwd, '.planning', file);
    let content = fs.readFileSync(p, 'utf8');
    for (const r of rs) {
      content = content.replace(buildCrossRefRegex(r.oldRef), r.newRef);
    }
    fs.writeFileSync(p, content);
  }
}

function writeConfigFlag(cwd, key, value) {
  const p = path.join(cwd, '.planning', 'config.json');
  let obj = {};
  if (fs.existsSync(p)) {
    try { obj = JSON.parse(fs.readFileSync(p, 'utf8')); } catch { obj = {}; }
  }
  obj[key] = value;
  fs.writeFileSync(p, JSON.stringify(obj, null, 2) + '\n');
}

// ─── Git transport primitives ────────────────────────────────────────────

function checkDirtyTree(cwd) {
  const out = execFileSync('git', ['status', '--porcelain'], { cwd, encoding: 'utf8' });
  return out.trim().length > 0;
}

function createSentinel(cwd) {
  // HEAD-sha sentinel — see file header for rationale.
  const sha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd, encoding: 'utf8' }).trim();
  return sha;
}

function rollback(cwd, sentinelSha) {
  // `git reset --hard <sha>` reverts tracked-file changes (renames + edits).
  // It does NOT remove new untracked files, but our migration only mutates
  // tracked files (rename, ROADMAP edit, cross-ref edit, config edit on a
  // tracked config.json fixture). `git clean` is intentionally not invoked
  // — the worktree-path-safety guidance prohibits `git clean` in worktrees,
  // and the dirty-tree precondition guarantees no extraneous untracked
  // state at sentinel time.
  try {
    execFileSync('git', ['reset', '--hard', sentinelSha], { cwd, encoding: 'utf8' });
    return true;
  } catch {
    return false;
  }
}

function cleanupSentinel(_cwd, _sentinelSha) {
  // HEAD-sha sentinel has no lingering artifact to clean up — the sha is
  // just a string we stop referencing. (If we'd used a transient commit
  // or stash, this would `git reset` past it or drop the stash.)
}

// ─── apply pipeline ──────────────────────────────────────────────────────

function applyMigration(cwd, plan) {
  // T-2.01-06-01 — re-validate every phase ID at the mutation boundary
  // even though `computeMigrationPlan` already filters. Defense in depth.
  for (const r of plan.dirsToRename) {
    const parsed = parsePhaseDirName(r.from);
    if (!parsed || !isValidPhaseId(parsed.phaseId)) {
      throw new Error(`phase ID contains invalid characters: ${r.from}`);
    }
    const parsedTo = parsePhaseDirName(r.to);
    if (!parsedTo || !isValidPhaseId(parsedTo.phaseId)) {
      throw new Error(`phase ID contains invalid characters: ${r.to}`);
    }
  }

  const phasesDir = path.join(cwd, '.planning', 'phases');
  for (const r of plan.dirsToRename) {
    const src = path.join(phasesDir, r.from);
    const dst = path.join(phasesDir, r.to);
    // .planning/ is gitignored in some projects (HQ-side) but is tracked in
    // the fixture-temp projects used by the migration tool. `git mv` will
    // fail loudly on a missing source — that's the rollback test's hook.
    execFileSync('git', ['mv', src, dst], { cwd, encoding: 'utf8' });
  }

  writeRoadmapEdits(cwd, plan.roadmapEdits);
  writeCrossRefRewrites(cwd, plan.crossRefRewrites);
  writeConfigFlag(cwd, 'phase_id_convention', 'milestone-prefixed');

  // Stage all mutations so a subsequent `git reset --hard <sentinel>` reverts
  // them cleanly. (Edits to tracked files revert via reset regardless of
  // staging; renames need an `add -A` to be visible in the index.)
  execFileSync('git', ['add', '-A'], { cwd, encoding: 'utf8' });
}

// ─── Entry point ─────────────────────────────────────────────────────────

function cmdRoadmapUpgrade(cwd, args, raw) {
  // Parse flags
  const apply = args.includes('--apply');
  const explicitDryRun = args.includes('--dry-run');
  const dryRun = explicitDryRun || !apply;

  const conventionIdx = args.indexOf('--convention');
  const convention = conventionIdx >= 0 ? args[conventionIdx + 1] : null;
  if (convention !== 'milestone-prefixed') {
    return output({
      success: false,
      error: 'expected --convention milestone-prefixed (no other conventions supported in v1)',
    }, raw);
  }

  // D-11 idempotence guard — see readPhaseIdConventionFromDisk note above
  // for why we bypass loadConfig here.
  const currentConvention = readPhaseIdConventionFromDisk(cwd);
  if (currentConvention === 'milestone-prefixed') {
    return output({
      success: true,
      alreadyMigrated: true,
      message: 'project already migrated to milestone-prefixed convention',
    }, raw);
  }

  // Compute plan (read-only, safe at all phases)
  const plan = computeMigrationPlan(cwd);

  if (dryRun) {
    return output({
      success: true,
      dryRun: true,
      preview: plan,
    }, raw);
  }

  // D-12 dirty-tree guard (only on --apply)
  if (checkDirtyTree(cwd)) {
    return output({
      success: false,
      error: 'working tree is dirty — commit or stash changes before --apply',
    }, raw);
  }

  // D-13 atomic apply via HEAD-sha sentinel
  const sentinelSha = createSentinel(cwd);
  try {
    applyMigration(cwd, plan);
    cleanupSentinel(cwd, sentinelSha);
    return output({
      success: true,
      convention: 'milestone-prefixed',
      dirsRenamed: plan.dirsToRename.length,
      roadmapEdits: plan.roadmapEdits.length,
      crossRefRewrites: plan.crossRefRewrites.length,
      sentinel: sentinelSha,
    }, raw);
  } catch (err) {
    const rolled = rollback(cwd, sentinelSha);
    return output({
      success: false,
      error: String(err && err.message || err),
      rolledBackTo: sentinelSha,
      rollbackOk: rolled,
    }, raw);
  }
}

module.exports = {
  cmdRoadmapUpgrade,
  // Exported for unit tests + downstream tooling
  computeMigrationPlan,
  applyMigration,
  isValidPhaseId,
  migrateRoadmapPhaseId,
  parsePhaseDirName,
  checkDirtyTree,
  createSentinel,
  rollback,
};
