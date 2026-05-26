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
const os = require('os');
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

// Resolve the effective phase-ID convention for a repo, applying the
// install-level default fallback. Precedence:
//   1. the repo's own `.planning/config.json` `phase_id_convention` (authoritative)
//   2. env var `GSD_DEFAULT_PHASE_ID_CONVENTION` IF PRESENT (even empty → none).
//      Test harnesses set it to '' to force opt-in posture (and skip the file).
//   3. install-level default file `~/.gsd/defaults.json` { "phase_id_convention" }
//   4. null (un-opted-in — the drift gate stays silent, preserving D-09)
//
// This lets a gsd INSTALL declare "bracket is the expected convention" — by
// dropping `~/.gsd/defaults.json` (no shell mutation) or exporting the env var —
// so the drift gate auto-prompts migration the first time gsd is invoked in any
// old-form repo, without per-repo opt-in. Upstream/test fixtures never set either,
// so their behavior is unchanged (opt-in).
function resolvePhaseIdConvention(cwd) {
  const repoConvention = readPhaseIdConventionFromDisk(cwd);
  if (repoConvention != null) return repoConvention;
  // Env var, when present, is authoritative for the install default and short-
  // circuits the file read (empty string = explicit "none", used by test runners).
  if (Object.prototype.hasOwnProperty.call(process.env, 'GSD_DEFAULT_PHASE_ID_CONVENTION')) {
    return (process.env.GSD_DEFAULT_PHASE_ID_CONVENTION || '').trim() || null;
  }
  // File fallback: install-level default at ~/.gsd/defaults.json.
  try {
    const p = path.join(os.homedir(), '.gsd', 'defaults.json');
    if (fs.existsSync(p)) {
      const obj = JSON.parse(fs.readFileSync(p, 'utf8'));
      return (obj.phase_id_convention || '').trim() || null;
    }
  } catch { /* unreadable/malformed → no install default */ }
  return null;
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

// ─── Finding #1: project_code inference (config project_code unset) ─────────
// When a clean-installed gsd opens a repo whose `.planning/config.json` has no
// `project_code` (e.g. design-desk), the migrator must INFER it instead of
// emitting an empty project segment (`### 02: Foo`, dir `02-foo`) and silently
// dropping the `[XX.NN]` identity. Cascade (Brandon, prefix-first):
//   1. existing phase-dir prefix → 2. repo dir-name initials → 3. git remote → 4. prompt

// Extract a leading uppercase project-code from a phase dir name, if present.
// Matches both D-20 one-hyphen (`DD-01-…`) and bracket dot-form (`DD.01-…`).
function _dirPrefixCode(dirName) {
  const m = /^([A-Z]{1,6})[.-]\d/.exec(dirName);
  return m ? m[1] : '';
}

// Cascade step 1: most common uppercase prefix across existing phase dirs.
// This is the strongest signal in a half-migrated repo. Returns '' if none.
function deriveCodeFromDirPrefix(dirs) {
  const counts = new Map();
  for (const d of dirs || []) {
    const code = _dirPrefixCode(d);
    if (code) counts.set(code, (counts.get(code) || 0) + 1);
  }
  let best = '';
  let bestN = 0;
  for (const [code, n] of counts) {
    if (n > bestN) { best = code; bestN = n; } // strict > → first-seen wins on tie
  }
  return best;
}

// Cascade step 2: initials of a repo dir name. Multi-word (hyphen/underscore/
// space) → first letter of each word; single word → first 4 chars uppercased
// (best-effort, user-overridable). Strips a trailing tmp-style random suffix
// (a final alnum token containing a digit) so temp checkouts don't pollute it.
function deriveCodeFromRepoName(name) {
  if (!name) return '';
  let words = String(name).split(/[-_\s]+/).filter(Boolean);
  if (words.length > 1) {
    const last = words[words.length - 1];
    if (/\d/.test(last) && /[a-z]/i.test(last)) words = words.slice(0, -1);
  }
  if (words.length === 0) return '';
  if (words.length === 1) return words[0].slice(0, 4).toUpperCase();
  return words.map(w => w[0]).join('').toUpperCase();
}

// Cascade step 3: initials from the git remote slug (no remote → '').
function deriveCodeFromGitRemote(cwd) {
  try {
    const url = execFileSync('git', ['config', '--get', 'remote.origin.url'], {
      cwd,
      encoding: 'utf8',
      stdio: ['pipe', 'pipe', 'pipe'],
    }).trim();
    if (!url) return '';
    const slug = url.replace(/\.git$/, '').replace(/[\/:]+$/, '').split(/[\/:]/).pop() || '';
    return deriveCodeFromRepoName(slug);
  } catch {
    return '';
  }
}

// Resolve project_code with the prefix-first cascade when config is unset.
// Returns { code, source } with source ∈ config|dir-prefix|repo-name|git-remote|none.
function resolveProjectCode(cwd, dirs) {
  const fromConfig = readProjectCodeFromDisk(cwd);
  if (fromConfig) return { code: fromConfig, source: 'config' };

  const fromPrefix = deriveCodeFromDirPrefix(dirs);
  if (fromPrefix) return { code: fromPrefix, source: 'dir-prefix' };

  const fromName = deriveCodeFromRepoName(path.basename(cwd));
  if (fromName) return { code: fromName, source: 'repo-name' };

  const fromRemote = deriveCodeFromGitRemote(cwd);
  if (fromRemote) return { code: fromRemote, source: 'git-remote' };

  return { code: '', source: 'none' };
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

// Gap 1: Milestone section marker detection — two supported forms:
//   A. `## vN.M` heading (e.g. `## v2.0`, `## v1.0.5`)
//   B. Bold list-marker `**[ANYCODE] vN.M — …**` or `**[ANYCODE] vN.M`
//      (e.g. `**[GSD] v1.0 — Project Code as Scope Marker**`)
// Captures the version string in group 1 (e.g. '2.0', '1.0').
const MILESTONE_SECTION_HEADING_RE = /^#{1,4}\s+(?:\[[^\]]+\]\s*)?(v\d+(?:\.\d+){1,2})(?:\s|$|[-—])/;
const MILESTONE_SECTION_BOLD_RE = /^\s*[\*\-]\s*\*\*\s*(?:\[[^\]]+\]\s*)?(v\d+(?:\.\d+){1,2})\b/;
// Also match bare `**[XX] vN.M — …**` (without list marker) for bold-bullet style
const MILESTONE_SECTION_BOLD_BARE_RE = /^\s*\*\*\s*(?:\[[^\]]+\]\s*)?(v\d+(?:\.\d+){1,2})\b/;

// Gap 1: Bold bullet phase entry — many real ROADMAPs list phases as bold bullets:
//   `- [ ] **[GSD] Phase 3: Name**` or `- [ ] **Phase 3: Name**` or `* **Phase 3: Name**`
// Captured groups: 1=phase-token, 2=name.
// Also used for plain phase list entries without bullet styling.
const BOLD_PHASE_ENTRY_RE = /^[\s\*\-]*(?:\[[ x~]\]\s*)?\*\*\s*(?:\[[^\]]+\]\s*)?(?:Phase\s+)?(\d+[A-Z]?(?:-\d+(?:\.\d+)*|(?:\.\d+)*))\s*:\s*([^*\n]+)/m;

// Gap 2: Canonical phase-artifact TYPE suffixes.
// Files ending in one of these TYPE patterns are phase artifacts subject to prefix normalization.
// Files without one of these suffixes are free-form docs — left unchanged.
// TYPE is the last hyphen-delimited token(s) before `.md` in a phase artifact filename.
const PHASE_ARTIFACT_TYPES = new Set([
  'PLAN', 'SUMMARY', 'CONTEXT', 'RESEARCH', 'PATTERNS', 'VALIDATION',
  'VERIFICATION', 'REVIEW', 'UI-REVIEW', 'EVAL-REVIEW', 'SECURITY', 'HUMAN-UAT',
  'DISCUSSION-LOG', 'DISCUSSION_LOG',
]);

// TYPE detection: returns the TYPE portion from a filename, or null if not a phase artifact.
// Accepts: `…-PLAN.md`, `…-SUMMARY.md`, `…-CONTEXT.md`, etc.
// Does NOT accept filenames that ARE a free-form doc (all-caps only, no phase-id prefix).
function detectArtifactType(fname) {
  // Must end in .md
  if (!fname.endsWith('.md')) return null;
  const base = fname.slice(0, -3); // strip .md
  // Extract the last hyphen-separated token and check if it's a TYPE
  const lastDash = base.lastIndexOf('-');
  if (lastDash < 0) return null;
  const maybType = base.slice(lastDash + 1).toUpperCase();
  // Handle compound types: DISCUSSION-LOG, ENHANCEMENT-ISSUE — check last two tokens too
  const secondDash = base.lastIndexOf('-', lastDash - 1);
  if (secondDash >= 0) {
    const compound = base.slice(secondDash + 1).toUpperCase();
    if (PHASE_ARTIFACT_TYPES.has(compound)) return compound;
  }
  return PHASE_ARTIFACT_TYPES.has(maybType) ? maybType : null;
}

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

// Swap the inline bold identity token in a ROADMAP status BULLET in place,
// preserving the bullet marker, checkbox, and ALL trailing prose. Converts
//   - [x] **[opt-bracket] [Phase ]{oldId}: {name}** — status prose…
// to
//   - [x] **[CK.MM] {token}: {name}** — status prose…
// (Bullets are list items, NOT section headings — converting them to `###`
// destroys structure, drops prose, and duplicates headings. Gap #3.)
function buildBracketBullet(rawLine, oldPhaseId, projectCode, milestonePadded, phaseToken) {
  const escId = oldPhaseId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  // group 1 = the bold-open `**` (+ any whitespace); skip an optional existing
  // `[bracket]` prefix and an optional `Phase ` keyword, then the id and colon.
  const tokenRe = new RegExp(`(\\*\\*\\s*)(?:\\[[^\\]]+\\]\\s*)?(?:Phase\\s+)?${escId}\\s*:`);
  const label = projectCode
    ? `[${projectCode}.${milestonePadded}] ${phaseToken}:`
    : `${phaseToken}:`;
  // Function replacement → the label is inserted literally (no `$` interpretation).
  return rawLine.replace(tokenRe, (_m, boldOpen) => `${boldOpen}${label}`);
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
//
// Gap 1: `sectionMilestoneVersion` (optional) — the vN.M milestone version from the enclosing
// ROADMAP section (e.g. '2.0' from `## v2.0` or `**[GSD] v2.0 — …`). When a bare-integer
// phase ID has no dot, the section milestone drives the milestone portion of the result.
// If sectionMilestoneVersion is absent, the bare integer is its own milestone (preserves
// existing behavior for ROADMAPs without section markers).
// Strip leading zeros from a phase token's top integer for comparison
// ('00.1' → '0.1', '999.1' → '999.1'). Used for sentinel dir matching.
function _normSentinelId(id) {
  const parts = String(id).split('.');
  parts[0] = parts[0].replace(/^0+(?=\d)/, '');
  return parts.join('.');
}

function migrateRoadmapPhaseId(phaseId, sectionMilestoneVersion) {
  if (!isValidPhaseId(phaseId)) return null;
  // Finding #3 (Brandon, reverses D-07's dir-naming exemption): sentinel-range
  // phases (0.x pre-work, 999.x backlog) migrate into the FULL bracket convention
  // with the milestone attached (section, else default 01), keeping the sentinel
  // token AS the phase token. The token still starts with 0/999, so
  // isSentinelPhaseId continues to flag it — only the dir naming becomes
  // convention-compliant; the insertion/backlog semantics are unchanged.
  if (isSentinelPhaseId(phaseId)) {
    let milestonePadded = '01';
    if (sectionMilestoneVersion) {
      const sectionMajor = sectionMilestoneVersion.match(/^(\d+)/)?.[1];
      if (sectionMajor) milestonePadded = sectionMajor.padStart(2, '0');
    }
    const parts = phaseId.split('.');
    const topPadded = parts[0].padStart(2, '0');
    const phaseToken = parts.length > 1 ? `${topPadded}.${parts.slice(1).join('.')}` : topPadded;
    return { milestonePadded, phaseToken, sentinel: true };
  }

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

  // Case 1: bare integer (e.g. '2', '3A') → the integer is the PHASE number.
  const bareM = phaseId.match(ROADMAP_LEGACY_RE);
  if (bareM) {
    const milestoneInt = bareM[1];
    const letter = bareM[2] || '';
    const phasePadded = milestoneInt.padStart(2, '0') + letter;

    // Milestone signal precedence:
    //   1. enclosing `## vN.M` section → milestone = section major (gap #2; real GSD
    //      v1.0 Phase 1 + Phase 2 both → milestone 01).
    if (sectionMilestoneVersion) {
      const sectionMajor = sectionMilestoneVersion.match(/^(\d+)/)?.[1];
      if (sectionMajor) {
        const milestonePadded = sectionMajor.padStart(2, '0');
        return { milestonePadded, phaseToken: phasePadded };
      }
    }
    //   2. no signal → DEFAULT milestone 01, the integer is the phase
    //      (Brandon 2026-05-22: single-milestone projects with sequential phases —
    //      `### Phase 5:` → `[UC.01] 05`, NOT a separate milestone per integer).
    return { milestonePadded: '01', phaseToken: phasePadded };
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

// Gap 2: Normalize a phase-artifact filename to the canonical Option-B on-disk form:
//   `{phase}[.{sub}](-{plan})?-{TYPE}.md`
// Strips any leading `{PROJECT}-` and any `{milestone}[.-]` component.
// The `canonicalPhaseToken` is the bare phase/subphase portion for the target dir
//   (e.g. '03' for phase 3, or '04.03' for subphase 4.3, or '01' for milestone-derived phase).
// Returns the normalized filename, or null if the file cannot/should not be renamed
// (free-form doc, already canonical, or no TYPE suffix detected).
//
// Recognized stale prefix forms (all must normalize to canonicalPhaseToken-…):
//   {PROJECT}-{M}.{P}(-{plan})?-{TYPE}.md   → {P}(-{plan})?-{TYPE}.md  (strip project + M.)
//   {PROJECT}-{M}.{P}-{TYPE}.md             → {P}-{TYPE}.md
//   {PROJECT}-{N}(-{plan})?-{TYPE}.md       → {N}(-{plan})?-{TYPE}.md  (bare int: N IS the phase)
//   {M}.{P}(-{plan})?-{TYPE}.md             → {P}(-{plan})?-{TYPE}.md  (strip M.)
//   {M}.{P}-{TYPE}.md                       → {P}-{TYPE}.md
//   {phase}(-{plan})?-{TYPE}.md             → already canonical (null)
//
// Free-form docs (e.g. ENHANCEMENT-ISSUE.md, CAREKIT-DOGFOOD-FINDINGS.md) have no numeric
// phase-id prefix; they are detected by the absence of a leading numeric token and left alone.
function normalizePhaseArtifactFileName(fname, canonicalPhaseToken, projectCode) {
  // Must end in .md and have a detectable TYPE
  const artifactType = detectArtifactType(fname);
  if (!artifactType) return null; // free-form doc or unknown type — leave unchanged

  const base = fname.slice(0, -3); // strip .md
  if (!base.toUpperCase().endsWith(artifactType)) return null;
  // Everything before the TYPE suffix (strip '-TYPE')
  const beforeType = base.slice(0, base.length - artifactType.length - 1);

  // Step 1: strip optional leading `{PROJECT}-` prefix
  let rest = beforeType;
  if (projectCode && rest.toUpperCase().startsWith(projectCode.toUpperCase() + '-')) {
    rest = rest.slice(projectCode.length + 1); // strip "PROJECT-"
  }

  // Step 2: rest = {prefix}{canonicalPhaseToken}(-{plan})?  or  {milestone}[.-]{phase}(-{plan})?
  // Check: does rest START with canonicalPhaseToken followed by end-of-string or '-' (plan sep)?
  //   → already in canonical form (phase+plan only, no milestone prefix)
  // Otherwise: strip the leading milestone prefix (digits + separator).
  //
  // canonical check: rest is exactly the token, or starts with '{token}-' (then a
  // plan number and/or slug follows). Must accept a trailing slug — `06-06-ack`
  // is canonical (phase 06, plan 06, slug ack); the prior `^{token}(-\d+)?$` form
  // rejected the slug and re-stripped the phase number on a second pass (gap #7).
  const isAlreadyCanonical = rest === canonicalPhaseToken
    || rest.startsWith(canonicalPhaseToken + '-');
  if (!isAlreadyCanonical) {
    // Strip milestone: rest starts with {digits}[.-]{...}
    // The milestone is ANY leading numeric segment followed by '.' or '-'.
    // After stripping, the remainder should start with canonicalPhaseToken.
    const milestoneStripMatch = rest.match(/^(\d+)[.-](.+)$/);
    if (milestoneStripMatch) {
      const afterMilestone = milestoneStripMatch[2];
      // Pad-tolerant compare (gap #9): the file's phase segment may be UNPADDED
      // (`03.1-CONTEXT.md` in a `CK.03-01` dir) while canonicalPhaseToken is padded
      // (`01`). Extract the leading phase token, pad each segment, and compare; on a
      // match, rebuild with the PADDED canonical token so the output is canonical.
      const tok = afterMilestone.match(/^(\d+(?:\.\d+)*)([A-Z]?)(.*)$/);
      let matched = false;
      if (tok) {
        const paddedTok = padPhaseToken(tok[1]) + (tok[2] || '');
        if (paddedTok === canonicalPhaseToken) {
          rest = canonicalPhaseToken + tok[3]; // tok[3] = '', '-{plan}', '-{plan}-{slug}', …
          matched = true;
        }
      }
      // Literal fallback (back-compat): afterMilestone already starts with the token.
      if (!matched && (
          afterMilestone === canonicalPhaseToken ||
          afterMilestone.startsWith(canonicalPhaseToken + '-') ||
          afterMilestone.startsWith(canonicalPhaseToken + '.'))) {
        rest = afterMilestone;
      }
      // Otherwise the file prefix doesn't match the expected canonical token —
      // leave it alone (might be a differently-structured file).
    }
    // Note: if no milestone to strip and rest != canonical, this file has an unexpected prefix —
    // return null (leave unchanged) to avoid misidentifying files.
    else if (rest !== canonicalPhaseToken && !rest.startsWith(canonicalPhaseToken + '-')) {
      return null;
    }
  }

  // Step 3: build normalized name
  const normalizedName = `${rest}-${artifactType}.md`;

  // Idempotence: if already canonical, return null
  if (normalizedName === fname) return null;

  return normalizedName;
}

// Compute internal file renames for a padded dir rename (existing phase-token-change path).
// Also used by the generalized normalizer — both old-style (preserving project prefix) and
// new-style (normalizing to canonical form) paths call this.
//
// When `normalizeToCanonical=true`, uses normalizePhaseArtifactFileName to produce
// the uniform Option-B file form (strips project+milestone prefix).
// When false (legacy), uses the old prefix-swap approach (backward compat for padding-drift path).
function computeInternalFileRenames(phaseDirAbs, dirName, oldPhaseId, newPhaseId, projectCode, normalizeToCanonical) {
  const renames = [];
  let entries;
  try { entries = fs.readdirSync(phaseDirAbs); } catch { return renames; }

  if (normalizeToCanonical) {
    // Gap 2: normalize every phase-artifact file to canonical form, stripping project+milestone.
    // canonicalPhaseToken is the bare phase portion (e.g. '04' not '02.04', no milestone).
    const canonicalPhaseToken = newPhaseId;
    for (const fname of entries) {
      let stat;
      try { stat = fs.statSync(path.join(phaseDirAbs, fname)); } catch { continue; }
      if (!stat.isFile()) continue;
      const newName = normalizePhaseArtifactFileName(fname, canonicalPhaseToken, projectCode);
      if (newName && newName !== fname) {
        renames.push({ phaseDir: dirName, from: fname, to: newName });
      }
    }
    return renames;
  }

  // Legacy: swap old phase-id prefix for new phase-id prefix (padding-drift path).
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

// Gap 1: Extract milestone version number from a ROADMAP milestone section marker line.
// Handles both forms:
//   A. `## vN.M` heading
//   B. `**[ANYCODE] vN.M — …**` bold bullet (with or without list marker `- ` / `* `)
// Returns the numeric milestone string (e.g. '2.0', '1.0') or null if not a milestone marker.
function extractMilestoneFromSectionLine(line) {
  let m;
  // Form A: heading with optional bracket prefix
  m = line.match(MILESTONE_SECTION_HEADING_RE);
  if (m) return m[1].slice(1); // strip leading 'v'
  // Form B: bold bullet with optional list marker
  m = line.match(MILESTONE_SECTION_BOLD_RE);
  if (m) return m[1].slice(1);
  // Form C: bare bold (no list marker)
  m = line.match(MILESTONE_SECTION_BOLD_BARE_RE);
  if (m) return m[1].slice(1);
  return null;
}

// Gap 1: Scan a ROADMAP string line-by-line to extract:
//   - heading-form phase entries (###/## Phase N:)
//   - bold-bullet-form phase entries (- [ ] **Phase N: Name** or **[GSD] Phase N: Name**)
// Tracks the current milestone section (from either ## vN.M or **[XX] vN.M — …** markers).
// Returns: Array of { hashes, phaseId, name, milestoneSectionVersion }
//   hashes: the leading markdown hashes (or null for bold-bullet entries — caller renders)
//   milestoneSectionVersion: '2.0' etc, or null if no section preceded
function scanRoadmapPhaseEntries(roadmap) {
  const entries = [];
  let currentMilestoneVersion = null; // e.g. '2.0' (the vN.M without the leading 'v')

  const lines = roadmap.split('\n');
  for (const line of lines) {
    // Check for milestone section marker — update current milestone context
    const mVersion = extractMilestoneFromSectionLine(line);
    if (mVersion !== null) {
      currentMilestoneVersion = mVersion;
      continue; // milestone markers are NOT phase entries
    }

    // Check for heading-form phase entry (### Phase N: Name or ### [GSD.02] N: Name)
    const headingMatch = line.match(/^(#{2,4})\s*(?:\[[^\]]+\]\s*)?(?:Phase\s+)?(\d+[A-Z]?(?:-\d+(?:\.\d+)*|(?:\.\d+)*))\s*:\s*([^\n]+)$/);
    if (headingMatch) {
      const fullLine = line;
      // Idempotence: skip headings already in NEW bracket form (`### [PROJECT.MM] …`,
      // bracket WITH a milestone dot). Old `### [GSD] Phase N` form (no dot) is NOT
      // skipped — it still needs migration (gap #2).
      if (/^#{2,4}\s*\[[A-Z]{1,6}\.\d+\]/.test(fullLine)) continue;
      entries.push({
        hashes: headingMatch[1],
        phaseId: headingMatch[2],
        name: headingMatch[3].trim(),
        milestoneSectionVersion: currentMilestoneVersion,
        isBoldBullet: false,
        rawLine: line,
      });
      continue;
    }

    // Check for bold-bullet-form phase entry:
    //   `- [ ] **[GSD] Phase N: Name**` or `- [ ] **Phase N: Name**` or `* **Phase N: Name**`
    // Must not be a milestone section marker (already caught above).
    // `(?:[^\s*\[\]]+\s+)?` tolerates a status MARKER between the bullet dash and
    // the bold open — e.g. `- ➡ **Phase 2.1:`, `- ✓ **Phase 2.5:` (gap #6).
    const boldMatch = line.match(/^[\s\*\-]*(?:\[[ x~]\]\s*)?(?:[^\s*\[\]]+\s+)?\*\*\s*(?:\[[^\]]+\]\s*)?(?:Phase\s+)?(\d+[A-Z]?(?:-\d+(?:\.\d+)*|(?:\.\d+)*))\s*:\s*([^*\n]+)/);
    if (boldMatch) {
      // Idempotence: skip bullets already in NEW bracket form (`**[PROJECT.MM] …`,
      // bracket WITH a milestone dot). Old `**[GSD] Phase N` form (no dot) is NOT
      // skipped — it still needs migration.
      if (/\*\*\s*\[[A-Z]{1,6}\.\d+\]/.test(line)) continue;
      entries.push({
        hashes: '###', // unused for bullets (in-place token swap), kept for shape parity
        phaseId: boldMatch[1],
        name: boldMatch[2].trim(),
        milestoneSectionVersion: currentMilestoneVersion,
        isBoldBullet: true,
        rawLine: line,
      });
    }
  }

  return entries;
}

// Gap 2: Scan already-migrated (bracket-form) dirs for files with stale prefixes.
// Returns array of { phaseDir, from, to } for all files that need normalization.
// Only touches dirs that are already in bracket form (XYZ.MM-PP-slug) — the dirs that
// still need renaming have their file renames handled in the ROADMAP-driven loop above.
function computeStalePrefixFileRenames(cwd, projectCode) {
  const phasesDir = path.join(cwd, '.planning', 'phases');
  if (!fs.existsSync(phasesDir)) return [];
  const renames = [];
  let dirEntries;
  try { dirEntries = fs.readdirSync(phasesDir, { withFileTypes: true }); } catch { return renames; }

  for (const entry of dirEntries) {
    if (!entry.isDirectory()) continue;
    const dirName = entry.name;
    // Only process bracket-form dirs (already migrated — XYZ.MM-PP-slug)
    if (!/^[A-Z]{1,6}\.\d+/.test(dirName)) continue;
    // Skip sentinel dirs
    const parsed = parsePhaseDirName(dirName);
    if (!parsed) continue;
    if (isSentinelPhaseId(parsed.phaseToken || parsed.phaseId)) continue;

    // The canonical phase token for files in this dir is the phaseToken (e.g. '04' or '04.03')
    const canonicalPhaseToken = parsed.phaseToken;
    const effectiveCode = parsed.projectCode || projectCode;

    const phaseDirAbs = path.join(phasesDir, dirName);
    const fileRenames = computeInternalFileRenames(
      phaseDirAbs, dirName, null, canonicalPhaseToken, effectiveCode, true
    );
    for (const fr of fileRenames) renames.push(fr);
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
// Only applies LITERAL dir-name swaps (e.g. "GSD-02.02-foo" → "GSD.02-02-foo").
// Does NOT apply bare phase-token regex replacements across free-text bodies —
// those over-fire on prose display examples (e.g. `[CK.02] 02.02-00` in CONTEXT docs).
// Literal dir-name tokens are long enough to be unique; bare token regexes are not safe.
function computeCrossRefBulkRewrites(cwd, paddingRenames) {
  if (paddingRenames.length === 0) return [];
  const planningRoot = path.join(cwd, '.planning');
  const literalSwaps = [];

  for (const r of paddingRenames) {
    literalSwaps.push({ old: r.from, new: r.to });
  }
  literalSwaps.sort((a, b) => b.old.length - a.old.length);

  const rewrites = [];
  for (const mdAbs of walkPlanningMdFiles(planningRoot)) {
    let content = fs.readFileSync(mdAbs, 'utf8');
    const original = content;
    for (const s of literalSwaps) content = content.split(s.old).join(s.new);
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

// ─── Finding #2: duplicate half-migrated dir collisions ─────────────────────
// A prior partial migration can leave both a bare `NN-slug` dir and a prefixed
// `XX-NN-slug` twin; both schedule a rename to the same canonical target. Pick
// the most-canonical survivor; collapse strict content-subset twins; refuse on
// any divergence rather than clobber data.

// Canonicality rank for survivor selection: bracket dot-form > hyphen-prefixed > bare.
function _canonicalityScore(dirName) {
  if (/^[A-Z]{1,6}\.\d/.test(dirName)) return 3; // already-bracket (e.g. DD.01-…)
  if (/^[A-Z]{1,6}-\d/.test(dirName)) return 2;  // D-20 hyphen-prefixed (DD-01-…)
  return 1;                                       // bare (01-…)
}

// Relative paths of every file under dirAbs (recursive). Missing dir → [].
function _listFilesRecursive(dirAbs) {
  const out = [];
  const walk = (rel) => {
    const abs = rel ? path.join(dirAbs, rel) : dirAbs;
    let entries;
    try { entries = fs.readdirSync(abs, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const childRel = rel ? path.join(rel, e.name) : e.name;
      if (e.isDirectory()) walk(childRel);
      else out.push(childRel);
    }
  };
  walk('');
  return out;
}

// Is subDir a strict content-subset of superDir? Every file in subDir must
// exist in superDir with byte-identical content. Returns the list of files that
// break the subset relation (empty list ⇒ clean subset).
function _subsetConflicts(subDirAbs, superDirAbs) {
  const conflicts = [];
  for (const rel of _listFilesRecursive(subDirAbs)) {
    const a = path.join(subDirAbs, rel);
    const b = path.join(superDirAbs, rel);
    let bufA;
    let bufB;
    try { bufA = fs.readFileSync(a); } catch { continue; }
    try { bufB = fs.readFileSync(b); } catch { conflicts.push(rel); continue; } // unique to subDir
    if (!bufA.equals(bufB)) conflicts.push(rel); // same name, divergent bytes
  }
  return conflicts;
}

// Group rename targets; for each N>1 collision pick a survivor and either
// collapse subset twins or record a divergence conflict. Returns filtered
// arrays plus { collapsedDirs, conflicts }. Pure-ish (reads file contents).
//
// INVARIANT — callers MUST refuse the migration when `conflicts` is non-empty.
// Only clean (subset) collisions are filtered out of the returned `dirsToRename`;
// divergent groups are left intact, so the returned plan can still contain
// duplicate-target entries that would collide on apply. cmdRoadmapUpgrade enforces
// this by returning an error before applyMigration whenever conflicts exist.
function resolveDirCollisions({ dirsToRename, internalFileRenames, crossRefRewrites, phasesDir }) {
  const byTarget = new Map();
  for (const r of dirsToRename) {
    if (!byTarget.has(r.to)) byTarget.set(r.to, []);
    byTarget.get(r.to).push(r.from);
  }

  const droppedDirs = new Set(); // source dir names removed from the plan
  const collapsedDirs = [];
  const conflicts = [];

  for (const [target, froms] of byTarget) {
    if (froms.length < 2) continue; // no collision

    // Survivor = most canonical; tie-break by file count (more complete), then name.
    const survivor = [...froms].sort((a, b) => {
      const s = _canonicalityScore(b) - _canonicalityScore(a);
      if (s !== 0) return s;
      const fc = _listFilesRecursive(path.join(phasesDir, b)).length
               - _listFilesRecursive(path.join(phasesDir, a)).length;
      if (fc !== 0) return fc;
      return a.localeCompare(b);
    })[0];

    const survivorAbs = path.join(phasesDir, survivor);
    const losers = froms.filter(f => f !== survivor);
    const divergent = [];
    for (const loser of losers) {
      const bad = _subsetConflicts(path.join(phasesDir, loser), survivorAbs);
      if (bad.length > 0) divergent.push({ dir: loser, files: bad });
    }

    if (divergent.length > 0) {
      conflicts.push({ target, survivor, divergent });
      continue; // leave the plan as-is; cmdRoadmapUpgrade refuses before applying
    }

    // Clean collapse: drop every subset loser, keep only the survivor's rename.
    for (const loser of losers) {
      droppedDirs.add(loser);
      collapsedDirs.push({ drop: loser, into: survivor, target });
    }
  }

  if (droppedDirs.size === 0) {
    return { dirsToRename, internalFileRenames, crossRefRewrites, collapsedDirs, conflicts };
  }

  // Strip dropped twins from every per-dir plan array.
  return {
    dirsToRename: dirsToRename.filter(r => !droppedDirs.has(r.from)),
    internalFileRenames: (internalFileRenames || []).filter(f => !droppedDirs.has(f.phaseDir)),
    crossRefRewrites: (crossRefRewrites || []).filter(r => !droppedDirs.has(r.oldRef)),
    collapsedDirs,
    conflicts,
  };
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

  // Read project_code for bracket heading EMIT. Finding #1: when config has no
  // project_code, infer it (prefix-first cascade) so the migration emits a real
  // `[XX.NN]` identity instead of an empty project segment. A non-config source
  // is surfaced as `inferredProjectCode` so --apply can persist it to config.
  const resolvedCode = resolveProjectCode(cwd, dirs);
  const projectCode = resolvedCode.code;

  // Collect rename plan from ROADMAP entries (source of truth per D-06).
  // Gap 1: Use line-by-line scanner that tracks milestone section context.
  // This handles both heading-form entries (###) and bold-bullet-form entries (- [ ] **Phase N:**).
  if (roadmap) {
    const phaseEntries = scanRoadmapPhaseEntries(roadmap);

    for (const h of phaseEntries) {
      // Gap 2: pass the enclosing `## vN.M` section milestone for ALL entries
      // (heading + bullet). For bare-integer phase IDs this drives the milestone
      // so a multi-phase milestone derives correctly (Phase 2 under v1.0 → milestone
      // 01, not 02). For all-dot IDs the section is ignored (milestone is the first
      // dotted segment), so this is a safe no-op there.
      const sectionMilestone = h.milestoneSectionVersion || null;
      const result = migrateRoadmapPhaseId(h.phaseId, sectionMilestone);
      if (result === null) continue;
      const { milestonePadded, phaseToken } = result;
      // Match the EXACT original line on both paths (h.rawLine preserves any
      // existing `[GSD]` bracket the reconstruction would otherwise drop — gap #2).
      // Bold bullets: in-place token swap (preserve structure + prose).
      // Heading-form: rewrite the whole heading to bracket form.
      const oldHeading = h.rawLine;
      const newHeading = h.isBoldBullet
        ? buildBracketBullet(h.rawLine, h.phaseId, projectCode, milestonePadded, phaseToken)
        : buildBracketHeading(h.hashes, projectCode, milestonePadded, phaseToken, h.name);
      roadmapEdits.push({
        oldHeading,
        newHeading,
        oldPhaseId: h.phaseId,
        newPhaseId: phaseToken,
        milestonePadded,
        isBoldBullet: h.isBoldBullet,
        sentinel: result.sentinel || false, // finding #3: sentinel-range entry
      });
    }
  }

  // Map each rename target to matching dirs on disk.
  // A dir is in-scope when its phase-ID portion exactly matches the legacy
  // ROADMAP id. ONLY applies to bare-integer ROADMAP headings.
  // Gap #5: a phase often has TWO ROADMAP entries (a summary bullet + a detail
  // heading) with the same oldPhaseId; without dedup the same dir gets scheduled
  // for rename twice → the second rename fails on apply (src already moved).
  const scheduledDirs = new Set();
  for (const edit of roadmapEdits) {
    // Only run dir-matching for bare-integer ROADMAP IDs.
    if (!ROADMAP_LEGACY_RE.test(edit.oldPhaseId)) continue;
    for (const dirName of dirs) {
      if (scheduledDirs.has(dirName)) continue; // already scheduled by an earlier edit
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
      const phaseToken = edit.newPhaseId || milestonePadded; // for bare-integer phase N, phase token = padded N
      const effectiveCode = parsed.projectCode || projectCode;
      const newDirName = buildBracketDirName(effectiveCode, milestonePadded, phaseToken, parsed.slug);

      if (dirName === newDirName) continue; // already migrated
      dirsToRename.push({ from: dirName, to: newDirName });
      scheduledDirs.add(dirName); // gap #5: don't re-schedule from a duplicate edit

      // Gap 2: normalize internal files for bare-int dirs using the canonical normalize path.
      // Use the OLD dirName for phaseDir — apply pipeline renames files BEFORE dirs,
      // so git mv must resolve against the pre-rename dir path.
      const phaseDirAbs = path.join(cwd, '.planning', 'phases', dirName);
      const fileRenames = computeInternalFileRenames(
        phaseDirAbs, dirName, parsed.phaseId, phaseToken, effectiveCode, true
      );
      for (const fr of fileRenames) internalFileRenames.push(fr);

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

  // ─── Finding #3: sentinel-range dir matching (0.x / 999.x) ─────────────
  // The bare-integer matcher above skips decimals and detectPaddingDrift skips
  // sentinels, so sentinel dirs need their own roadmap-driven match. Both bare
  // (`00.1-slug`) and prefixed (`GSD-999.1-slug`) source forms migrate to full
  // bracket form `{project}.{milestone}-{token}-{slug}` with the sentinel token
  // preserved. Idempotent: already-bracket dirs are skipped.
  for (const edit of roadmapEdits) {
    if (!edit.sentinel) continue;
    for (const dirName of dirs) {
      if (scheduledDirs.has(dirName)) continue;
      if (/^[A-Z]{1,6}\.\d/.test(dirName)) continue; // already bracket form
      const parsed = parsePhaseDirName(dirName);
      if (!parsed) continue;
      if (_normSentinelId(parsed.phaseId) !== _normSentinelId(edit.oldPhaseId)) continue;

      const effectiveCode = parsed.projectCode || projectCode;
      const newDirName = buildBracketDirName(effectiveCode, edit.milestonePadded, edit.newPhaseId, parsed.slug);
      if (dirName === newDirName) continue;
      dirsToRename.push({ from: dirName, to: newDirName });
      scheduledDirs.add(dirName);

      // Internal files already carry the canonical token prefix (`00.1-…`);
      // normalize is a no-op when already canonical (gap #7).
      const phaseDirAbs = path.join(cwd, '.planning', 'phases', dirName);
      const fileRenames = computeInternalFileRenames(
        phaseDirAbs, dirName, parsed.phaseId, edit.newPhaseId, effectiveCode, true
      );
      for (const fr of fileRenames) internalFileRenames.push(fr);

      for (const refFile of ['STATE.md', 'PROJECT.md']) {
        const refPath = path.join(cwd, '.planning', refFile);
        if (!fs.existsSync(refPath)) continue;
        if (fs.readFileSync(refPath, 'utf8').includes(dirName)) {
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
    // Gap 2 fix: normalize ALL internal files to canonical no-prefix form.
    // normalizeToCanonical=true strips both the project prefix AND the milestone
    // component, so `{PROJECT}-{M}.{P}-{plan}-TYPE.md` → `{P}-{plan}-TYPE.md` for
    // dotted milestone-prefixed dirs (not just bare-integer / Option-B dirs).
    // r.newPhaseId is the canonical phase token (e.g. '01' for GSD-02.01 → GSD.02-01).
    const effectiveCode = r.parsed.projectCode || projectCode;
    const fileRenames = computeInternalFileRenames(
      phaseDirAbs, r.from, r.oldPhaseId, r.newPhaseId, effectiveCode, true
    );
    for (const fr of fileRenames) internalFileRenames.push(fr);
  }
  const bulkRewrites = computeCrossRefBulkRewrites(cwd, paddingRenames);
  for (const r of bulkRewrites) crossRefBulkRewrites.push(r);

  // Gap 2: normalize stale-prefix files in already-migrated (bracket) dirs.
  // This catches dirs that were previously migrated but whose internal files
  // still carry stale project/milestone prefixes.
  const stalePrefixRenames = computeStalePrefixFileRenames(cwd, projectCode);
  for (const r of stalePrefixRenames) internalFileRenames.push(r);

  // Block 1 (D-23): orphan SUMMARY slug-matching.
  const orphanRenames = computeOrphanSummaryRenames(cwd);
  for (const r of orphanRenames) internalFileRenames.push(r);

  // Finding #2: resolve duplicate half-migrated dir collisions (two source dirs
  // → one canonical target). Collapses subset twins out of the plan; records
  // divergence conflicts for cmdRoadmapUpgrade to refuse on.
  const collisions = resolveDirCollisions({
    dirsToRename,
    internalFileRenames,
    crossRefRewrites,
    phasesDir: path.join(cwd, '.planning', 'phases'),
  });

  return {
    dirsToRename: collisions.dirsToRename,
    roadmapEdits,
    crossRefRewrites: collisions.crossRefRewrites,
    internalFileRenames: collisions.internalFileRenames,
    crossRefBulkRewrites,
    // Block 1 additions (D-23, Plan 12):
    frontmatterEdits,
    configKeyRemovals,
    // Finding #1: inferred project_code to persist on --apply (null when read
    // straight from config — nothing to write back).
    inferredProjectCode: resolvedCode.source === 'config' || !resolvedCode.code
      ? null
      : { code: resolvedCode.code, source: resolvedCode.source },
    // Finding #2: collapsed subset twins + unresolved divergence conflicts.
    collapsedDirs: collisions.collapsedDirs,
    collisionConflicts: collisions.conflicts,
  };
}

// ─── Apply phase: mutation primitives ────────────────────────────────────

function writeRoadmapEdits(cwd, edits) {
  if (edits.length === 0) return;
  const p = path.join(cwd, '.planning', 'ROADMAP.md');
  let content = fs.readFileSync(p, 'utf8');
  for (const e of edits) {
    // Function replacement so `$`-sequences in status prose are inserted literally.
    content = content.replace(e.oldHeading, () => e.newHeading);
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

// ─── Git-aware rename helper ─────────────────────────────────────────────

// Rename a file (or directory) using `git mv` when the source path is tracked
// in git, and `fs.renameSync` when it is untracked (e.g. gitignored .planning/).
// Decision is per-path so mixed tracked/untracked trees work file-by-file.
// Idempotent: if src === dst (same resolved path), this is a no-op.
function gitAwareRename(src, dst, cwd) {
  if (src === dst) return;
  // Check if the source path is tracked in git. Only the exit code matters —
  // suppress stdio so the probe's "pathspec did not match" stderr on untracked
  // paths is NOT inherited to the parent's fd 2 (would pollute JSON output).
  let isTracked = false;
  try {
    execFileSync('git', ['ls-files', '--error-unmatch', src], { cwd, stdio: 'ignore' });
    isTracked = true;
  } catch {
    isTracked = false;
  }
  if (isTracked) {
    execFileSync('git', ['mv', src, dst], { cwd, encoding: 'utf8' });
  } else {
    fs.renameSync(src, dst);
  }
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

  // ── Content-backup rollback support ──────────────────────────────────
  // Capture original content of every file we will modify BEFORE any write.
  // On error, we reverse completed renames then restore original file content.
  // This is required because git reset --hard cannot restore gitignored/untracked files.
  const contentBackup = new Map(); // absPath → original utf8 string
  const completedFileRenames = []; // { src, dst } in order completed
  const completedDirRenames = [];  // { src, dst } in order completed
  // Finding #2: subset twins are moved aside (not deleted) during the apply so a
  // mid-transaction fault can restore them; deleted only after success.
  const stagedRemovals = []; // { original, staged } absolute paths
  let stagingRoot = null;

  function backupFile(absPath) {
    if (contentBackup.has(absPath)) return;
    try { contentBackup.set(absPath, fs.readFileSync(absPath, 'utf8')); } catch { /* new file */ }
  }

  function rollbackContent() {
    // Reverse dir renames first (in reverse order) so that file paths resolve correctly
    for (let i = completedDirRenames.length - 1; i >= 0; i--) {
      const { src, dst } = completedDirRenames[i];
      try { fs.renameSync(dst, src); } catch { /* best-effort */ }
    }
    // Reverse internal file renames (in reverse order)
    for (let i = completedFileRenames.length - 1; i >= 0; i--) {
      const { src, dst } = completedFileRenames[i];
      try { fs.renameSync(dst, src); } catch { /* best-effort */ }
    }
    // Restore staged subset twins (Finding #2) to their original location.
    for (const { original, staged } of stagedRemovals) {
      try { fs.renameSync(staged, original); } catch { /* best-effort */ }
    }
    // Restore original content of every modified file
    for (const [absPath, original] of contentBackup.entries()) {
      try { fs.writeFileSync(absPath, original); } catch { /* best-effort */ }
    }
  }

  // Collect all files that will be content-modified
  const roadmapPath = path.join(cwd, '.planning', 'ROADMAP.md');
  if (plan.roadmapEdits && plan.roadmapEdits.length > 0) backupFile(roadmapPath);

  if (plan.crossRefBulkRewrites) {
    for (const r of plan.crossRefBulkRewrites) {
      backupFile(path.join(cwd, '.planning', r.file));
    }
  }
  if (plan.crossRefRewrites) {
    for (const r of plan.crossRefRewrites) {
      backupFile(path.join(cwd, '.planning', r.file));
    }
  }
  if (plan.frontmatterEdits) {
    const planningRoot = path.join(cwd, '.planning');
    for (const edit of plan.frontmatterEdits) {
      backupFile(path.join(planningRoot, edit.file));
    }
  }
  const configPath = path.join(cwd, '.planning', 'config.json');
  backupFile(configPath);

  // CRITICAL ORDER (see prior SUMMARY for rationale):
  // 1. Bulk cross-ref content rewrites FIRST
  // 2. Internal file renames
  // 3. Dir renames last
  // 4. ROADMAP heading edits + per-file cross-ref edits
  // 5. Config flag write
  // 6. git add -A (no-op when .planning/ is gitignored, that's fine)

  try {
    // Finding #2: move collapsed subset twins aside before any rename (reversible
    // via stagedRemovals). They're verified subsets of the survivor, so no data is
    // lost; staging keeps the apply atomic if a later step throws.
    if (plan.collapsedDirs && plan.collapsedDirs.length > 0) {
      stagingRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'gsd-collapse-'));
      for (const c of plan.collapsedDirs) {
        const original = path.join(phasesDir, c.drop);
        if (!fs.existsSync(original)) continue;
        const staged = path.join(stagingRoot, c.drop);
        fs.renameSync(original, staged);
        stagedRemovals.push({ original, staged });
      }
    }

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
        gitAwareRename(src, dst, cwd);
        completedFileRenames.push({ src, dst });
      }
    }

    for (const r of plan.dirsToRename) {
      const src = path.join(phasesDir, r.from);
      const dst = path.join(phasesDir, r.to);
      gitAwareRename(src, dst, cwd);
      completedDirRenames.push({ src, dst });
    }

    writeRoadmapEdits(cwd, plan.roadmapEdits);
    writeCrossRefRewrites(cwd, plan.crossRefRewrites);

    // 5. Config flag: --apply writes 'bracket' (WARNING 4 retarget — was 'milestone-prefixed')
    writeConfigFlag(cwd, 'phase_id_convention', 'bracket');
    // Finding #1: persist an inferred project_code so the identity is stable and
    // the cascade doesn't re-run on the next invocation.
    if (plan.inferredProjectCode && plan.inferredProjectCode.code) {
      writeConfigFlag(cwd, 'project_code', plan.inferredProjectCode.code);
    }
    if (plan.configKeyRemovals && plan.configKeyRemovals.length > 0) {
      applyConfigKeyRemovals(cwd, plan.configKeyRemovals);
    }

    try {
      execFileSync('git', ['add', '-A'], { cwd, encoding: 'utf8' });
    } catch {
      // git add -A may fail or be a no-op when .planning/ is gitignored; that is fine
    }

    // Finding #2: apply succeeded — the staged subset twins are now provably
    // redundant (their content lives in the renamed survivor), so delete them.
    if (stagingRoot) {
      try { fs.rmSync(stagingRoot, { recursive: true, force: true }); } catch { /* best-effort */ }
    }
  } catch (err) {
    rollbackContent();
    if (stagingRoot) {
      try { fs.rmSync(stagingRoot, { recursive: true, force: true }); } catch { /* best-effort */ }
    }
    throw err;
  }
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

  // Finding #2: refuse (dry-run AND apply) when half-migrated dup dirs diverge —
  // two source dirs collapse to one target but the non-survivor carries unique
  // or byte-differing files. Auto-collapsing would clobber data, so stop with an
  // actionable message instead.
  if (plan.collisionConflicts && plan.collisionConflicts.length > 0) {
    const detail = plan.collisionConflicts
      .map(c => `${c.target} ← ${c.divergent.map(d => `${d.dir} (diverging: ${d.files.join(', ')})`).join('; ')}`)
      .join(' | ');
    return output({
      success: false,
      error: `duplicate phase dirs collide on a single target with divergent content — resolve by hand before migrating: ${detail}`,
      collisions: plan.collisionConflicts,
    }, raw);
  }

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
      dirsCollapsed: (plan.collapsedDirs || []).length,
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
    // Resolve convention with the install-level default fallback: a repo opts in
    // via its own config, OR the install declares bracket as the default via
    // GSD_DEFAULT_PHASE_ID_CONVENTION (so the gate auto-prompts migration on the
    // first invoke in any old-form repo). Un-opted-in + no install default → silent.
    const currentConvention = resolvePhaseIdConvention(cwd);

    // D-09 + D-22: gate fires ONLY when the effective convention is bracket.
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
      'Migrate (dry-run by default; add --apply to commit), then verify:',
      '  gsd-tools roadmap upgrade --convention bracket            # preview',
      '  gsd-tools roadmap upgrade --convention bracket --apply    # migrate',
      '  gsd-tools roadmap validate                                # check / clean',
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
  // GSD-02.02 gap #1: exported for stderr-suppression regression test
  gitAwareRename,
  // Install-level default convention resolver (auto-prompt enabler)
  resolvePhaseIdConvention,
  // Finding #1: project_code inference cascade (config unset → infer + write back)
  resolveProjectCode,
  deriveCodeFromDirPrefix,
  deriveCodeFromRepoName,
  deriveCodeFromGitRemote,
  // Finding #2: duplicate half-migrated dir collision resolution
  resolveDirCollisions,
};
