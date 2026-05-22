'use strict';

/**
 * roadmap-upgrade.cjs — `gsd-tools roadmap upgrade --convention bracket`
 *
 * Migrates a project from free-form `Phase N` IDs to bracket/Option-B form
 * `[{project}.{milestone}] {phase}[.{subphase}]` per GSD-02.02 (D-06/D-07/D-10/D-11/D-12/D-13).
 *
 * Surface:
 *   gsd-tools roadmap upgrade --convention bracket             # dry-run
 *   gsd-tools roadmap upgrade --convention bracket --apply     # apply
 *   gsd-tools roadmap upgrade --convention bracket --dry-run   # explicit dry-run
 *
 * Bracket/Option-B grammar (LOCKED, GSD-02.02-CONTEXT.md):
 *   Display:  [CK.02] 02.02-00   =  [{project}.{milestone}] {phase}[.{subphase}][-{plan}]
 *   On disk:  CK.02-02.02-slug/  (no brackets on disk; dot joins project+milestone)
 *
 * 3 input forms the migrator accepts (CONTEXT lines 71-74):
 *   1. Legacy dot:          CK-02.02  (project-joiner '-', milestone-joiner '.')
 *   2. Milestone-prefixed:  CK-02-02.01  (D-20 one-hyphen form from GSD-02.01)
 *   3. Option-B target:     CK.02-02.01  (bracket form — idempotent pass-through)
 *
 * Transform: CK-MM.PP[.SS] → CK.MM-PP[.SS]
 *   project-joiner '-' → '.'
 *   milestone-joiner '.' → '-'
 *   phase/subphase dots untouched
 *
 * Atomicity transport (D-13, planner pick):
 *   HEAD-sha sentinel. Before any mutation we capture `git rev-parse HEAD`.
 *   On error we `git reset --hard <sha>` (restricted to phases subtree renames).
 *   HEAD-sha is simpler and fully reverses the renames + edits in one reset.
 *
 * Security:
 *   - All git invocations use `execFileSync` with array args (T-2.01-06-02).
 *   - Phase IDs validated against `isValidPhaseId` before any FS-path construction.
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
// does not surface. `phase_id_convention` is compared by the idempotence
// guard and drift gate; `project_code` is used by bracket heading EMIT.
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

function readProjectCodeFromDisk(cwd) {
  const p = path.join(cwd, '.planning', 'config.json');
  if (!fs.existsSync(p)) return '';
  try {
    const obj = JSON.parse(fs.readFileSync(p, 'utf8'));
    return obj.project_code || '';
  } catch {
    return '';
  }
}

// ─── Constants ───────────────────────────────────────────────────────────

// T-2.01-06-01: allow-list of characters acceptable in a phase ID.
// Bracket/Option-B model accepts all-dot phase tokens (e.g. '02.01', '04.03').
// Legacy: one-hyphen form '2-01' and all-dot '2.01' also accepted during migration.
const VALID_PHASE_ID_RE = /^[0-9]+[A-Z]?(?:[.-][0-9]+(?:\.[0-9]+)*)?$/;

// T-2.01-12-02: Explicit allowlist of deprecated top-level config.json keys.
const DEPRECATED_CONFIG_KEYS = new Set(['quick_bracket_template', 'quick_branch_template']);

// ROADMAP heading scanner — tolerant of all 3 forms during migration:
//   Legacy:          ### Phase 2: Foo
//   D-20 prefixed:   ### Phase 2-1: Foo  (or with bracket prefix ### [GSD] Phase 2-1: Foo)
//   Bracket target:  ### [GSD.02] 02: Foo  (no "Phase" keyword)
// Captured groups: 1=hashes, 2=phase-token, 3=name
// The bracket/Option-B target form has `[project.milestone]` then the phase token directly.
// Make "Phase\s+" optional so bracket headings without the "Phase" keyword also parse.
// Alternation in phase token: accepts D-20 one-hyphen `\d+-\d+(?:\.\d+)*`, legacy all-dot
// `\d+(?:\.\d+)*`, and bare integer `\d+[A-Z]?`.
const ROADMAP_HEADING_RE = /^(#{2,4})\s*(?:\[[^\]]+\]\s*)?(?:Phase\s+)?(\d+[A-Z]?(?:-\d+(?:\.\d+)*|(?:\.\d+)*))\s*:\s*([^\n]+)$/gm;

// Legacy ROADMAP heading: top integer with NO decimal and NO hyphen (e.g., `Phase 2:`).
// These are the entries the migration rewrites to bracket form.
// Excludes already-hyphenated or dot-form IDs so idempotence works correctly.
const ROADMAP_LEGACY_RE = /^(\d+)([A-Z])?$/;

// Bracket-form ROADMAP heading: already has the [project.milestone] bracket prefix.
// Used by idempotence detection (ROADMAP already migrated → no ROADMAP edits needed).
const ROADMAP_BRACKET_RE = /^(#{2,4})\s*\[([A-Z]{1,6})\.(\d+)\]\s*(\d+[A-Z]?(?:\.\d+)*)\s*:\s*([^\n]+)$/gm;

// Cross-ref dir-name pattern in STATE.md / PROJECT.md
function buildCrossRefRegex(oldDirName) {
  const escaped = oldDirName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`\\b${escaped}\\b`, 'g');
}

// ─── Pure helpers (exported for unit tests) ──────────────────────────────

function isValidPhaseId(phaseId) {
  if (typeof phaseId !== 'string' || phaseId.length === 0) return false;
  return VALID_PHASE_ID_RE.test(phaseId);
}

// Pad a pure numeric phase-token string to ≥2 digits per segment, keeping the
// separator structure. Used for the phase token portion (no project code).
//   padPhaseToken('2.1')    → '02.01'   (all-dot, keep dots)
//   padPhaseToken('4.3')    → '04.03'
//   padPhaseToken('2')      → '02'      (bare integer)
//   padPhaseToken('999.1')  → '999.01'  (sentinel: top int untouched if ≥3 digits)
function padPhaseToken(token) {
  const parts = token.split('.');
  return parts.map(p => (p.length < 2 && /^\d+$/.test(p)) ? '0' + p : p).join('.');
}

// Transform a dir-basename or phase-id-string to the Option-B bracket form.
// Handles 3 input forms:
//   1. Legacy dot:          CK-02.02[-slug] → CK.02-02[-slug]
//   2. D-20 one-hyphen:     CK-02-02.01[-slug] → CK.02-02.01[-slug]
//   3. Option-B target:     CK.02-02.01[-slug] → CK.02-02.01[-slug] (idempotent)
//   4. Pure numeric all-dot: 2.1 → 02.01 (numeric-only token, no project prefix, all-dot form)
//   5. Pure numeric D-20:   02-01 → 02-01 (already canonical numeric, no change)
//
// When called with JUST the phase-id token (no project prefix), applies numeric-only
// padding: split on '.', pad each segment, rejoin with '.'.
//
// Acceptance criteria (from PLAN):
//   padPhaseId('CK-02.02') → 'CK.02-02'
//   padPhaseId('CK-02-02.01') → 'CK.02-02.01'
//   padPhaseId('CK.02-02.01') → 'CK.02-02.01' (idempotent)
function padPhaseId(phaseId) {
  // Detect project-code prefix: all-uppercase letters followed by either '.' or '-' then digits
  const prefixMatch = phaseId.match(/^([A-Z]{1,6})([-.])(.*)/);
  if (prefixMatch) {
    const projectCode = prefixMatch[1];
    const firstSep = prefixMatch[2];
    const rest = prefixMatch[3];

    if (firstSep === '.') {
      // Already Option-B form: CK.02-02.01 → idempotent
      // Validate: rest should be `NN-token` form
      return phaseId;
    }

    // firstSep === '-': could be legacy dot (CK-02.02) or D-20 one-hyphen (CK-02-02.01)
    // Split rest on first '-' to separate milestone from phase token
    const dashIdx = rest.indexOf('-');
    if (dashIdx >= 0) {
      // CK-MM-PHASETETOKEN → CK.MM-PHASETOKEN (D-20 one-hyphen form)
      const milestoneStr = rest.slice(0, dashIdx);
      const phaseToken = rest.slice(dashIdx + 1);
      const milestonePadded = milestoneStr.length < 2 ? '0' + milestoneStr : milestoneStr;
      return `${projectCode}.${milestonePadded}-${phaseToken}`;
    } else {
      // CK-MM.PP... → CK.MM-PP... (legacy dot form: rest = 'MM.PP...')
      const dotIdx = rest.indexOf('.');
      if (dotIdx >= 0) {
        const milestoneStr = rest.slice(0, dotIdx);
        const phaseToken = rest.slice(dotIdx + 1);
        const milestonePadded = milestoneStr.length < 2 ? '0' + milestoneStr : milestoneStr;
        const phaseTokenPadded = padPhaseToken(phaseToken);
        return `${projectCode}.${milestonePadded}-${phaseTokenPadded}`;
      } else {
        // CK-MM (bare milestone, no phase token) — treat as milestone only
        const milestonePadded = rest.length < 2 ? '0' + rest : rest;
        return `${projectCode}.${milestonePadded}`;
      }
    }
  }

  // Pure numeric token (no project prefix)
  // Detect D-20 one-hyphen: '02-01' → keep as-is (already canonical numeric)
  if (phaseId.includes('-')) {
    return phaseId; // already has a separator — return as-is for numeric tokens
  }

  // All-dot numeric: '2.1' → '02.01' (pad each segment)
  if (phaseId.includes('.')) {
    return padPhaseToken(phaseId);
  }

  // Bare integer: '2' → '02'
  const int = phaseId.match(/^(\d+)([A-Z]?)$/i);
  if (int) {
    const padded = int[1].padStart(2, '0');
    return padded + (int[2] || '');
  }

  return phaseId; // fallback: return unchanged
}

// Build the Option-B bracket dir prefix for a migrated dir.
// Given projectCode (e.g. 'GSD') and milestonePadded (e.g. '02') and phaseToken (e.g. '02'),
// returns 'GSD.02-02-slug' when slug provided, or 'GSD.02-02' when slug is null.
function buildBracketDirName(projectCode, milestonePadded, phaseToken, slug) {
  const prefix = projectCode ? `${projectCode}.${milestonePadded}-` : `${milestonePadded}-`;
  return slug ? `${prefix}${phaseToken}-${slug}` : `${prefix}${phaseToken}`;
}

// Build the bracket ROADMAP heading: `### [GSD.02] 02: Foo` or `### [GSD.02] 04.03: Deep`
function buildBracketHeading(hashes, projectCode, milestonePadded, phaseToken, name) {
  if (projectCode) {
    return `${hashes} [${projectCode}.${milestonePadded}] ${phaseToken}: ${name}`;
  }
  return `${hashes} ${phaseToken}: ${name}`;
}

// Detect if a ROADMAP phase ID needs migration to bracket form.
// Returns null if already migrated (bracket heading) or sentinel or invalid.
// This function returns the NUMERIC PHASE TOKEN only (no bracket prefix —
// the caller handles bracket prefix from config/context).
//
// Input: the phaseId token captured from ROADMAP_HEADING_RE (group 2).
//   - Bare integer '2' → bare phase token '02' (padded)
//   - All-dot '2.4.3' → phase token '04.03' (milestone '02' extracted separately)
//   - D-20 one-hyphen '2-04.03' → phase token '04.03' (milestone '02' extracted)
//   - Already bracket form: return null (already migrated)
//   - Sentinel: return null
function migrateRoadmapPhaseId(phaseId) {
  if (!isValidPhaseId(phaseId)) return null;
  if (isSentinelPhaseId(phaseId)) return null;

  // Already has a hyphen (D-20 one-hyphen OR bracket phase token) → "old canonical" during migration
  // Return null only if this is already in bracket heading form — but we can't detect that here.
  // The ROADMAP scanner will skip bracket headings by detecting the `[bracket]` prefix.
  // So if we reach here with a hyphen, it's D-20 form — migrate it.
  if (phaseId.includes('-')) {
    // D-20 one-hyphen '2-04.03' → extract milestone from first part
    // Phase token is everything after the first hyphen
    const parts = phaseId.split('-');
    const milestoneInt = parts[0].match(/^(\d+)/)?.[1] || parts[0];
    const phaseToken = parts.slice(1).join('.');
    const milestonePadded = milestoneInt.padStart(2, '0');
    const phaseTokenPadded = padPhaseToken(phaseToken);
    return { milestonePadded, phaseToken: phaseTokenPadded };
  }

  // Case 1: bare integer (e.g. '2', '3A') → milestone = integer, phase token = padded integer
  const bareM = phaseId.match(ROADMAP_LEGACY_RE);
  if (bareM) {
    const milestoneInt = bareM[1];
    const letter = bareM[2] || '';
    const milestonePadded = milestoneInt.padStart(2, '0');
    return { milestonePadded, phaseToken: milestonePadded + letter };
  }

  // Case 2: all-dot form (e.g. '2.4.3', '2.1') → milestone = first part, phase token = rest
  const parts = phaseId.split('.');
  if (parts.length >= 2) {
    const milestoneInt = parts[0].replace(/[A-Z]$/i, '');
    const letter = parts[0].match(/([A-Z])$/i)?.[1] || '';
    const milestonePadded = milestoneInt.padStart(2, '0');
    // Phase token: deeper segments padded to ≥2 digits
    const phaseToken = parts.slice(1).map(p => p.padStart(2, '0')).join('.');
    return { milestonePadded, phaseToken: phaseToken + (letter ? letter : '') };
  }

  return null;
}

// Extract the phase ID from a dir basename.
// Returns `{ projectCode, milestone, phaseToken, phaseId, slug }` or null.
// Handles all 3 input forms:
//   1. Option-B bracket: CK.02-02.01-slug → {projectCode:'CK', milestone:'02', phaseToken:'02.01', slug:'slug'}
//   2. D-20 one-hyphen:  CK-02-02.01-slug → {projectCode:'CK', milestone:'02', phaseToken:'02.01', slug:'slug'}
//   3. Legacy all-dot:   CK-02.01-slug    → {projectCode:'CK', milestone:'02', phaseToken:'01', slug:'slug'}
//   4. Legacy bare-int:  CK-02-slug       → {projectCode:'CK', phaseId:'02', slug:'slug'} (no phaseToken)
// The phaseId field carries the raw phase portion for callers that use it.
function parsePhaseDirName(dirName) {
  // FIRST: Try Option-B bracket form: CK.MM-PHASETOKEN-slug
  //   e.g. CK.02-02.01-myslug
  //   The dot in 'CK.02' distinguishes this from legacy 'CK-02'
  const bracketForm = dirName.match(/^([A-Z]{1,6})\.(\d+)-(\d+[A-Z]?(?:\.\d+)*)-(.+)$/);
  if (bracketForm) {
    const projectCode = bracketForm[1];
    const milestone = bracketForm[2];
    const phaseToken = bracketForm[3];
    const slug = bracketForm[4];
    return { projectCode, milestone, phaseToken, phaseId: phaseToken, slug };
  }

  // SECOND: Try D-20 one-hyphen form: CK-MM-PHASETOKEN-slug
  //   e.g. CK-02-02.01-myslug  (exactly 2 hyphens before slug)
  //   The project-code is pure alpha (no dots), first hyphen is project separator,
  //   second hyphen is milestone/phase separator.
  const oneHyphen = dirName.match(/^(?:([A-Z]{1,6})-)?(\d+[A-Z]?-\d+(?:\.\d+)*)-(.+)$/);
  if (oneHyphen) {
    const projectCode = oneHyphen[1] || '';
    const phaseId = oneHyphen[2]; // e.g. '02-02.01'
    const slug = oneHyphen[3];
    // Parse milestone and phase token from one-hyphen form
    const parts = phaseId.split('-');
    const milestone = parts[0];
    const phaseToken = parts.slice(1).join('.');
    return { projectCode, milestone, phaseToken, phaseId, slug };
  }

  // THIRD: Legacy all-dot or bare-integer form: CK-PHASETOKEN-slug
  //   e.g. CK-02.01-myslug, CK-02-myslug
  const allDot = dirName.match(/^(?:([A-Z]{1,6})-)?(\d+[A-Z]?(?:\.\d+)*)-(.+)$/);
  if (allDot) {
    const projectCode = allDot[1] || '';
    const phaseId = allDot[2]; // e.g. '02', '02.01', '02.04.03'
    const slug = allDot[3];
    // For all-dot form: milestone is first segment, phaseToken is rest
    const dotParts = phaseId.split('.');
    const milestone = dotParts[0];
    const phaseToken = dotParts.length > 1 ? dotParts.slice(1).join('.') : phaseId;
    return { projectCode, milestone, phaseToken, phaseId, slug };
  }

  return null;
}

// Detect dirs whose phase ID has decimal segments needing migration to bracket form.
// Returns array of { from, to, oldPhaseId, newPhaseId, parsed }.
// Skips dirs already in bracket form (Option-B target) — those are idempotent.
function detectPaddingDrift(dirs, projectCode) {
  const renames = [];
  for (const dirName of dirs) {
    const parsed = parsePhaseDirName(dirName);
    if (!parsed) continue;

    // Skip bare integers with no dot or hyphen (handled by ROADMAP-driven path)
    if (!parsed.phaseId.includes('.') && !parsed.phaseId.includes('-')) continue;

    // Skip bracket/Option-B dirs (already canonical) — detected by '.' in project position
    // i.e. dirName starts with LETTERS.DIGITS
    if (/^[A-Z]{1,6}\.\d+/.test(dirName)) continue;

    // Skip sentinels
    if (isSentinelPhaseId(parsed.phaseId)) continue;

    // Compute target bracket dir name
    const result = migrateRoadmapPhaseId(parsed.phaseId);
    if (!result) continue; // already migrated or sentinel

    const { milestonePadded, phaseToken } = result;
    const effectiveCode = parsed.projectCode || projectCode;
    const newDirName = buildBracketDirName(effectiveCode, milestonePadded, phaseToken, parsed.slug);
    if (newDirName === dirName) continue; // already canonical

    renames.push({
      from: dirName,
      to: newDirName,
      oldPhaseId: parsed.phaseId,
      newPhaseId: phaseToken,
      parsed,
    });
  }
  return renames;
}

// Compute internal file renames for a padded dir rename
function computeInternalFileRenames(phaseDirAbs, dirName, oldPhaseId, newPhaseId, projectCode) {
  const renames = [];
  let entries;
  try { entries = fs.readdirSync(phaseDirAbs); } catch { return renames; }
  for (const fname of entries) {
    let full;
    try { full = fs.statSync(path.join(phaseDirAbs, fname)); } catch { continue; }
    if (!full.isFile()) continue;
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
function computeCrossRefBulkRewrites(cwd, paddingRenames) {
  if (paddingRenames.length === 0) return [];
  const planningRoot = path.join(cwd, '.planning');
  const literalSwaps = [];
  const bareRegexes = [];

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

// ─── Block 1 migrator features (D-23) ───────────────────────────────────

function computeFrontmatterEdits(cwd) {
  const phasesDir = path.join(cwd, '.planning', 'phases');
  if (!fs.existsSync(phasesDir)) return [];
  const edits = [];
  let phaseDirs;
  try { phaseDirs = fs.readdirSync(phasesDir, { withFileTypes: true }); } catch { return edits; }
  for (const entry of phaseDirs) {
    if (!entry.isDirectory()) continue;
    const phaseDir = path.join(phasesDir, entry.name);
    let files;
    try { files = fs.readdirSync(phaseDir); } catch { continue; }
    for (const fname of files) {
      if (!fname.endsWith('-PLAN.md') && !fname.match(/PLAN\.md$/i)) continue;
      const abs = path.join(phaseDir, fname);
      let src;
      try { src = fs.readFileSync(abs, 'utf8'); } catch { continue; }
      if (!src.startsWith('---')) continue;
      const fmEnd = src.indexOf('---', 3);
      if (fmEnd < 0) continue;
      const frontmatter = src.slice(0, fmEnd + 3);
      if (/^wave\s*:/m.test(frontmatter)) continue;
      const rel = path.join('phases', entry.name, fname);
      edits.push({ file: rel, key: 'wave', value: 1 });
    }
  }
  return edits;
}

function computeConfigKeyRemovals(cwd) {
  const p = path.join(cwd, '.planning', 'config.json');
  if (!fs.existsSync(p)) return [];
  let obj;
  try { obj = JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return []; }
  return Array.from(DEPRECATED_CONFIG_KEYS).filter(k => Object.prototype.hasOwnProperty.call(obj, k));
}

function computeOrphanSummaryRenames(cwd) {
  const phasesDir = path.join(cwd, '.planning', 'phases');
  if (!fs.existsSync(phasesDir)) return [];
  const renames = [];
  let phaseDirs;
  try { phaseDirs = fs.readdirSync(phasesDir, { withFileTypes: true }); } catch { return renames; }

  for (const entry of phaseDirs) {
    if (!entry.isDirectory()) continue;
    const phaseDir = path.join(phasesDir, entry.name);
    let files;
    try { files = fs.readdirSync(phaseDir); } catch { continue; }

    const byId = new Map();
    for (const fname of files) {
      const isPlan = /-PLAN\.md$/i.test(fname);
      const isSummary = /-SUMMARY\.md$/i.test(fname);
      if (!isPlan && !isSummary) continue;
      const base = fname.replace(/-PLAN\.md$/i, '').replace(/-SUMMARY\.md$/i, '');
      const parts = base.split('-').filter(Boolean);
      const tokenRe = /^\d+[A-Za-z]?(?:[.-]\d+)*$/;
      const phaseIdx = parts.findIndex(p => tokenRe.test(p));
      if (phaseIdx < 0 || phaseIdx + 1 >= parts.length || !tokenRe.test(parts[phaseIdx + 1])) continue;
      const canonId = `${parts[phaseIdx]}-${parts[phaseIdx + 1]}`;
      const slug = parts.slice(phaseIdx + 2).join('-');
      if (!byId.has(canonId)) byId.set(canonId, { plan: null, summary: null, planSlug: '', summarySlug: '' });
      const g = byId.get(canonId);
      if (isPlan) { g.plan = fname; g.planSlug = slug; }
      if (isSummary) { g.summary = fname; g.summarySlug = slug; }
    }

    for (const [, g] of byId.entries()) {
      if (!g.plan || !g.summary) continue;
      if (g.planSlug === g.summarySlug) continue;
      const summaryBase = g.summary.replace(/-SUMMARY\.md$/i, '');
      const parts = summaryBase.split('-');
      const tokenRe = /^\d+[A-Za-z]?(?:[.-]\d+)*$/;
      const phaseIdx = parts.findIndex(p => tokenRe.test(p));
      if (phaseIdx < 0 || phaseIdx + 1 >= parts.length) continue;
      const prefix = parts.slice(0, phaseIdx + 2).join('-');
      const newSummaryName = g.planSlug
        ? `${prefix}-${g.planSlug}-SUMMARY.md`
        : `${prefix}-SUMMARY.md`;
      if (newSummaryName === g.summary) continue;
      renames.push({ phaseDir: entry.name, from: g.summary, to: newSummaryName });
    }
  }
  return renames;
}

function applyFrontmatterEdits(cwd, edits) {
  const planningRoot = path.join(cwd, '.planning');
  for (const edit of edits) {
    const abs = path.join(planningRoot, edit.file);
    let src;
    try { src = fs.readFileSync(abs, 'utf8'); } catch { continue; }
    if (!src.startsWith('---')) continue;
    const fmEnd = src.indexOf('---', 3);
    if (fmEnd < 0) continue;
    if (/^wave\s*:/m.test(src.slice(0, fmEnd + 3))) continue;
    const before = src.slice(0, fmEnd);
    const after = src.slice(fmEnd);
    const newSrc = `${before}${edit.key}: ${edit.value}\n${after}`;
    fs.writeFileSync(abs, newSrc);
  }
}

function applyConfigKeyRemovals(cwd, keys) {
  if (keys.length === 0) return;
  const p = path.join(cwd, '.planning', 'config.json');
  if (!fs.existsSync(p)) return;
  let obj;
  try { obj = JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return; }
  for (const k of keys) delete obj[k];
  fs.writeFileSync(p, JSON.stringify(obj, null, 2) + '\n');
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
  const internalFileRenames = [];
  const crossRefBulkRewrites = [];
  // Block 1 (D-23, Plan 12): wave retrofit, deprecated config key removal, orphan SUMMARY pairing.
  const frontmatterEdits = computeFrontmatterEdits(cwd);
  const configKeyRemovals = computeConfigKeyRemovals(cwd);

  // Read project_code from config for bracket heading EMIT
  const projectCode = readProjectCodeFromDisk(cwd);

  // Collect rename plan from ROADMAP headings (source of truth per D-06).
  // The scanner now accepts all 3 input forms including bracket headings (which it skips
  // if already migrated via the bracket detection regex below).
  if (roadmap) {
    const headings = [];
    let mm;
    const re = new RegExp(ROADMAP_HEADING_RE.source, ROADMAP_HEADING_RE.flags);
    while ((mm = re.exec(roadmap)) !== null) {
      // Skip headings that are already in bracket form (have `[project.milestone]` prefix)
      // These are detected by the `[` immediately after hashes/whitespace
      const line = mm[0];
      if (/^#{2,4}\s*\[/.test(line)) continue;
      headings.push({ hashes: mm[1], phaseId: mm[2], name: mm[3].trim() });
    }

    for (const h of headings) {
      const result = migrateRoadmapPhaseId(h.phaseId);
      if (result === null) continue;
      const { milestonePadded, phaseToken } = result;
      const newHeading = buildBracketHeading(h.hashes, projectCode, milestonePadded, phaseToken, h.name);
      roadmapEdits.push({
        oldHeading: `${h.hashes} Phase ${h.phaseId}: ${h.name}`,
        newHeading,
        oldPhaseId: h.phaseId,
        newPhaseId: phaseToken,
        milestonePadded,
      });
    }
  }

  // Map each rename target to matching dirs on disk.
  // A dir is in-scope when its phase-ID portion exactly matches the legacy
  // ROADMAP id. ONLY applies to bare-integer ROADMAP headings.
  for (const edit of roadmapEdits) {
    // Only run dir-matching for bare-integer ROADMAP IDs.
    if (!ROADMAP_LEGACY_RE.test(edit.oldPhaseId)) continue;
    for (const dirName of dirs) {
      const parsed = parsePhaseDirName(dirName);
      if (!parsed) continue;
      // Skip bracket-form dirs (already migrated)
      if (/^[A-Z]{1,6}\.\d+/.test(dirName)) continue;
      // Normalize for compare: strip leading zeros from the integer portion.
      const dirTopInt = parsed.phaseId.match(/^0*(\d+)/);
      const editTopInt = edit.oldPhaseId.match(/^(\d+)/);
      // Only migrate dirs whose phaseId has NO decimal and NO hyphen (bare-integer dir form)
      if (!dirTopInt || !editTopInt) continue;
      if (parsed.phaseId.includes('.') || parsed.phaseId.includes('-')) continue;
      if (dirTopInt[1] !== editTopInt[1]) continue;

      // Build new dir name in bracket form:
      //   GSD-02-foo → GSD.02-02-foo (project.milestone-phase-slug)
      const milestonePadded = edit.milestonePadded || String(editTopInt[1]).padStart(2, '0');
      const phaseToken = milestonePadded; // for bare-integer phase N, phase token = padded N
      const effectiveCode = parsed.projectCode || projectCode;
      const newDirName = buildBracketDirName(effectiveCode, milestonePadded, phaseToken, parsed.slug);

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

  // ─── Bracket padding-drift detection ──────────────────────────────────
  // Catches already-decimal phase IDs not yet in bracket form (e.g. CK-02.1-foo → CK.02-01-foo).
  const paddingRenames = detectPaddingDrift(dirs, projectCode);
  for (const r of paddingRenames) {
    dirsToRename.push({ from: r.from, to: r.to });
    const phaseDirAbs = path.join(cwd, '.planning', 'phases', r.from);
    const fileRenames = computeInternalFileRenames(
      phaseDirAbs, r.from, r.oldPhaseId, r.newPhaseId, r.parsed.projectCode
    );
    for (const fr of fileRenames) internalFileRenames.push(fr);
  }
  const bulkRewrites = computeCrossRefBulkRewrites(cwd, paddingRenames);
  for (const r of bulkRewrites) crossRefBulkRewrites.push(r);

  // Block 1 (D-23): orphan SUMMARY slug-matching.
  const orphanRenames = computeOrphanSummaryRenames(cwd);
  for (const r of orphanRenames) internalFileRenames.push(r);

  return {
    dirsToRename,
    roadmapEdits,
    crossRefRewrites,
    internalFileRenames,
    crossRefBulkRewrites,
    // Block 1 additions (D-23, Plan 12):
    frontmatterEdits,
    configKeyRemovals,
  };
}

// ─── Apply phase: mutation primitives ────────────────────────────────────

function writeRoadmapEdits(cwd, edits) {
  if (edits.length === 0) return;
  const p = path.join(cwd, '.planning', 'ROADMAP.md');
  let content = fs.readFileSync(p, 'utf8');
  for (const e of edits) {
    content = content.replace(e.oldHeading, e.newHeading);
  }
  fs.writeFileSync(p, content);
}

function writeCrossRefRewrites(cwd, rewrites) {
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
  const sha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd, encoding: 'utf8' }).trim();
  return sha;
}

function rollback(cwd, sentinelSha) {
  try {
    execFileSync('git', ['reset', '--hard', sentinelSha], { cwd, encoding: 'utf8' });
    return true;
  } catch {
    return false;
  }
}

function cleanupSentinel(_cwd, _sentinelSha) {
  // HEAD-sha sentinel has no lingering artifact to clean up.
}

// ─── apply pipeline ──────────────────────────────────────────────────────

function applyMigration(cwd, plan) {
  // T-2.01-06-01 — re-validate every phase ID at the mutation boundary
  for (const r of plan.dirsToRename) {
    const parsed = parsePhaseDirName(r.from);
    if (!parsed) {
      throw new Error(`phase ID parse failed: ${r.from}`);
    }
    const parsedTo = parsePhaseDirName(r.to);
    if (!parsedTo) {
      throw new Error(`phase ID parse failed for target: ${r.to}`);
    }
  }

  const phasesDir = path.join(cwd, '.planning', 'phases');

  // CRITICAL ORDER (see prior SUMMARY for rationale):
  // 1. Bulk cross-ref content rewrites FIRST
  // 2. Internal file renames
  // 3. Dir renames last
  // 4. ROADMAP heading edits + per-file cross-ref edits
  // 5. Config flag write
  // 6. git add -A

  if (plan.crossRefBulkRewrites && plan.crossRefBulkRewrites.length > 0) {
    for (const r of plan.crossRefBulkRewrites) {
      const abs = path.join(cwd, '.planning', r.file);
      fs.writeFileSync(abs, r.newContent);
    }
  }
  if (plan.frontmatterEdits && plan.frontmatterEdits.length > 0) {
    applyFrontmatterEdits(cwd, plan.frontmatterEdits);
  }

  if (plan.internalFileRenames && plan.internalFileRenames.length > 0) {
    for (const f of plan.internalFileRenames) {
      const src = path.join(phasesDir, f.phaseDir, f.from);
      const dst = path.join(phasesDir, f.phaseDir, f.to);
      execFileSync('git', ['mv', src, dst], { cwd, encoding: 'utf8' });
    }
  }

  for (const r of plan.dirsToRename) {
    const src = path.join(phasesDir, r.from);
    const dst = path.join(phasesDir, r.to);
    execFileSync('git', ['mv', src, dst], { cwd, encoding: 'utf8' });
  }

  writeRoadmapEdits(cwd, plan.roadmapEdits);
  writeCrossRefRewrites(cwd, plan.crossRefRewrites);

  // 5. Config flag: --apply writes 'bracket' (WARNING 4 retarget — was 'milestone-prefixed')
  writeConfigFlag(cwd, 'phase_id_convention', 'bracket');
  if (plan.configKeyRemovals && plan.configKeyRemovals.length > 0) {
    applyConfigKeyRemovals(cwd, plan.configKeyRemovals);
  }

  execFileSync('git', ['add', '-A'], { cwd, encoding: 'utf8' });
}

// ─── Entry point ─────────────────────────────────────────────────────────

function cmdRoadmapUpgrade(cwd, args, raw) {
  const apply = args.includes('--apply');
  const explicitDryRun = args.includes('--dry-run');
  const dryRun = explicitDryRun || !apply;

  const conventionIdx = args.indexOf('--convention');
  const convention = conventionIdx >= 0 ? args[conventionIdx + 1] : null;
  if (convention !== 'bracket') {
    return output({
      success: false,
      error: 'expected --convention bracket (no other conventions supported in v2)',
    }, raw);
  }

  const plan = computeMigrationPlan(cwd);
  const planIsEmpty =
    plan.dirsToRename.length === 0 &&
    plan.roadmapEdits.length === 0 &&
    plan.crossRefRewrites.length === 0 &&
    (plan.internalFileRenames || []).length === 0 &&
    (plan.crossRefBulkRewrites || []).length === 0 &&
    (plan.frontmatterEdits || []).length === 0 &&
    (plan.configKeyRemovals || []).length === 0;

  // D-11 idempotence guard: only short-circuit when convention is already
  // set to 'bracket' AND there's nothing left to migrate.
  const currentConvention = readPhaseIdConventionFromDisk(cwd);
  if (currentConvention === 'bracket' && planIsEmpty) {
    return output({
      success: true,
      alreadyMigrated: true,
      message: 'project already migrated to bracket convention',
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
      convention: 'bracket',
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

// ─── D-22: Convention drift predicate ────────────────────────────────────
//
// detectConventionDrift(cwd) → { drifted: boolean, summary?: string, command?: string }
//
// Fires ONLY when phase_id_convention === 'bracket' AND migration plan is non-empty.
// Pre-opt-in repos (no convention set) are tolerated per D-09.
function detectConventionDrift(cwd) {
  try {
    const currentConvention = readPhaseIdConventionFromDisk(cwd);

    // D-09 + D-22: gate fires ONLY after opt-in to bracket convention.
    if (currentConvention !== 'bracket') {
      return { drifted: false };
    }

    const plan = computeMigrationPlan(cwd);

    const planIsEmpty =
      plan.dirsToRename.length === 0 &&
      plan.roadmapEdits.length === 0 &&
      plan.crossRefRewrites.length === 0 &&
      (plan.internalFileRenames || []).length === 0 &&
      (plan.crossRefBulkRewrites || []).length === 0 &&
      (plan.frontmatterEdits || []).length === 0 &&
      (plan.configKeyRemovals || []).length === 0;

    if (planIsEmpty) {
      return { drifted: false };
    }

    const lines = [];
    if (plan.dirsToRename.length > 0)
      lines.push(`  - ${plan.dirsToRename.length} phase dir(s) to rename`);
    if (plan.roadmapEdits.length > 0)
      lines.push(`  - ${plan.roadmapEdits.length} ROADMAP heading(s) to update`);
    if (plan.crossRefRewrites.length > 0)
      lines.push(`  - ${plan.crossRefRewrites.length} cross-ref rewrite(s)`);
    if ((plan.internalFileRenames || []).length > 0)
      lines.push(`  - ${plan.internalFileRenames.length} internal file rename(s)`);
    if ((plan.frontmatterEdits || []).length > 0)
      lines.push(`  - ${plan.frontmatterEdits.length} PLAN.md frontmatter edit(s) (wave retrofit)`);
    if ((plan.configKeyRemovals || []).length > 0)
      lines.push(`  - ${plan.configKeyRemovals.length} deprecated config key(s) to remove`);

    const summary = [
      'Phase ID naming drift detected:',
      ...lines,
      '',
      'Run this to migrate (dry-run by default; add --apply to commit):',
    ].join('\n');

    return {
      drifted: true,
      summary,
      command: 'gsd-tools roadmap upgrade --convention bracket',
    };
  } catch {
    // T-2.01-14-02: detector errors degrade to NOT blocking
    return { drifted: false };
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
  // Phase 2.01 Finding #2 additions (carried forward, retargeted):
  padPhaseId,
  detectPaddingDrift,
  computeInternalFileRenames,
  computeCrossRefBulkRewrites,
  // Block 1 (D-23, Plan 12):
  computeFrontmatterEdits,
  computeConfigKeyRemovals,
  computeOrphanSummaryRenames,
  DEPRECATED_CONFIG_KEYS,
  // D-22 (Plan 14): auto-trigger drift predicate
  detectConventionDrift,
};
