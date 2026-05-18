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

// β padding (Phase 2.01 Finding #1, 2026-05-18): every integer component
// of a phase ID pads to ≥2 digits. Idempotent — already-padded segments
// pass through unchanged. Preserves 3+ digit sentinels like '999'.
//   padPhaseId('2.1')   -> '02.01'
//   padPhaseId('2.4.1') -> '02.04.01'
//   padPhaseId('999.1') -> '999.01'
//   padPhaseId('02.01') -> '02.01' (idempotent)
function padPhaseId(phaseId) {
  return phaseId.split('.').map(p => p.length < 2 ? '0' + p : p).join('.');
}

// Detect dirs whose phase ID has decimal segments needing padding (β rule).
// Returns array of { from, to, oldPhaseId, newPhaseId, parsed }.
// Skips dirs with bare-integer phase IDs (those are handled by the legacy
// ROADMAP-driven path elsewhere in computeMigrationPlan).
function detectPaddingDrift(dirs) {
  const renames = [];
  for (const dirName of dirs) {
    const parsed = parsePhaseDirName(dirName);
    if (!parsed) continue;
    if (!parsed.phaseId.includes('.')) continue; // bare integer — legacy path
    // D-07 sentinel ranges (999.NN, 0.NN) intentionally skipped for now —
    // preserves existing test behavior. Open question (CAREKIT-DOGFOOD-
    // FINDINGS.md Finding #1.5): should β padding apply to sentinels too
    // for sortability (CK-999.1, CK-999.10, CK-999.2 currently sort wrong)?
    // Brandon's call — leaving sentinels as manual until decided.
    if (isSentinelPhaseId(parsed.phaseId)) continue;
    const newPhaseId = padPhaseId(parsed.phaseId);
    if (newPhaseId === parsed.phaseId) continue; // already canonical
    const prefix = parsed.projectCode ? `${parsed.projectCode}-` : '';
    const newDirName = `${prefix}${newPhaseId}-${parsed.slug}`;
    renames.push({ from: dirName, to: newDirName, oldPhaseId: parsed.phaseId, newPhaseId, parsed });
  }
  return renames;
}

// Compute internal file renames for a padded dir rename: files inside the
// phase dir whose prefix matches the old phase ID get prefix-rewritten to
// the new (padded) form. Returns array of { phaseDir, from, to } where
// `from` and `to` are basenames relative to phaseDir.
//   In:  CK-02.1-foo/2.1-01-PLAN.md (old phase ID '2.1', new '02.01')
//   Out: CK-02.1-foo/02.01-01-PLAN.md (then dir renames to CK-02.01-foo)
function computeInternalFileRenames(phaseDirAbs, dirName, oldPhaseId, newPhaseId, projectCode) {
  const renames = [];
  let entries;
  try { entries = fs.readdirSync(phaseDirAbs); } catch { return renames; }
  for (const fname of entries) {
    let full;
    try { full = fs.statSync(path.join(phaseDirAbs, fname)); } catch { continue; }
    if (!full.isFile()) continue;
    // Candidate legacy prefixes a file might have:
    //   - "2.1-"           (unpadded phase ID, common Carekit form)
    //   - "02.1-"          (partially padded — top integer padded, sub-index not)
    //   - "CK-2.1-"        (rare; includes project code in filename)
    //   - "CK-02.1-"       (rare)
    const stripped = oldPhaseId.replace(/^0+/, '');
    const candidates = new Set([
      `${oldPhaseId}-`,
      stripped + '-',
      `${projectCode}-${oldPhaseId}-`,
      `${projectCode}-${stripped}-`,
    ].filter(c => c !== '-' && c !== '-' + '-'));
    for (const legacy of candidates) {
      if (fname.startsWith(legacy)) {
        const newPrefix = legacy.startsWith(`${projectCode}-`)
          ? `${projectCode}-${newPhaseId}-`
          : `${newPhaseId}-`;
        const newName = newPrefix + fname.slice(legacy.length);
        if (newName !== fname) renames.push({ phaseDir: dirName, from: fname, to: newName });
        break;
      }
    }
  }
  return renames;
}

// Walk `.planning/` for all .md files, excluding the archive path.
// Archive at `.planning/milestones/*/phases/` is intentionally frozen
// historical state — cross-ref sweep does NOT rewrite it.
function walkPlanningMdFiles(planningRoot) {
  const out = [];
  const ARCHIVE_FRAGMENT = `${path.sep}milestones${path.sep}`;
  function walk(dir) {
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) walk(full);
      else if (e.isFile() && e.name.endsWith('.md') && !full.includes(ARCHIVE_FRAGMENT)) {
        out.push(full);
      }
    }
  }
  walk(planningRoot);
  return out;
}

// Compute cross-ref content rewrites across all .md files in .planning/
// for a set of padded dir renames. Returns array of { file, newContent }
// (full file content; apply step writes verbatim). File paths are relative
// to .planning/.
//
// Strategy mirrors the manual cleanup script:
//   - Full dir name replacement (most specific, no ambiguity)
//   - Bare filename regex `<old_pid>-<digit|upper>` (catches ROADMAP entries
//     like `- [x] 2.6-01-PLAN.md` and inline file references; skips lowercase
//     to avoid rewriting branch names like `feat/2.6-ack-formtype-fix`)
function computeCrossRefBulkRewrites(cwd, paddingRenames) {
  if (paddingRenames.length === 0) return [];
  const planningRoot = path.join(cwd, '.planning');
  const literalSwaps = []; // {old, new} — full dir names
  const bareRegexes = [];  // {regex, replacement} — bare filename refs

  for (const r of paddingRenames) {
    literalSwaps.push({ old: r.from, new: r.to });
    const stripped = r.oldPhaseId.replace(/^0+/, '');
    for (const variant of new Set([r.oldPhaseId, stripped].filter(Boolean))) {
      const escaped = variant.replace(/\./g, '\\.');
      bareRegexes.push({
        regex: new RegExp(`(?<![\\d.])${escaped}-(?=[0-9A-Z])`, 'g'),
        replacement: `${r.newPhaseId}-`,
      });
    }
  }
  // Sort longest-first to avoid prefix collisions
  literalSwaps.sort((a, b) => b.old.length - a.old.length);
  bareRegexes.sort((a, b) => b.regex.source.length - a.regex.source.length);

  const rewrites = [];
  for (const mdAbs of walkPlanningMdFiles(planningRoot)) {
    let content = fs.readFileSync(mdAbs, 'utf8');
    const original = content;
    for (const s of literalSwaps) content = content.split(s.old).join(s.new);
    for (const p of bareRegexes) content = content.replace(p.regex, p.replacement);
    if (content !== original) {
      rewrites.push({ file: path.relative(planningRoot, mdAbs), newContent: content });
    }
  }
  return rewrites;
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
  const internalFileRenames = [];   // NEW (Phase 2.01 Finding #2): rename plan/summary/etc.
                                    // files inside padded dirs to use canonical prefix.
  const crossRefBulkRewrites = [];  // NEW: full-file content rewrites for padded dir cross-refs.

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

  // ─── NEW (Finding #2): β padding-drift detection ──────────────────────
  // Catches already-decimal phase IDs that aren't fully padded (the carekit
  // case: CK-02.1-foo → CK-02.01-foo). Operates orthogonally from the
  // bare-integer ROADMAP-driven path above; both can produce dir renames.
  const paddingRenames = detectPaddingDrift(dirs);
  for (const r of paddingRenames) {
    dirsToRename.push({ from: r.from, to: r.to });
    // Internal file renames inside each padded dir
    const phaseDirAbs = path.join(cwd, '.planning', 'phases', r.from);
    const fileRenames = computeInternalFileRenames(
      phaseDirAbs, r.from, r.oldPhaseId, r.newPhaseId, r.parsed.projectCode
    );
    for (const fr of fileRenames) internalFileRenames.push(fr);
  }
  // Cross-ref content rewrites for padded dir references (all .md files
  // in .planning/, excluding archive).
  const bulkRewrites = computeCrossRefBulkRewrites(cwd, paddingRenames);
  for (const r of bulkRewrites) crossRefBulkRewrites.push(r);

  return { dirsToRename, roadmapEdits, crossRefRewrites, internalFileRenames, crossRefBulkRewrites };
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

  // CRITICAL ORDER (Finding #2 mirror of manual cleanup script):
  // 1. Bulk cross-ref content rewrites FIRST — paths are still old, files
  //    still exist at original paths. Writes new content to the OLD paths.
  // 2. Internal file renames — `git mv` moves the (now-rewritten) files to
  //    their new names, still under the OLD dir paths.
  // 3. Dir renames last — `git mv` moves the parent dir; everything inside
  //    (rewritten files at their new names) moves with it.
  // 4. Legacy ROADMAP heading edits + per-file cross-ref edits (existing logic).
  // 5. Config flag write.
  // 6. git add -A to stage everything for sentinel-based rollback.
  //
  // PREVIOUS ORDER (had bug): internal-renames → bulk-rewrites → dir-renames.
  // Bulk rewrites at step 2 wrote to old paths that no longer existed (step 1
  // had renamed them), causing fs.writeFileSync to CREATE new files at the
  // old paths with rewritten content, while the renamed files retained the
  // ORIGINAL content. Result: every file existed in two versions.

  // 1. Bulk cross-ref content rewrites (full-file replacement). Paths in
  //    plan.crossRefBulkRewrites were computed against the OLD layout and
  //    are still valid at this point because no renames have happened yet.
  if (plan.crossRefBulkRewrites && plan.crossRefBulkRewrites.length > 0) {
    for (const r of plan.crossRefBulkRewrites) {
      const abs = path.join(cwd, '.planning', r.file);
      fs.writeFileSync(abs, r.newContent);
    }
  }

  // 2. Internal file renames (under OLD dir paths, after content rewrites).
  if (plan.internalFileRenames && plan.internalFileRenames.length > 0) {
    for (const f of plan.internalFileRenames) {
      const src = path.join(phasesDir, f.phaseDir, f.from);
      const dst = path.join(phasesDir, f.phaseDir, f.to);
      execFileSync('git', ['mv', src, dst], { cwd, encoding: 'utf8' });
    }
  }

  // 3. Dir renames (legacy + padding).
  for (const r of plan.dirsToRename) {
    const src = path.join(phasesDir, r.from);
    const dst = path.join(phasesDir, r.to);
    execFileSync('git', ['mv', src, dst], { cwd, encoding: 'utf8' });
  }

  // 4. Legacy ROADMAP heading edits + per-file cross-ref edits.
  writeRoadmapEdits(cwd, plan.roadmapEdits);
  writeCrossRefRewrites(cwd, plan.crossRefRewrites);

  // 5. Config flag.
  writeConfigFlag(cwd, 'phase_id_convention', 'milestone-prefixed');

  // 6. Stage all mutations so a subsequent `git reset --hard <sentinel>`
  //    reverts them cleanly.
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

  // Compute plan first (read-only, safe). The D-11 idempotence guard moves
  // to AFTER plan computation so already-flagged projects with NEW drift
  // (Finding #2 — e.g. padding drift introduced after initial migration)
  // still get migrated. Old behavior would short-circuit on the flag and
  // ignore real drift.
  const plan = computeMigrationPlan(cwd);
  const planIsEmpty =
    plan.dirsToRename.length === 0 &&
    plan.roadmapEdits.length === 0 &&
    plan.crossRefRewrites.length === 0 &&
    (plan.internalFileRenames || []).length === 0 &&
    (plan.crossRefBulkRewrites || []).length === 0;

  // D-11 idempotence guard: only short-circuit when convention is already
  // set AND there's nothing left to migrate.
  const currentConvention = readPhaseIdConventionFromDisk(cwd);
  if (currentConvention === 'milestone-prefixed' && planIsEmpty) {
    return output({
      success: true,
      alreadyMigrated: true,
      message: 'project already migrated to milestone-prefixed convention',
    }, raw);
  }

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
      internalFilesRenamed: (plan.internalFileRenames || []).length,
      roadmapEdits: plan.roadmapEdits.length,
      crossRefRewrites: plan.crossRefRewrites.length,
      crossRefBulkRewrites: (plan.crossRefBulkRewrites || []).length,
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
  // Phase 2.01 Finding #2 additions:
  padPhaseId,
  detectPaddingDrift,
  computeInternalFileRenames,
  computeCrossRefBulkRewrites,
};
