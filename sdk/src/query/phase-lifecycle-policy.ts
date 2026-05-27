import { GSDError, ErrorClassification } from '../errors.js';
import { escapeRegex } from './helpers.js';

export interface PhaseDirectoryComputation {
  phaseId: number | string;
  dirName: string;
}

export interface NextDecimalPhaseResult {
  next: string;
  existing: string[];
}

/** Reject strings containing null bytes (path traversal defense). */
export function assertNoNullBytes(value: string, label: string): void {
  if (value.includes('\0')) {
    throw new GSDError(`${label} contains null byte`, ErrorClassification.Validation);
  }
}

/** Reject `..` or path separators in phase directory names. */
export function assertSafePhaseDirName(dirName: string, label = 'phase directory'): void {
  if (/[/\\]|\.\./.test(dirName)) {
    throw new GSDError(`${label} contains invalid path segments`, ErrorClassification.Validation);
  }
}

export function assertSafeProjectCode(code: string): void {
  if (code && /[/\\]|\.\./.test(code)) {
    throw new GSDError('project_code contains invalid characters', ErrorClassification.Validation);
  }
}

/**
 * Generate kebab-case slug from description.
 *
 * **D-20 defensive guard (Plan 11, 2026-05-20):** if the produced slug's
 * first hyphen-segment is pure-numeric (e.g. `404-page` → first segment
 * `404` is all digits), prefix `p-` as a disambiguator. Without this guard,
 * a slug like `404-page` in a one-hyphen dir `02-01-404-page` would cause
 * a greedy parser to read the token as `02-01-404` (three numeric segments)
 * rather than `02-01` (correct token) + `404-page` (slug). The one-hyphen
 * TOKEN regex is the primary disambiguator; this guard is a DEFENSIVE
 * backstop for hand-written or sloppily-greedy parsers.
 *
 * No existing GSD/carekit dir has this collision — verified pre-merge.
 * Forward-only guard: applies only to newly generated slugs.
 */
export function generatePhaseSlug(text: string): string {
  const slug = text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .substring(0, 60);
  // Defensive guard: if first hyphen-segment is all digits, prefix 'p-'
  // to prevent a greedy parser from mistaking it for a phase sub-index.
  if (slug && /^[0-9]+(?:-|$)/.test(slug)) {
    return ('p-' + slug).substring(0, 60);
  }
  return slug;
}

export function parseMultiwordArg(args: string[], flag: string): string | null {
  const idx = args.indexOf(`--${flag}`);
  if (idx === -1) return null;
  const tokens: string[] = [];
  for (let i = idx + 1; i < args.length; i++) {
    if (args[i]!.startsWith('--')) break;
    tokens.push(args[i]!);
  }
  return tokens.length > 0 ? tokens.join(' ') : null;
}

export function extractOneLinerFromBody(content: string): string | null {
  if (!content) return null;
  const body = content.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n*/, '');
  const match = body.match(/^#[^\n]*\n+\*\*([^*]+)\*\*/m);
  return match ? match[1]!.trim() : null;
}

/**
 * Scan highest sequential phase number in milestone content.
 * Skips backlog lanes (`999.x`).
 */
export function scanSequentialMaxPhaseFromMilestone(milestoneContent: string): number {
  // GSD-02.02 read-path sweep: bracket-model ROADMAP headings (`### [GSD.02] 01:`)
  // DROP the literal word "Phase", so the original `Phase\s+`-only label was blind
  // to them — phase.add on a bracket repo saw no existing phases and re-issued 01.
  // The label alternation now also accepts the `[XX.MM] ` bracket label (mirrors
  // collectDecimalSuffixesFromRoadmap's #4 fix below).
  const phasePattern = /(?:^|\n)\s*(?:[-*]\s*(?:\[[x ]\]\s*)?|#{2,4}\s*|\*{1,2}\s*)(?:Phase\s+|\[[A-Z][A-Z0-9]*\.\d+\]\s+)(\d+)[A-Z]?(?:\.\d+)*:/gi;
  let maxPhase = 0;
  let m: RegExpExecArray | null;
  while ((m = phasePattern.exec(milestoneContent)) !== null) {
    const num = parseInt(m[1], 10);
    if (num >= 999) continue;
    if (num > maxPhase) maxPhase = num;
  }
  return maxPhase;
}

/**
 * Scan highest sequential phase number from phase directory names.
 * Supports optional project-code prefix and optional decimal suffixes.
 */
export function scanSequentialMaxPhaseFromDirs(dirNames: string[]): number {
  let maxPhase = 0;
  // GSD-02.02 read-path sweep: prefix alternation accepts legacy `XX-` AND bracket
  // on-disk `XX.MM-` (the `(?:\.\d+)?` consumes the `.{milestone}` segment) so
  // `GSD.02-01-slug` matches and contributes its phase `01`; bare/`XX-` forms
  // unchanged (mirrors collectDecimalSuffixesFromDirNames's #4 fix below).
  const dirNumPattern = /^(?:[A-Z][A-Z0-9]*(?:\.\d+)?-)?(\d+)[A-Z]?(?:\.\d+)*-/i;
  for (const dirName of dirNames) {
    const match = dirNumPattern.exec(dirName);
    if (!match) continue;
    const num = parseInt(match[1], 10);
    if (num >= 999) continue;
    if (num > maxPhase) maxPhase = num;
  }
  return maxPhase;
}

export function computeNextSequentialPhaseId(milestoneContent: string, dirNames: string[]): number {
  return Math.max(
    scanSequentialMaxPhaseFromMilestone(milestoneContent),
    scanSequentialMaxPhaseFromDirs(dirNames),
  ) + 1;
}

export function computePhaseDirectory(
  namingMode: unknown,
  descriptionSlug: string,
  prefix: string,
  nextSequentialPhaseId: number,
  customId?: string | null,
): PhaseDirectoryComputation {
  if (customId || namingMode === 'custom') {
    const phaseId = customId || descriptionSlug.toUpperCase().replace(/-/g, '_');
    if (!phaseId) {
      throw new GSDError('--id required when phase_naming is "custom"', ErrorClassification.Validation);
    }
    assertSafePhaseDirName(String(phaseId), 'custom phase id');
    const dirName = `${prefix}${phaseId}-${descriptionSlug}`;
    assertSafePhaseDirName(dirName);
    return { phaseId, dirName };
  }

  const phaseId = nextSequentialPhaseId;
  const paddedNum = String(phaseId).padStart(2, '0');
  const dirName = `${prefix}${paddedNum}-${descriptionSlug}`;
  assertSafePhaseDirName(dirName);
  return { phaseId, dirName };
}

export function buildPhaseRoadmapEntry(
  phaseId: number | string,
  description: string,
  namingMode: unknown,
  bracketPrefix?: string | null,
): string {
  const prevPhase = typeof phaseId === 'number' ? phaseId - 1 : null;
  // GSD-02.02 bracket EMIT: when a bracket prefix (e.g. `[GSD.03]`) is supplied,
  // the heading drops the literal "Phase" word (the milestone lives inside the
  // bracket) and the Depends-on reference drops it too — mirroring the CJS
  // phase.cjs bracket templates so the two implementations stay in parity.
  // bracketPrefix unset/null → unchanged legacy form for non-bracket repos.
  const heading = bracketPrefix ? `${bracketPrefix} ${phaseId}` : `Phase ${phaseId}`;
  const dependsOn = namingMode === 'custom' || prevPhase === null || prevPhase < 1
    ? ''
    : bracketPrefix
      ? `\n**Depends on:** ${prevPhase}`
      : `\n**Depends on:** Phase ${prevPhase}`;
  return `\n### ${heading}: ${description}\n\n**Goal:** [To be planned]\n**Requirements**: TBD${dependsOn}\n**Plans:** 0 plans\n\nPlans:\n- [ ] TBD (run /gsd-plan-phase ${phaseId} to break down)\n`;
}

export function collectDecimalSuffixesFromDirNames(basePhase: string, dirNames: string[]): Set<number> {
  const decimalSet = new Set<number>();
  // Prefix alternation accepts legacy `XX-` AND bracket on-disk `XX.MM-`
  // (GSD-02.02): the `(?:\.\d+)?` optionally consumes the `.{milestone}`
  // segment so `GSD.02-06.1-foo` matches without regressing `GSD-`/bare forms.
  const decimalPattern = new RegExp(`^(?:[A-Z][A-Z0-9]*(?:\\.\\d+)?-)?${escapeRegex(basePhase)}\\.(\\d+)`, 'i');
  for (const dir of dirNames) {
    const match = dir.match(decimalPattern);
    if (match) decimalSet.add(parseInt(match[1], 10));
  }
  return decimalSet;
}

export function collectDecimalSuffixesFromRoadmap(basePhase: string, roadmapContent: string): Set<number> {
  const decimalSet = new Set<number>();
  // Heading alternation accepts legacy `Phase N.M:` AND bracket-model
  // `[XX.MM] N.M:` headings (GSD-02.02), which drop the literal word "Phase".
  const phasePattern = new RegExp(
    `#{2,4}\\s*(?:Phase\\s+|\\[[A-Z][A-Z0-9]*\\.\\d+\\]\\s+)0*${escapeRegex(basePhase)}\\.(\\d+)\\s*:`,
    'gi',
  );
  let match: RegExpExecArray | null;
  while ((match = phasePattern.exec(roadmapContent)) !== null) {
    decimalSet.add(parseInt(match[1], 10));
  }
  return decimalSet;
}

export function computeNextDecimalPhase(basePhase: string, decimalSet: Set<number>): NextDecimalPhaseResult {
  const existing = Array.from(decimalSet)
    .sort((a, b) => a - b)
    .map((n) => `${basePhase}.${n}`);

  const next = decimalSet.size === 0
    ? `${basePhase}.1`
    : `${basePhase}.${Math.max(...decimalSet) + 1}`;

  return { next, existing };
}
