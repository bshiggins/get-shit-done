---
plan_id: GSD-02.01-03
phase: 2.01
wave: 1
type: feat
tags: [config-schema, manifest, sdk, generated-cjs, phase-id-convention, backwards-compat]
requires: []
provides:
  - "config_key:phase_id_convention"
  - "default:phase_id_convention=null"
affects:
  - "sdk/shared/config-schema.manifest.json (validKeys)"
  - "sdk/shared/config-defaults.manifest.json (top-level)"
  - "docs/CONFIGURATION.md (Settings table)"
tech_stack:
  added: []
  patterns:
    - "JSON manifest as single source of truth — generated CJS adapter require()s the manifest at runtime; no inline schema duplication"
key_files:
  created:
    - ".planning/phases/GSD.02-01-milestone-prefixed-phase-ids-migration/GSD-02.01-03-SUMMARY.md"
  modified:
    - "sdk/shared/config-schema.manifest.json"
    - "sdk/shared/config-defaults.manifest.json"
    - "docs/CONFIGURATION.md"
decisions:
  - "D-09 (per-project backwards-compat cutoff) — surfaced as `phase_id_convention` config key with three-state model `'milestone-prefixed' | 'free-form' | null`; default `null` means unset/legacy-tolerated."
  - "Planner's auto-fix-on-write decision documented in PLAN.md objective; no code in this plan implements enforcement (Plans 05/06 own that)."
  - "Generated CJS file (configuration.generated.cjs) intentionally unchanged at the file level after regeneration — the file require()s the JSON manifests at runtime, so manifest data flows through without per-key edits to the .cjs file. Runtime check (`VALID_CONFIG_KEYS.has('phase_id_convention')`) confirms propagation."
metrics:
  duration_minutes: ~6
  tasks_completed: 1
  files_modified: 3
  files_created: 1 (this SUMMARY)
  tests_passing: 9283/9283
  completed_at: 2026-05-15
---

# Phase 2.01 Plan 03: Config schema — `phase_id_convention` Summary

## One-Liner

Added `phase_id_convention` (values `'milestone-prefixed' | 'free-form' | null`; default `null`) to the SDK schema + defaults manifests with adjacent placement to `phase_naming`; downstream Plans 05/06 can now read `loadConfig(cwd).phase_id_convention` to decide deprecation-warning vs migration behavior per D-09.

## What Changed

### Schema manifest — `sdk/shared/config-schema.manifest.json`
Added `"phase_id_convention"` to the `validKeys` array between `"phase_naming"` and `"manager.flags.discuss"`. Placement matches the plan's `key_links` directive (adjacent to `phase_naming`).

### Defaults manifest — `sdk/shared/config-defaults.manifest.json`
Added `"phase_id_convention": null` as a top-level key between `"phase_naming": "sequential"` and `"project_code": null`. The `null` default means "unset / legacy-tolerated"; Plan 05's W021 validator and Plan 06's migration tool will read this value and act on the explicit `'milestone-prefixed'` string.

### Documentation — `docs/CONFIGURATION.md`
Added a Settings-table row for `phase_id_convention` adjacent to `phase_naming`, describing the three-state model and pointing back to D-09 in the CONTEXT doc. This is a **Rule 2 auto-add** (see Deviations below).

### Generated CJS — `get-shit-done/bin/lib/configuration.generated.cjs`
Regenerated via `cd sdk && npm run gen:configuration` (which runs `tsc` build first, then `node scripts/gen-configuration.mjs`). **The generated file did not produce a diff** — by design, it `require()`s `sdk/shared/config-defaults.manifest.json` and `sdk/shared/config-schema.manifest.json` at runtime (lines 20–21), so manifest edits propagate without per-key edits to the .cjs. This was confirmed via a runtime probe:

```javascript
const m = require('./get-shit-done/bin/lib/configuration.generated.cjs');
m.VALID_CONFIG_KEYS.has('phase_id_convention');  // true
m.CONFIG_DEFAULTS.phase_id_convention;            // null
```

## Verification

| Check | Status |
|---|---|
| `grep -q '"phase_id_convention"' sdk/shared/config-schema.manifest.json` | ✔ |
| `grep -q '"phase_id_convention": null' sdk/shared/config-defaults.manifest.json` | ✔ |
| `cd sdk && npm run gen:configuration` (tsc + generator) | ✔ "Generated: …/configuration.generated.cjs" |
| Runtime: `VALID_CONFIG_KEYS.has('phase_id_convention') === true` | ✔ |
| Runtime: `CONFIG_DEFAULTS.phase_id_convention === null` | ✔ |
| `node --test tests/config-schema-sdk-parity.test.cjs` | ✔ 7/7 pass |
| `node --test tests/config-schema-docs-parity.test.cjs` | ✔ 1/1 pass |
| Full suite: `node --test tests/*.test.cjs` | ✔ 9283/9283 pass |

## Deviations from Plan

### Auto-fixed Issues

**1. [Rule 2 - Required for parity test] Added `phase_id_convention` row to `docs/CONFIGURATION.md`**
- **Found during:** Pre-commit verification of parity-test expectations
- **Issue:** The plan did not list `docs/CONFIGURATION.md` in `files_modified`, but `tests/config-schema-docs-parity.test.cjs` asserts that every key in `VALID_CONFIG_KEYS` appears (backtick-quoted) at least once in `docs/CONFIGURATION.md`. Without a doc row, the test would fail and the commit would not be parity-clean.
- **Fix:** Added a single Settings-table row for `phase_id_convention` adjacent to `phase_naming`, with three-state value enumeration and a link back to D-09 in the phase CONTEXT doc.
- **Files modified:** `docs/CONFIGURATION.md`
- **Commit:** included in `3a6577f0` (single-commit plan)

### Plan-stated artifact assumption that did not require action

**Plan's verify check `grep -q "phase_id_convention" get-shit-done/bin/lib/configuration.generated.cjs`** — this would fail by the literal-grep reading, because the generated CJS file does not inline schema content; it `require()`s the JSON manifests. The plan's intent (the new key must be reachable from the CJS adapter at runtime) is satisfied — verified by direct runtime probe (see Verification section above). The `lint-shared-module-handsync.cjs` test referenced in the plan does not exist in the current tree; the actual hand-sync guard is `tests/config-schema-sdk-parity.test.cjs`, which passes 7/7. No further action needed; logging this here for downstream awareness.

### Out-of-scope notes

None. No pre-existing unrelated warnings or test failures encountered.

## Key Decisions

- **`phase_id_convention` placement adjacent to `phase_naming`** in both manifests (per plan `key_links`).
- **Default `null` (not `'free-form'`)** — matches plan's must-have truth #2 ("unset = free-form tolerated"). Explicit `'free-form'` remains a valid setting users can opt into; absence is the silent default.
- **No on-write enforcement code added in this plan** — per planner pick (PLAN.md objective): AUTO-FIX on write, but enforcement lives in Plan 06 (migration writes already use normalized form via `normalizePhaseName`) and Plan 05 (W021 emits warning, not error). This plan only adds the schema field.

## Tech Stack

### Patterns Reinforced
- **Manifest-as-single-source-of-truth (Phase 2 Cycle 5, #3536):** Both the CJS adapter (`get-shit-done/bin/lib/configuration.generated.cjs`) and the SDK adapter (`sdk/src/query/config-schema.ts`) re-read `sdk/shared/config-schema.manifest.json` at runtime. Adding a key to the manifest is the only required edit; both sides flow through. Confirmed by parity tests.
- **Adjacent-placement convention:** New config keys land adjacent to their semantic neighbor in `validKeys` (here: `phase_naming` → `phase_id_convention`), and the same in `CONFIG_DEFAULTS` and `docs/CONFIGURATION.md`. Pattern from PATTERNS.md.

## Commits

- `3a6577f0` — `feat(02.01-03): add phase_id_convention config key`

## Hand-off to Downstream

- **Plan 05 (W021 validator):** Read `loadConfig(cwd).phase_id_convention`. If `=== 'milestone-prefixed'`, emit W021 warning on any roadmap phase entry that fails the milestone-prefixed regex. If any other value (including `null` or `'free-form'`), do nothing (legacy-tolerated).
- **Plan 06 (migration tool):** On `--apply` success, write `phase_id_convention: 'milestone-prefixed'` into `.planning/config.json` via the existing config-write path. On `--apply` invocation against an already-migrated project (config flag already set OR all phase IDs already conform), exit clean per D-11 idempotence.

## Self-Check: PASSED

Files claimed to exist:
- `sdk/shared/config-schema.manifest.json` → FOUND (contains `phase_id_convention`)
- `sdk/shared/config-defaults.manifest.json` → FOUND (contains `phase_id_convention: null`)
- `docs/CONFIGURATION.md` → FOUND (contains `phase_id_convention` row)
- `get-shit-done/bin/lib/configuration.generated.cjs` → FOUND (regenerated; runtime-verified to surface key)

Commit claimed: `3a6577f0` — FOUND on `worktree-agent-ab21861df1b2e1961`.

All tests pass (9283/9283).
