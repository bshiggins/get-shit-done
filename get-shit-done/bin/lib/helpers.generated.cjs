'use strict';

/**
 * GENERATED FILE — DO NOT EDIT.
 *
 * Source: sdk/src/query/helpers.ts
 * Regenerate: cd sdk && npm run gen:helpers
 *
 * Milestone Helper API — pure-function exports for Phase 2.01
 * milestone-prefixed phase ID convention (D-06/D-07/D-08/D-17/D-25):
 *   - SENTINEL_RANGES: ReadonlySet<number>
 *   - isSentinelPhaseId(phaseId): boolean
 *   - getMilestoneFromPhaseId(phaseId): string | null
 *   - getPhaseDirFromPhaseId(phaseId, phaseName?, projectCode?): string | null
 *   - getPhaseDisplayLabel(phaseId, projectCode?): string
 *
 * normalizePhaseName + generatePhaseSlug are embedded as local helpers so
 * downstream CJS consumers can require this adapter without any further
 * dependency on core.cjs's hand-synced copies.
 */

const SENTINEL_RANGES = new Set([0, 999]);

function normalizePhaseName(phase) {
    const str = String(phase);
    // Strip optional project_code prefix (e.g., 'CK-01' -> '01')
    const stripped = str.replace(/^[A-Z]{1,6}-(?=\d)/, '');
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

function generatePhaseSlug(text) {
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

function isSentinelPhaseId(phaseId) {
    const normalized = normalizePhaseName(String(phaseId));
    const match = normalized.match(/^(\d+)/);
    if (!match)
        return false;
    return SENTINEL_RANGES.has(parseInt(match[1], 10));
}

function getMilestoneFromPhaseId(phaseId, activeMilestone) {
    const normalized = normalizePhaseName(String(phaseId));
    if (isSentinelPhaseId(normalized))
        return null;
    const match = normalized.match(/^(\d+)/);
    if (!match)
        return null;
    const topInt = parseInt(match[1], 10);
    // Active-milestone override: when caller passes the active milestone marker
    // (e.g. STATE.md's `milestone:` field) AND its major matches the phase's
    // top integer, return it verbatim. Handles non-`.0` milestones like 'v2.1'
    // that current convention permits in the manual field but the derived form
    // can't express.
    if (activeMilestone) {
        const amMatch = String(activeMilestone).match(/^v(\d+)(?:\.\d+(?:\.\d+)?)?$/i);
        if (amMatch && parseInt(amMatch[1], 10) === topInt) {
            return activeMilestone;
        }
    }
    return `v${topInt}.0`;
}

function getPhaseDirFromPhaseId(phaseId, phaseName = null, projectCode = '') {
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
    const allDotPadded = topPadded.replace(/\.(\d+)/g, (_m, digits) => `.${digits.padStart(2, '0')}`);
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
    if (!phaseName)
        return allDotPadded;
    const slug = generatePhaseSlug(phaseName);
    if (!slug)
        return null;
    if (!projectCode)
        return `${allDotPadded}-${slug}`;
    const milestoneMatch = allDotPadded.match(/^(\d+)/);
    const milestone = milestoneMatch ? milestoneMatch[1].padStart(2, '0') : '00';
    return `${projectCode}.${milestone}-${allDotPadded}-${slug}`;
}

function extractPhaseToken(dirName) {
    // GSD-02.02 bracket/Option-B form FIRST: CK.02-02.01-slug → '02.01'
    // The '.' in the project prefix breaks the legacy '[A-Z]{1,6}-' branch.
    // This branch anchors on the {PROJECT}.{milestoneInt}- prefix and captures
    // the all-dot phase token that follows.
    const bracketPrefix = dirName.match(/^[A-Z]{1,6}\.\d+-(\d+[A-Z]?(?:\.\d+)*)(?:-|$)/i);
    if (bracketPrefix)
        return bracketPrefix[1];
    // D-20: Try project-code-prefixed one-hyphen-then-dots token:
    //   CK-02-04.03-slug → 02-04.03
    // Pattern: [A-Z]{1,6} '-' MILESTONE '-' SUBINDEX ('.' DEEPER)*
    // The token ends at the SECOND hyphen (which starts the slug), so we
    // capture up to and NOT including that second hyphen run.
    const codePrefixedOneHyphen = dirName.match(/^[A-Z]{1,6}-(\d+[A-Z]?-\d+(?:\.\d+)*)(?:-|$)/i);
    if (codePrefixedOneHyphen)
        return codePrefixedOneHyphen[1];
    // D-20: Try plain one-hyphen-then-dots token (no project_code):
    //   02-04.03-slug → 02-04.03
    const plainOneHyphen = dirName.match(/^(\d+[A-Z]?-\d+(?:\.\d+)*)(?:-|$)/i);
    if (plainOneHyphen)
        return plainOneHyphen[1];
    // BACKWARDS COMPAT: Try project-code-prefixed all-dot (legacy form):
    //   CK-02.04.03-slug → CK-02.04.03  (keep project_code here for legacy parity)
    const codePrefixed = dirName.match(/^([A-Z]{1,6}-\d+[A-Z]?(?:\.\d+)*)(?:-|$)/i);
    if (codePrefixed)
        return codePrefixed[1];
    // BACKWARDS COMPAT: Try plain numeric all-dot: 01-name, 1009A-name, 999.6-name
    const numeric = dirName.match(/^(\d+[A-Z]?(?:\.\d+)*)(?:-|$)/i);
    if (numeric)
        return numeric[1];
    // Custom IDs: PROJ-42-name -> everything before the last segment that looks like a name
    const custom = dirName.match(/^([A-Z][A-Z0-9]*(?:-[A-Z0-9]+)*)(?:-[a-z]|$)/i);
    if (custom)
        return custom[1];
    return dirName;
}

function getPhaseDisplayLabel(phaseId, projectCodeWithMilestone = '') {
    // Delegate to getPhaseDirFromPhaseId(phaseId, null, '') which returns
    // the bracket-model all-dot canonical phase token (e.g. '02.01', '02.04.03').
    // The return type is string|null but with phaseName=null the slug branch is
    // never entered, so the result is always a string. We cast for TypeScript.
    const canonicalId = getPhaseDirFromPhaseId(phaseId, null, '');
    return projectCodeWithMilestone ? `[${projectCodeWithMilestone}] ${canonicalId}` : canonicalId;
}

module.exports = { SENTINEL_RANGES, isSentinelPhaseId, getMilestoneFromPhaseId, getPhaseDirFromPhaseId, extractPhaseToken, getPhaseDisplayLabel };
