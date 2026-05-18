'use strict';

/**
 * GENERATED FILE — DO NOT EDIT.
 *
 * Source: sdk/src/query/helpers.ts
 * Regenerate: cd sdk && npm run gen:helpers
 *
 * Milestone Helper API — pure-function exports for Phase 2.01
 * milestone-prefixed phase ID convention (D-06/D-07/D-08/D-17):
 *   - SENTINEL_RANGES: ReadonlySet<number>
 *   - isSentinelPhaseId(phaseId): boolean
 *   - getMilestoneFromPhaseId(phaseId): string | null
 *   - getPhaseDirFromPhaseId(phaseId, phaseName?, projectCode?): string | null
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
    return text
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .substring(0, 60);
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
    if (activeMilestone) {
        const amMatch = String(activeMilestone).match(/^v(\d+)(?:\.\d+(?:\.\d+)?)?$/i);
        if (amMatch && parseInt(amMatch[1], 10) === topInt) {
            return activeMilestone;
        }
    }
    return `v${topInt}.0`;
}

function getPhaseDirFromPhaseId(phaseId, phaseName = null, projectCode = '') {
    // Hybrid D-06 dir form: pad top integer (via normalizePhaseName) AND pad
    // each single-digit sub-decimal segment to 2 digits so the canonical dir
    // name matches `02.01` for ROADMAP-sourced `2.1` input. ROADMAP itself
    // keeps the unpadded form per D-06; padding is dir-only.
    const topPadded = normalizePhaseName(String(phaseId));
    // Pad single-digit decimal segments to 2 digits (`.1` → `.01`).
    // Leave segments that are already 2+ digits alone (no widening past 2).
    const paddedNum = topPadded.replace(/\.(\d+)/g, (_m, digits) => `.${digits.padStart(2, '0')}`);
    if (!phaseName)
        return paddedNum;
    const slug = generatePhaseSlug(phaseName);
    if (!slug)
        return null;
    const prefix = projectCode ? `${projectCode}-` : '';
    return `${prefix}${paddedNum}-${slug}`;
}

module.exports = { SENTINEL_RANGES, isSentinelPhaseId, getMilestoneFromPhaseId, getPhaseDirFromPhaseId };
