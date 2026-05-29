/**
 * Shared query helpers — cross-cutting utility functions used across query modules.
 *
 * Ported from get-shit-done/bin/lib/core.cjs and state.cjs.
 * Provides phase name normalization, path handling, regex escaping,
 * and STATE.md field extraction.
 *
 * @example
 * ```typescript
 * import { normalizePhaseName, planningPaths } from './helpers.js';
 *
 * normalizePhaseName('9');     // '09'
 * normalizePhaseName('CK-01'); // '01'
 *
 * const paths = planningPaths('/project');
 * // { planning: '/project/.planning', state: '/project/.planning/STATE.md', ... }
 * ```
 */

import { join, dirname, relative, resolve, isAbsolute, normalize, sep as pathSep } from 'node:path';
import { realpath } from 'node:fs/promises';
import { existsSync, statSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { GSDError, ErrorClassification } from '../errors.js';
export { SUPPORTED_RUNTIMES, type Runtime } from '../model-catalog.js';
import { SUPPORTED_RUNTIMES, type Runtime } from '../model-catalog.js';
import { workspacePlanningPaths, resolveWorkspaceContext, type PlanningPaths } from './workspace.js';
export { stateExtractField } from './state-document.js';
import { relPlanningPath, validateWorkstreamName } from '../workstream-utils.js';
import { generatePhaseSlug } from './phase-lifecycle-policy.js';

// ─── Runtime-aware agents directory resolution ─────────────────────────────

function expandTilde(p: string): string {
  return p.startsWith('~/') || p === '~' ? join(homedir(), p.slice(1)) : p;
}

/**
 * Resolve the per-runtime config directory, mirroring
 * `bin/install.js:getGlobalDir()`. Agents live at `<configDir>/agents`.
 */
export function getRuntimeConfigDir(runtime: Runtime): string {
  switch (runtime) {
    case 'claude':
      return process.env.CLAUDE_CONFIG_DIR
        ? expandTilde(process.env.CLAUDE_CONFIG_DIR)
        : join(homedir(), '.claude');
    case 'opencode':
      if (process.env.OPENCODE_CONFIG_DIR) return expandTilde(process.env.OPENCODE_CONFIG_DIR);
      if (process.env.OPENCODE_CONFIG) return dirname(expandTilde(process.env.OPENCODE_CONFIG));
      if (process.env.XDG_CONFIG_HOME) return join(expandTilde(process.env.XDG_CONFIG_HOME), 'opencode');
      return join(homedir(), '.config', 'opencode');
    case 'kilo':
      if (process.env.KILO_CONFIG_DIR) return expandTilde(process.env.KILO_CONFIG_DIR);
      if (process.env.KILO_CONFIG) return dirname(expandTilde(process.env.KILO_CONFIG));
      if (process.env.XDG_CONFIG_HOME) return join(expandTilde(process.env.XDG_CONFIG_HOME), 'kilo');
      return join(homedir(), '.config', 'kilo');
    case 'gemini':
      return process.env.GEMINI_CONFIG_DIR ? expandTilde(process.env.GEMINI_CONFIG_DIR) : join(homedir(), '.gemini');
    case 'codex':
      return process.env.CODEX_HOME ? expandTilde(process.env.CODEX_HOME) : join(homedir(), '.codex');
    case 'copilot':
      return process.env.COPILOT_CONFIG_DIR ? expandTilde(process.env.COPILOT_CONFIG_DIR) : join(homedir(), '.copilot');
    case 'antigravity':
      return process.env.ANTIGRAVITY_CONFIG_DIR ? expandTilde(process.env.ANTIGRAVITY_CONFIG_DIR) : join(homedir(), '.gemini', 'antigravity');
    case 'cursor':
      return process.env.CURSOR_CONFIG_DIR ? expandTilde(process.env.CURSOR_CONFIG_DIR) : join(homedir(), '.cursor');
    case 'windsurf':
      return process.env.WINDSURF_CONFIG_DIR ? expandTilde(process.env.WINDSURF_CONFIG_DIR) : join(homedir(), '.codeium', 'windsurf');
    case 'augment':
      return process.env.AUGMENT_CONFIG_DIR ? expandTilde(process.env.AUGMENT_CONFIG_DIR) : join(homedir(), '.augment');
    case 'trae':
      return process.env.TRAE_CONFIG_DIR ? expandTilde(process.env.TRAE_CONFIG_DIR) : join(homedir(), '.trae');
    case 'qwen':
      return process.env.QWEN_CONFIG_DIR ? expandTilde(process.env.QWEN_CONFIG_DIR) : join(homedir(), '.qwen');
    case 'codebuddy':
      return process.env.CODEBUDDY_CONFIG_DIR ? expandTilde(process.env.CODEBUDDY_CONFIG_DIR) : join(homedir(), '.codebuddy');
    case 'cline':
      return process.env.CLINE_CONFIG_DIR ? expandTilde(process.env.CLINE_CONFIG_DIR) : join(homedir(), '.cline');
    case 'hermes':
      return process.env.HERMES_HOME ? expandTilde(process.env.HERMES_HOME) : join(homedir(), '.hermes');
    default:
      throw new Error(`Unknown runtime: ${String(runtime)}`);
  }
}

/**
 * Detect the invoking runtime using issue #2402 precedence:
 *   1. `GSD_RUNTIME` env var
 *   2. `config.runtime` field (from `.planning/config.json` when loaded)
 *   3. Fallback to `'claude'`
 *
 * Unknown values fall through to the next tier rather than throwing, so
 * stale env values don't hard-block workflows.
 */
export function detectRuntime(config?: { runtime?: unknown }): Runtime {
  const envValue = process.env.GSD_RUNTIME;
  if (envValue && (SUPPORTED_RUNTIMES as readonly string[]).includes(envValue)) {
    return envValue as Runtime;
  }
  const configValue = config?.runtime;
  if (typeof configValue === 'string' && (SUPPORTED_RUNTIMES as readonly string[]).includes(configValue)) {
    return configValue as Runtime;
  }
  return 'claude';
}

/**
 * Resolve the GSD agents directory for a given runtime.
 *
 * Precedence:
 *   1. `GSD_AGENTS_DIR` — explicit SDK override (wins over runtime selection)
 *   2. `<getRuntimeConfigDir(runtime)>/agents` — installer-parity default
 *
 * Defaults to Claude when no runtime is passed, matching prior behavior
 * (see `init-runner.ts`, which is Claude-only by design).
 */
export function resolveAgentsDir(runtime: Runtime = 'claude'): string {
  if (process.env.GSD_AGENTS_DIR) return process.env.GSD_AGENTS_DIR;
  return join(getRuntimeConfigDir(runtime), 'agents');
}

/**
 * Resolve the runtime-global skills base directory.
 *
 * Most runtimes store global skills under `<configDir>/skills`.
 * `cline` is rules-based and has no global skills directory.
 */
export function resolveGlobalSkillsBase(runtime: Runtime): string | null {
  if (runtime === 'cline') return null;
  return join(getRuntimeConfigDir(runtime), 'skills');
}

/**
 * Render a human-readable runtime-global skills base path.
 * Uses `~` when the path lives under the current home dir.
 * Returns a displayable string for unsupported runtimes (never null).
 */
export function renderGlobalSkillsBaseDisplayPath(runtime: Runtime): string {
  const base = resolveGlobalSkillsBase(runtime);
  if (!base) return `(${runtime} does not use a skills directory)`;
  const home = homedir();
  const homeWithSep = home.endsWith(pathSep) ? home : `${home}${pathSep}`;
  return (base === home || base.startsWith(homeWithSep)) ? `~${base.slice(home.length)}` : base;
}

/** Resolve one runtime-global skill directory, or `null` when unsupported. */
export function resolveGlobalSkillDir(runtime: Runtime, skillName: string): string | null {
  const base = resolveGlobalSkillsBase(runtime);
  if (base === null) return null;
  const candidate = resolve(base, skillName);
  const rel = relative(base, candidate);
  if (!skillName || rel.startsWith('..') || isAbsolute(rel)) return null;
  return candidate;
}

/** Resolve the canonical SKILL.md path for one runtime-global skill. */
export function resolveGlobalSkillMarkdownPath(runtime: Runtime, skillName: string): string | null {
  const dir = resolveGlobalSkillDir(runtime, skillName);
  if (dir === null) return null;
  return join(dir, 'SKILL.md');
}

/**
 * Render a human-readable global skill path for warnings.
 * Uses `~` when the path lives under the current home dir.
 */
export function renderGlobalSkillDisplayPath(runtime: Runtime, skillName: string): string {
  const dir = resolveGlobalSkillDir(runtime, skillName);
  if (!dir) return `(${runtime} does not use a skills directory)`;
  const home = homedir();
  const homeWithSep = home.endsWith(pathSep) ? home : `${home}${pathSep}`;
  return (dir === home || dir.startsWith(homeWithSep)) ? `~${dir.slice(home.length)}` : dir;
}

// ─── Types ──────────────────────────────────────────────────────────────────

/** Paths to common .planning files. */
export type { PlanningPaths } from './workspace.js';

// ─── escapeRegex ────────────────────────────────────────────────────────────

/**
 * Escape regex special characters in a string.
 *
 * @param value - String to escape
 * @returns String with regex special characters escaped
 */
export function escapeRegex(value: string): string {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// ─── normalizePhaseName ─────────────────────────────────────────────────────

/**
 * Normalize a phase identifier to a canonical form.
 *
 * Strips optional project code prefix (e.g., 'CK-01' -> '01'),
 * pads numeric part to 2 digits, preserves letter suffix and decimal parts.
 *
 * @param phase - Phase identifier string
 * @returns Normalized phase name
 */
export function normalizePhaseName(phase: string): string {
  const str = String(phase);
  // GSD.02-04 D-IDENT Task 1: accept the canonical dir form `{PROJECT}.{MM}-{phase}`
  // (e.g. `GSD.02-04` -> `04`, `GSD.02-04.02` -> `04.02`). The `.` in the bracket
  // prefix defeats the legacy `[A-Z]{1,6}-` strip below, so route it through the
  // shared dir-token parser first. The milestone (`02`) lives in the prefix and is
  // intentionally dropped here — callers recover it via getMilestoneFromPhaseId.
  const bracketDir = str.match(/^[A-Z]{1,6}\.\d+-/i);
  // GSD.02-04 D-IDENT Task 2: a bare two-segment numeric id `{MM}-{phase}` (no
  // project prefix) is AMBIGUOUS — it collides with the `{phase}-{plan}` plan-file
  // notation (e.g. `02-04-PLAN.md` = phase 02 / plan 04). Reject explicitly rather
  // than silently truncating to the leading integer. Anchored both ends so dir-
  // shaped values (`02-04-slug`) and qualified forms (`GSD.02-04`) are unaffected.
  const bareMilestonePhase = !bracketDir && /^\d+-\d+(?:\.\d+)*$/.test(str);
  if (bareMilestonePhase) {
    const [first, second] = str.split('-', 2);
    throw new GSDError(
      `Ambiguous phase id '${str}' - use a milestone-qualified id (e.g. 'GSD.${first}-${second}') or the bare active-milestone phase '${second}'`,
      ErrorClassification.Validation,
    );
  }
  const stripped = bracketDir
    ? extractPhaseToken(str)
    // Strip optional project_code prefix (e.g., 'CK-01' -> '01')
    : str.replace(/^[A-Z]{1,6}-(?=\d)/, '');
  // Standard numeric phases: 1, 01, 12A, 12.1
  const match = stripped.match(/^(\d+)([A-Z])?((?:\.\d+)*)/i);
  if (match) {
    const padded = match[1].padStart(2, '0');
    const letter = match[2] ? match[2].toUpperCase() : '';
    const decimal = match[3] || '';
    return padded + letter + decimal;
  }
  // Custom phase IDs (e.g. PROJ-42, AUTH-101): return as-is
  return str;
}

// ─── SENTINEL_RANGES / isSentinelPhaseId ────────────────────────────────────

/**
 * Sentinel top-integer ranges that are explicitly outside the milestone
 * numbering scheme.
 *
 * Per Phase 2.01 D-07:
 *   - `0.NN`   → research spikes / pre-milestone exploration
 *   - `999.NN` → backlog (carekit precedent — `Phase 999.1` etc.)
 *
 * `getMilestoneFromPhaseId` returns `null` for any phase ID whose top
 * integer falls in this set; milestone-filtering call sites skip them
 * when computing "current milestone phases."
 */
export const SENTINEL_RANGES: ReadonlySet<number> = new Set([0, 999]);

/**
 * Return true when the phase ID's top integer falls in `SENTINEL_RANGES`.
 *
 * Calls `normalizePhaseName` internally first (Pitfall 5 guard — unpadded
 * ROADMAP forms like `'999.1'` and prefixed forms like `'GSD-999.1'` are
 * accepted). Empty / non-matching input returns `false`.
 *
 * @param phaseId - Phase ID string in any accepted form
 * @returns `true` if the top integer is 0 or 999, else `false`
 */
export function isSentinelPhaseId(phaseId: string): boolean {
  const normalized = normalizePhaseName(String(phaseId));
  const match = normalized.match(/^(\d+)/);
  if (!match) return false;
  return SENTINEL_RANGES.has(parseInt(match[1]!, 10));
}

// ─── getMilestoneFromPhaseId ────────────────────────────────────────────────

/**
 * Derive the milestone version string from a phase ID.
 *
 * Top-integer rule (Phase 2.01 D-08): the top decimal-prefix integer of the
 * phase ID determines milestone membership regardless of decimal depth.
 *   - `'2.01'`  → `'v2.0'`
 *   - `'2.1'`   → `'v2.0'` (unpadded ROADMAP form normalized internally)
 *   - `'2.4.1'` → `'v2.0'` (deep decomposition; top integer wins)
 *   - `'GSD-2.01'` → `'v2.0'` (project_code prefix stripped)
 *
 * **Active-milestone override** (Phase 2.01 Finding I, 2026-05-18): the
 * `.0` minor in the derived form is a SIMPLIFICATION — projects using
 * non-`.0` milestone markers (e.g. `'v2.1'` as a planned sub-cycle) are
 * fully conformant with GSD's manual `milestone:` field convention. When
 * `activeMilestone` is provided AND its major matches the phase ID's top
 * integer, this helper returns `activeMilestone` verbatim so non-`.0`
 * milestones flow through correctly. Otherwise it falls back to the
 * derived `vM.0` form (full backwards compat — callers that don't pass
 * the optional arg see unchanged behavior).
 *
 *   - `getMilestoneFromPhaseId('2.01', 'v2.1')`   → `'v2.1'`
 *   - `getMilestoneFromPhaseId('2.01', 'v2.0.5')` → `'v2.0.5'`
 *   - `getMilestoneFromPhaseId('3.01', 'v2.1')`   → `'v3.0'` (top-integer
 *     mismatch falls back to derived)
 *
 * Returns `null` for sentinel ranges per D-07 (`999.NN` backlog, `0.NN`
 * research spikes) and for empty / non-matching input — regardless of
 * `activeMilestone`.
 *
 * Calls `normalizePhaseName` internally first (Pitfall 5 guard — callers
 * never need to pre-normalize).
 *
 * @param phaseId - Phase ID string in any accepted form
 * @param activeMilestone - Optional active milestone marker from STATE.md
 *   (e.g. `'v2.1'`). When provided and its major matches the phase ID's
 *   top integer, returned verbatim instead of derived `vM.0`.
 * @returns `vM.minor` form when `activeMilestone` matches, `v{N}.0` for
 *   in-band derived, `null` for sentinel / empty input
 */
export function getMilestoneFromPhaseId(
  phaseId: string,
  activeMilestone?: string,
): string | null {
  const normalized = normalizePhaseName(String(phaseId));
  if (isSentinelPhaseId(normalized)) return null;
  const match = normalized.match(/^(\d+)/);
  if (!match) return null;
  const topInt = parseInt(match[1]!, 10);
  // Active-milestone override: when caller passes the active milestone marker
  // (e.g. STATE.md's `milestone:` field) AND its major matches the phase's
  // top integer, return it verbatim. Handles non-`.0` milestones like 'v2.1'
  // that current convention permits in the manual field but the derived form
  // can't express.
  if (activeMilestone) {
    const amMatch = String(activeMilestone).match(/^v(\d+)(?:\.\d+(?:\.\d+)?)?$/i);
    if (amMatch && parseInt(amMatch[1]!, 10) === topInt) {
      return activeMilestone;
    }
  }
  return `v${topInt}.0`;
}

// ─── getPhaseDirFromPhaseId ─────────────────────────────────────────────────

/**
 * Compute the canonical phase directory name from a phase ID.
 *
 * Mirrors `computeExpectedPhaseDirName` in `init.ts:127` but is public for
 * downstream consumers (statusline, migration tool, handoff disclosure).
 *
 * **GSD-02.02 (Bracket model, 2026-05-21): Option-B on-disk form.**
 * The D-20 one-hyphen flip is REVERTED. The milestone integer is lifted OUT
 * of the phase token and placed into the project prefix. The phase token
 * itself stays ALL-DOT (e.g. `02.01`, `02.04.03`) — no internal hyphen.
 *
 * On-disk form: `{projectCode}.{milestone}-{allDotPhaseToken}-{slug}`
 *   - `('2.1', 'foo bar', 'CK')` → `'CK.02-02.01-foo-bar'`
 *   - `('2.1', 'foo bar', '')` → `'02.01-foo-bar'` (no project code, no milestone prefix)
 *   - `('2.1', null, '')` → `'02.01'` (bare all-dot token, Assumption A2)
 *   - `('2.4.3', null, '')` → `'02.04.03'` (all dots preserved, NO hyphen flip)
 *   - `('2.4.3.7', null, '')` → `'02.04.03.07'` (deeper levels all-dot)
 *   - Slug computation failure returns `null` (e.g. all non-alphanumeric
 *     phaseName collapsing to empty).
 *
 * **Internal canonical form:** `normalizePhaseName` emits all-dot (e.g.
 * `02.04.03`). The milestone is extracted from the LEADING integer of that
 * all-dot token and placed in the prefix — the phase token itself is the
 * FULL all-dot form (milestone stays as part of it, not stripped). This is
 * the EMIT side of the translation layer (2 sites: migrator EMIT + display
 * RENDER per CONTEXT decision).
 *
 * **Security (STRIDE Tampering — Path Traversal):** This helper returns a
 * string; it does NOT construct filesystem paths. Callers that join the
 * result to a FS path MUST validate against `../` and path separators
 * before doing so (see `assertSafePhaseDirName` in `phase-lifecycle-policy.ts`).
 *
 * @param phaseId - Phase ID string in any accepted form (`'2-01'`, `'2.01'`, `'2.1'`, `'GSD-2.01'`)
 * @param phaseName - Optional human-readable phase name (kebab-cased internally)
 * @param projectCode - Optional project code prefix (e.g. `'GSD'`, `'CK'`)
 * @returns Canonical bracket-form dir name, bare all-dot phase token (if `phaseName` is null),
 *          or `null` if slug cannot be derived from a non-null `phaseName`
 */
export function getPhaseDirFromPhaseId(
  phaseId: string,
  phaseName: string | null = null,
  projectCode: string = '',
): string | null {
  // Step 1: Normalize the input. normalizePhaseName strips project_code prefix,
  // pads the leading integer, and returns all-dot form (e.g. `02.04.03`).
  // The internal canonical deliberately stays all-dot so that ROADMAP-regex
  // callers (D-21/Plan 13 phaseMarkdownRegexSource) are unaffected.
  //
  // BACKWARDS COMPAT: accept both legacy all-dot ('2.4.3') and D-20
  // one-hyphen ('2-4.3') input — normalizePhaseName strips the project_code
  // prefix but passes digits through; we pre-normalize the hyphen separator
  // to a dot so normalizePhaseName sees a consistent form.
  const normalized = String(phaseId).replace(/^([A-Z]{1,6}-)?(\d+)-(\d)/, (_m, code, mil, sub) => {
    const pfx = code ?? '';
    return `${pfx}${mil}.${sub}`;
  });
  const topPadded = normalizePhaseName(normalized);

  // Step 2: Pad each single-digit sub-decimal segment to 2 digits (`.1` → `.01`).
  // Leave segments that are already 2+ digits alone (no widening past 2).
  // e.g. `02.4.3` → `02.04.03`
  const allDotPadded = topPadded.replace(
    /\.(\d+)/g,
    (_m, digits: string) => `.${digits.padStart(2, '0')}`,
  );

  // Step 3 (bracket model, GSD-02.02): NO flip. The allDotPadded IS the phase
  // token in the on-disk dir name. The milestone (leading int of allDotPadded)
  // is copied into the project prefix when projectCode is set.
  //
  // Assembly:
  //   - phaseName=null → return bare allDotPadded (e.g. '02.01')
  //   - projectCode empty → '{allDotPadded}-{slug}' (e.g. '02.01-foo-bar')
  //   - projectCode set → derive milestone from allDotPadded's leading int;
  //     emit '{projectCode}.{milestonePadded}-{allDotPadded}-{slug}'
  //     e.g. 'CK.02-02.01-foo-bar'
  if (!phaseName) return allDotPadded;
  const slug = generatePhaseSlug(phaseName);
  if (!slug) return null;
  if (!projectCode) return `${allDotPadded}-${slug}`;
  const milestoneMatch = allDotPadded.match(/^(\d+)/);
  const milestone = milestoneMatch ? milestoneMatch[1]!.padStart(2, '0') : '00';
  return `${projectCode}.${milestone}-${allDotPadded}-${slug}`;
}

// ─── getPhaseDisplayLabel ───────────────────────────────────────────────────

/**
 * Render the human-facing phase label for banners and agent descriptions.
 *
 * **GSD-02.02 (Bracket model, 2026-05-21):** Signature change — second
 * parameter renamed to `projectCodeWithMilestone` (option c, LOCKED).
 * The caller passes the already-joined `project.milestone` string (e.g.
 * `'CK.02'`, `'GSD.02'`). The function emits `[CK.02] 02.01` — the
 * milestone IS inside the bracket.
 *
 * The bracket-model phase token (`02.01`) does NOT contain the milestone,
 * so it cannot be derived internally — the caller MUST provide the full
 * `project.milestone` prefix. Callers that previously passed a bare
 * `projectCode` (e.g. `'GSD'`) must now pass `projectCode + '.' + milestone`
 * (e.g. `'GSD.02'`). Known affected callers:
 *   - `hooks/gsd-statusline.js` (Plan 03 retarget — already computes the
 *     `[GSD.02]` milestone bracket at lines 272-302, use that value here)
 *   - Any banner-render site passing `s.projectCode` — update to
 *     `s.projectCode + '.' + milestoneInt` where milestoneInt is the
 *     2-digit padded integer from the milestone string.
 *
 * **Output form:** `[${projectCodeWithMilestone}] ${canonicalId}` when
 * projectCodeWithMilestone is a non-empty string; `${canonicalId}` otherwise.
 *
 * **No literal "Phase" word** in the output.
 *
 * @example
 * ```typescript
 * getPhaseDisplayLabel('2.1', 'CK.02')   // '[CK.02] 02.01'
 * getPhaseDisplayLabel('2.4.3', 'CK.02') // '[CK.02] 02.04.03'
 * getPhaseDisplayLabel('2.1', '')        // '02.01'
 * getPhaseDisplayLabel('2.1')            // '02.01'
 * ```
 *
 * @param phaseId - Phase ID in any accepted form ('2-01', '2.01', '2.1', 'GSD-2.01')
 * @param projectCodeWithMilestone - Already-joined 'project.milestone' string
 *   (e.g. 'GSD.02', 'CK.02'). Empty or omitted → no bracket prefix.
 * @returns Display label string — never contains the literal word "Phase"
 */
export function getPhaseDisplayLabel(phaseId: string, projectCodeWithMilestone: string = ''): string {
  // Delegate to getPhaseDirFromPhaseId(phaseId, null, '') which returns
  // the bracket-model all-dot canonical phase token (e.g. '02.01', '02.04.03').
  // The return type is string|null but with phaseName=null the slug branch is
  // never entered, so the result is always a string. We cast for TypeScript.
  const canonicalId = getPhaseDirFromPhaseId(phaseId, null, '') as string;
  return projectCodeWithMilestone ? `[${projectCodeWithMilestone}] ${canonicalId}` : canonicalId;
}

// ─── comparePhaseNum ────────────────────────────────────────────────────────

/**
 * Compare two phase directory names for sorting.
 *
 * Handles numeric, letter-suffixed, and decimal phases.
 * Falls back to string comparison for custom IDs.
 *
 * @param a - First phase directory name
 * @param b - Second phase directory name
 * @returns Negative if a < b, positive if a > b, 0 if equal
 */
export function comparePhaseNum(a: string, b: string): number {
  // Strip optional project_code prefix before comparing
  const sa = String(a).replace(/^[A-Z]{1,6}-/, '');
  const sb = String(b).replace(/^[A-Z]{1,6}-/, '');
  const pa = sa.match(/^(\d+)([A-Z])?((?:\.\d+)*)/i);
  const pb = sb.match(/^(\d+)([A-Z])?((?:\.\d+)*)/i);
  // If either is non-numeric (custom ID), fall back to string comparison
  if (!pa || !pb) return String(a).localeCompare(String(b));
  const intDiff = parseInt(pa[1], 10) - parseInt(pb[1], 10);
  if (intDiff !== 0) return intDiff;
  // No letter sorts before letter: 12 < 12A < 12B
  const la = (pa[2] || '').toUpperCase();
  const lb = (pb[2] || '').toUpperCase();
  if (la !== lb) {
    if (!la) return -1;
    if (!lb) return 1;
    return la < lb ? -1 : 1;
  }
  // Segment-by-segment decimal comparison: 12A < 12A.1 < 12A.1.2 < 12A.2
  const aDecParts = pa[3] ? pa[3].slice(1).split('.').map(p => parseInt(p, 10)) : [];
  const bDecParts = pb[3] ? pb[3].slice(1).split('.').map(p => parseInt(p, 10)) : [];
  const maxLen = Math.max(aDecParts.length, bDecParts.length);
  if (aDecParts.length === 0 && bDecParts.length > 0) return -1;
  if (bDecParts.length === 0 && aDecParts.length > 0) return 1;
  for (let i = 0; i < maxLen; i++) {
    const av = Number.isFinite(aDecParts[i]) ? aDecParts[i] : 0;
    const bv = Number.isFinite(bDecParts[i]) ? bDecParts[i] : 0;
    if (av !== bv) return av - bv;
  }
  return 0;
}

// ─── extractPhaseToken ──────────────────────────────────────────────────────

/**
 * Extract the phase token from a directory name.
 *
 * **GSD-02.02 (bracket/Option-B model):** A new FIRST branch handles the
 * bracket on-disk form `CK.02-02.01-slug` → `'02.01'` (all-dot phase token).
 * The legacy `[A-Z]{1,6}-` branch can't match `CK.` (dot breaks the regex).
 *
 * **D-20 (Plan 11): one-hyphen-then-dots TOKEN shape.**
 * The canonical D-20 token form is: `\d+[A-Z]?-\d+(?:\.\d+)*`
 * (milestone integer, optional letter, ONE hyphen, sub-index, then optional
 * deeper levels as dots). Example: `02-04.03`, `02-01`, `999-01`.
 *
 * **Backwards-tolerant:** also accepts the legacy all-dot form
 * (`\d+[A-Z]?(?:\.\d+)*`) so carekit dirs still in dot-form continue
 * to parse correctly until migrated.
 *
 * Supports:
 *   - `'CK.02-02.01-slug'` → `'02.01'` (bracket/Option-B form — GSD-02.02)
 *   - `'02-01-name'` → `'02-01'` (D-20 one-hyphen form)
 *   - `'02-04.03-name'` → `'02-04.03'` (one-hyphen + deeper dot)
 *   - `'CK-02-04.03-slug'` → `'02-04.03'` (legacy project_code stripped)
 *   - `'01-name'` → `'01'` (legacy bare integer — still valid)
 *   - `'999.6-name'` → `'999.6'` (legacy all-dot — backwards-compat)
 *
 * IMPORTANT: For project-code-prefixed dirs the returned token does NOT
 * include the project_code. `'CK.02-02.04.03-slug'` → `'02.04.03'`.
 * This matches what callers (phaseTokenMatches, getMilestoneFromPhaseId)
 * pass as `normalized` — the project_code is always stripped first.
 *
 * @param dirName - Directory name to extract token from
 * @returns The token portion (e.g. '02.01', '02-01', '02-04.03', '999.6', 'PROJ-42')
 */
export function extractPhaseToken(dirName: string): string {
  // GSD-02.02 bracket/Option-B form FIRST: CK.02-02.01-slug → '02.01'
  // The '.' in the project prefix breaks the legacy '[A-Z]{1,6}-' branch.
  // This branch anchors on the {PROJECT}.{milestoneInt}- prefix and captures
  // the all-dot phase token that follows.
  const bracketPrefix = dirName.match(/^[A-Z]{1,6}\.\d+-(\d+[A-Z]?(?:\.\d+)*)(?:-|$)/i);
  if (bracketPrefix) return bracketPrefix[1]!;

  // D-20: Try project-code-prefixed one-hyphen-then-dots token:
  //   CK-02-04.03-slug → 02-04.03
  // Pattern: [A-Z]{1,6} '-' MILESTONE '-' SUBINDEX ('.' DEEPER)*
  // The token ends at the SECOND hyphen (which starts the slug), so we
  // capture up to and NOT including that second hyphen run.
  const codePrefixedOneHyphen = dirName.match(
    /^[A-Z]{1,6}-(\d+[A-Z]?-\d+(?:\.\d+)*)(?:-|$)/i,
  );
  if (codePrefixedOneHyphen) return codePrefixedOneHyphen[1]!;

  // D-20: Try plain one-hyphen-then-dots token (no project_code):
  //   02-04.03-slug → 02-04.03
  const plainOneHyphen = dirName.match(/^(\d+[A-Z]?-\d+(?:\.\d+)*)(?:-|$)/i);
  if (plainOneHyphen) return plainOneHyphen[1]!;

  // BACKWARDS COMPAT: Try project-code-prefixed all-dot (legacy form):
  //   CK-02.04.03-slug → CK-02.04.03  (keep project_code here for legacy parity)
  const codePrefixed = dirName.match(/^([A-Z]{1,6}-\d+[A-Z]?(?:\.\d+)*)(?:-|$)/i);
  if (codePrefixed) return codePrefixed[1]!;

  // BACKWARDS COMPAT: Try plain numeric all-dot: 01-name, 1009A-name, 999.6-name
  const numeric = dirName.match(/^(\d+[A-Z]?(?:\.\d+)*)(?:-|$)/i);
  if (numeric) return numeric[1]!;

  // Custom IDs: PROJ-42-name -> everything before the last segment that looks like a name
  const custom = dirName.match(/^([A-Z][A-Z0-9]*(?:-[A-Z0-9]+)*)(?:-[a-z]|$)/i);
  if (custom) return custom[1]!;
  return dirName;
}

// ─── bracket-aware phase-number extractors (GSD-02.02 read-path sweep) ───────
//
// Centralized replacement for the leading-digit-only `/^(\d+[A-Z]?(?:\.\d+)*)/`
// pattern that was copy-pasted across ~12 dir-scanners (verify/progress/audit/
// uat/init/state-mutation/phase-lifecycle/phase). Every copy was blind to
// bracket on-disk dirs (`GSD.02-01-slug`) — which start with a LETTER, so a
// leading-digit anchor never matched and the scanner silently fell back to the
// raw dir string. Findings #4 (next-decimal) and #5 (validate) fixed the first
// two sites with this same prefix-alternation; these exports DRY it so the
// pattern can't re-drift across the remaining sites.
//
// Group 1 strips an optional project-code prefix in EITHER legacy (`XX-`) or
// bracket (`XX.MM-`) form, leaving the bare phase number/path (the milestone,
// when present, lives in the prefix and is intentionally dropped):
//   - `GSD.02-01-slug`   → `01`         (bracket: milestone `02` in prefix)
//   - `CK-02.04.03-slug` → `02.04.03`   (legacy dot form, project_code stripped)
//   - `01-foundation`    → `01`
//   - `999.6-name`       → `999.6`
//
// ASSUMPTION (verified across all live repos at sweep time): no plain,
// project-code-LESS D-20 one-hyphen dirs (`02-01-slug`) exist on disk. For
// such a dir group 1 would capture only `02`; use `extractPhaseToken` (which
// distinguishes the D-20 case) if that form ever returns to disk.

/** Phase token from a dir name, tolerating an optional `XX-`/`XX.MM-` (bracket) prefix. */
export const PHASE_DIR_TOKEN_RE = /^(?:[A-Z][A-Z0-9]*(?:\.\d+)?-)?(\d+[A-Z]?(?:\.\d+)*)/i;

/** Fresh `/g` regex matching legacy `## Phase N` AND bracket `### [XX.MM] N` headings. */
export function roadmapHeadingPhaseRe(): RegExp {
  return /#{2,4}\s*(?:Phase\s+|\[[A-Z][A-Z0-9]*\.\d+\]\s+)(\d+[A-Z]?(?:\.\d+)*)/gi;
}

/**
 * Bracket-aware phase number from a dir name, or `null` when none matches.
 *
 * Drop-in replacement for the `dir.match(/^(\d+[A-Z]?(?:\.\d+)*)/i)` idiom:
 * callers that fell back to the raw dir on no-match keep that with
 * `extractPhaseNumber(dir) ?? dir`. Non-numeric custom IDs (`PROJ-42`) return
 * `null` (same as the old leading-digit regex), preserving the `?? dir` path.
 */
export function extractPhaseNumber(dirName: string): string | null {
  const m = PHASE_DIR_TOKEN_RE.exec(dirName);
  return m ? m[1]! : null;
}

/**
 * Bracket-aware phase number AND trailing name/slug from a dir name.
 *
 * Replaces the two-group `dir.match(/^...(\d+...)-?(.*)/i)` idiom used where a
 * caller needs both the number and the human name (phase.add/progress/insert).
 *   - `GSD.02-01-my-slug` → { number: '01', name: 'my-slug' }
 *   - `CK-02.04.03-slug`  → { number: '02.04.03', name: 'slug' }
 *   - `AUTH-FLOW-name`     → { number: 'AUTH-FLOW', name: 'name' } (custom ID)
 *   - no leading number    → { number: null, name: '' }
 */
export function extractPhaseNumberAndName(dirName: string): { number: string | null; name: string } {
  const numeric = dirName.match(/^(?:[A-Z][A-Z0-9]*(?:\.\d+)?-)?(\d+[A-Z]?(?:\.\d+)*)-?(.*)$/i);
  if (numeric) return { number: numeric[1]!, name: numeric[2] ?? '' };
  // Non-numeric custom IDs (mirrors the legacy third alternative in phase.ts).
  const custom = dirName.match(/^([A-Z][A-Z0-9]*(?:-[A-Z0-9]+)*)-(.+)$/i);
  if (custom) return { number: custom[1]!, name: custom[2]! };
  return { number: null, name: '' };
}

// ─── parsePhaseSegments ─────────────────────────────────────────────────────

/**
 * Parse a phase token string into its constituent integer segments for
 * numeric-tolerant comparison (D-21).
 *
 * Strips optional project_code prefix, then parses:
 *   - top integer (required)
 *   - optional letter suffix (e.g. '12A')
 *   - trailing segments split on BOTH '-' and '.' (D-20: first boundary is a
 *     hyphen, deeper boundaries are dots — but [-. ] are equivalent segment
 *     delimiters for equality purposes)
 *
 * Examples:
 *   '02-03'     → { milestoneInt: 2, letter: '', segments: [3] }
 *   '02-3'      → { milestoneInt: 2, letter: '', segments: [3] }
 *   '02-04.03'  → { milestoneInt: 2, letter: '', segments: [4, 3] }
 *   '02-4.3'    → { milestoneInt: 2, letter: '', segments: [4, 3] }
 *   '05-1'      → { milestoneInt: 5, letter: '', segments: [1] }
 *   '12A-01'    → { milestoneInt: 12, letter: 'A', segments: [1] }
 *
 * Returns `null` for non-numeric custom IDs (fallback to string compare).
 *
 * Reuses comparePhaseNum's segment-parse approach — do NOT invent a second parser.
 */
function parsePhaseSegments(
  token: string,
): { milestoneInt: number; letter: string; segments: number[] } | null {
  // Strip optional project_code prefix (e.g. 'CK-02-03' → '02-03')
  const stripped = token.replace(/^[A-Z]{1,6}-(?=\d)/i, '');
  // Match: leading integer, optional letter, then tail of [-.\d] segments
  const m = stripped.match(/^(\d+)([A-Z])?((?:[-.]\d+)*)$/i);
  if (!m) return null;
  const milestoneInt = parseInt(m[1]!, 10);
  const letter = (m[2] ?? '').toUpperCase();
  const tailStr = m[3] ?? '';
  const segments = tailStr
    ? tailStr.slice(1).split(/[-.]/).map(s => parseInt(s, 10))
    : [];
  return { milestoneInt, letter, segments };
}

/**
 * Numeric-segment-tolerant equality for two phase tokens (D-21).
 *
 * Compares component-wise: equal milestoneInt, equal letter, equal segment
 * count, and equal integer value per segment. This reconciles padded dirs
 * against unpadded computed phases: `02-03` ≡ `02-3` ≡ `2-3`.
 *
 * Falls back to case-insensitive string comparison for non-numeric custom IDs.
 */
function numericTokensEqual(a: string, b: string): boolean {
  const pa = parsePhaseSegments(a);
  const pb = parsePhaseSegments(b);
  // Non-numeric custom ID: fall back to string comparison
  if (!pa || !pb) return a.toUpperCase() === b.toUpperCase();
  if (pa.milestoneInt !== pb.milestoneInt) return false;
  if (pa.letter !== pb.letter) return false;
  if (pa.segments.length !== pb.segments.length) return false;
  for (let i = 0; i < pa.segments.length; i++) {
    if (pa.segments[i] !== pb.segments[i]) return false;
  }
  return true;
}

// ─── phaseTokenMatches ──────────────────────────────────────────────────────

/**
 * Check if a directory name's phase token matches the normalized phase.
 *
 * **D-21 (Plan 13): Numeric-segment-tolerant comparison.**
 * Parses both the extracted dir token and the normalized phase into integer
 * segments (splitting on both `-` and `.` per the D-20 one-hyphen-then-dots
 * form) and compares component-wise. This reconciles padded dirs against
 * unpadded computed phases: `CK-02-03-slug` matches `02-3`, and
 * `CK-02-04.03-slug` matches `02-4.3`.
 *
 * Falls back to case-insensitive string comparison for non-numeric custom IDs
 * (e.g. `PROJ-42`).
 *
 * @param dirName - Directory name to check
 * @param normalized - Normalized phase name to match against
 * @returns True if the directory matches the phase
 */
export function phaseTokenMatches(dirName: string, normalized: string): boolean {
  const token = extractPhaseToken(dirName);
  if (numericTokensEqual(token, normalized)) return true;
  // Strip optional project_code prefix from dir and retry (backwards-compat
  // path for legacy dirs where extractPhaseToken returned the prefixed form)
  const stripped = dirName.replace(/^[A-Z]{1,6}-(?=\d)/i, '');
  if (stripped !== dirName) {
    const strippedToken = extractPhaseToken(stripped);
    if (numericTokensEqual(strippedToken, normalized)) return true;
  }
  return false;
}

// ─── toPosixPath ────────────────────────────────────────────────────────────

/**
 * Convert a path to POSIX format (forward slashes).
 *
 * @param p - Path to convert
 * @returns Path with all separators as forward slashes
 */
export function toPosixPath(p: string): string {
  return p.split('\\').join('/');
}

// ─── normalizeMd ───────────────────────────────────────────────────────────

/**
 * Normalize markdown content for consistent formatting.
 *
 * Port of `normalizeMd` from core.cjs lines 434-529.
 * Applies: CRLF normalization, blank lines around headings/fences/lists,
 * blank line collapsing (3+ to 2), terminal newline.
 *
 * @param content - Markdown content to normalize
 * @returns Normalized markdown string
 */
export function normalizeMd(content: string): string {
  if (!content || typeof content !== 'string') return content;

  // Normalize line endings to LF
  let text = content.replace(/\r\n/g, '\n');

  const lines = text.split('\n');
  const result: string[] = [];

  // Pre-compute fence state in a single O(n) pass
  const fenceRegex = /^```/;
  const insideFence = new Array<boolean>(lines.length);
  let fenceOpen = false;
  for (let i = 0; i < lines.length; i++) {
    if (fenceRegex.test(lines[i].trimEnd())) {
      if (fenceOpen) {
        insideFence[i] = false;
        fenceOpen = false;
      } else {
        insideFence[i] = false;
        fenceOpen = true;
      }
    } else {
      insideFence[i] = fenceOpen;
    }
  }

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const prev = i > 0 ? lines[i - 1] : '';
    const prevTrimmed = prev.trimEnd();
    const trimmed = line.trimEnd();
    const isFenceLine = fenceRegex.test(trimmed);

    // MD022: Blank line before headings (skip first line and frontmatter delimiters)
    if (/^#{1,6}\s/.test(trimmed) && i > 0 && prevTrimmed !== '' && prevTrimmed !== '---') {
      result.push('');
    }

    // MD031: Blank line before fenced code blocks (opening fences only)
    if (isFenceLine && i > 0 && prevTrimmed !== '' && !insideFence[i] && (i === 0 || !insideFence[i - 1] || isFenceLine)) {
      if (i === 0 || !insideFence[i - 1]) {
        result.push('');
      }
    }

    // MD032: Blank line before lists
    if (/^(\s*[-*+]\s|\s*\d+\.\s)/.test(line) && i > 0 &&
        prevTrimmed !== '' && !/^(\s*[-*+]\s|\s*\d+\.\s)/.test(prev) &&
        prevTrimmed !== '---') {
      result.push('');
    }

    result.push(line);

    // MD022: Blank line after headings
    if (/^#{1,6}\s/.test(trimmed) && i < lines.length - 1) {
      const next = lines[i + 1];
      if (next !== undefined && next.trimEnd() !== '') {
        result.push('');
      }
    }

    // MD031: Blank line after closing fenced code blocks
    if (/^```\s*$/.test(trimmed) && i > 0 && insideFence[i - 1] && i < lines.length - 1) {
      const next = lines[i + 1];
      if (next !== undefined && next.trimEnd() !== '') {
        result.push('');
      }
    }

    // MD032: Blank line after last list item in a block
    if (/^(\s*[-*+]\s|\s*\d+\.\s)/.test(line) && i < lines.length - 1) {
      const next = lines[i + 1];
      if (next !== undefined && next.trimEnd() !== '' &&
          !/^(\s*[-*+]\s|\s*\d+\.\s)/.test(next) &&
          !/^\s/.test(next)) {
        result.push('');
      }
    }
  }

  text = result.join('\n');

  // MD012: Collapse 3+ consecutive blank lines to 2
  text = text.replace(/\n{3,}/g, '\n\n');

  // MD047: Ensure file ends with exactly one newline
  text = text.replace(/\n*$/, '\n');

  return text;
}

// ─── planningPaths ──────────────────────────────────────────────────────────

/**
 * Get common .planning file paths for a project directory.
 *
 * When `workstream` is provided, all paths are rooted under
 * `.planning/workstreams/<workstream>` instead of `.planning`.
 * All paths returned in POSIX format.
 *
 * @param projectDir - Root project directory
 * @param workstream - Optional workstream name
 * @returns Object with paths to common .planning files
 */
export function planningPaths(projectDir: string, workstream?: string): PlanningPaths {
  const envCtx = resolveWorkspaceContext();
  // Validate env workstream before use: invalid GSD_WORKSTREAM falls back to
  // root .planning/ (bug-2791 contract — invalid env must not crash or route
  // to a bad path; silent fallback to root preserves pre-#3269 behaviour).
  const validEnvWorkstream =
    envCtx.workstream && validateWorkstreamName(envCtx.workstream) ? envCtx.workstream : null;
  const effectiveWorkstream = workstream ?? validEnvWorkstream;
  // Use relPlanningPath(workstream) to scope the base path per workstream policy.
  const base = join(projectDir, relPlanningPath(effectiveWorkstream ?? undefined));
  // For env-sourced project scoping (no explicit workstream), delegate to workspace.
  if (!effectiveWorkstream && envCtx.project) {
    return workspacePlanningPaths(projectDir, { workstream: null, project: envCtx.project });
  }
  return {
    planning: toPosixPath(base),
    state: toPosixPath(join(base, 'STATE.md')),
    roadmap: toPosixPath(join(base, 'ROADMAP.md')),
    project: toPosixPath(join(base, 'PROJECT.md')),
    config: toPosixPath(join(base, 'config.json')),
    phases: toPosixPath(join(base, 'phases')),
    requirements: toPosixPath(join(base, 'REQUIREMENTS.md')),
  };
}

// ─── findProjectRoot (multi-repo .planning resolution) ─────────────────────
// Implementation lives in sdk/src/project-root/index.ts — re-exported here
// so that existing consumers of helpers.ts continue to work unchanged.
export { findProjectRoot } from '../project-root/index.js';

// ─── resolvePathUnderProject ───────────────────────────────────────────────

/**
 * Resolve a user-supplied path against the project and ensure it cannot escape
 * the real project root (prefix checks are insufficient; symlinks are handled
 * via realpath).
 *
 * @param projectDir - Project root directory
 * @param userPath - Relative or absolute path from user input
 * @returns Canonical resolved path within the project
 */
export async function resolvePathUnderProject(projectDir: string, userPath: string): Promise<string> {
  const projectReal = await realpath(projectDir);
  const candidate = isAbsolute(userPath) ? normalize(userPath) : resolve(projectReal, userPath);
  let realCandidate: string;
  try {
    realCandidate = await realpath(candidate);
  } catch {
    realCandidate = candidate;
  }
  const rel = relative(projectReal, realCandidate);
  if (rel.startsWith('..') || (isAbsolute(rel) && rel.length > 0)) {
    throw new GSDError('path escapes project directory', ErrorClassification.Validation);
  }
  return realCandidate;
}

// ─── sanitizeForDisplay (security.cjs) ───────────────────────────────────────

/** Port of `sanitizeForPrompt` from `security.cjs`. */
export function sanitizeForPrompt(text: string): string {
  let sanitized = text;
  sanitized = sanitized.replace(/[\u200B-\u200F\u2028-\u202F\uFEFF\u00AD]/g, '');
  sanitized = sanitized.replace(
    /<(\/?)(?:system|assistant|human)>/gi,
    (_, slash: string) => `＜${slash || ''}system-text＞`,
  );
  sanitized = sanitized.replace(/\[(SYSTEM|INST)\]/gi, '[$1-TEXT]');
  sanitized = sanitized.replace(/<<\s*SYS\s*>>/gi, '«SYS-TEXT»');
  return sanitized;
}

/** Port of `sanitizeForDisplay` from `security.cjs` (matches CLI JSON). */
export function sanitizeForDisplay(text: string): string {
  let sanitized = sanitizeForPrompt(text);
  const protocolLeakPatterns = [
    /^\s*(?:assistant|user|system)\s+to=[^:\s]+:[^\n]+$/i,
    /^\s*<\|(?:assistant|user|system)[^|]*\|>\s*$/i,
  ];
  sanitized = sanitized
    .split('\n')
    .filter(line => !protocolLeakPatterns.some(pattern => pattern.test(line)))
    .join('\n');
  return sanitized;
}
