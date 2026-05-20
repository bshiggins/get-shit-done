# HANDOFF — get-shit-done

## 🔄 PIVOT (2026-05-20): bracket model `[project.milestone] phase.subphase-plan`

**Decision (Brandon-directed, end of a long session):** Re-architect the naming convention away from milestone-**prefixed** phase IDs (milestone *inside* the token, `CK-02-02.01`) to the **bracket model** — surfaced everywhere as:

```
[CK.02] 02.02-00   =   [{project}.{milestone}] {phase}.{subphase}-{plan}
```

- `[CK.02]` — project + milestone (lifted OUT of the token)
- `02.02` — phase.subphase (dots for all phase-levels)
- `-00` — plan (one hyphen, only ever the plan)

A phase with no subphase reads `[CK.02] 02-00`; a subphase `[CK.02] 02.02`; its plan `[CK.02] 02.02-00`.

**Scope: on-disk too** — not just display. Brandon: *"this is what we should have done from the beginning."* **No code has been shown to Tom** (only issue #3712 is filed, no PR), so we are free to re-architect; #3712's "milestone-prefixed" framing must be reconsidered/replaced.

**Why it's the right foundation:** there are **3 numeric dimensions** (milestone, phase-path incl. subphases, plan) but only **2 separators** (hyphen, dot). The prefixed model crammed all 3 into one token → forced a collision (subphase-dot vs plan-dot, or two-hyphen ambiguity). Lifting milestone into `[project.milestone]` leaves the token with only phase-levels (dots) + plan (one hyphen) → **zero collision, no marker needed.** It also removes the semver ambiguity that D-20's hyphen flip was navigating (`Phase 10.01` reads as a version) — because the token no longer leads with the milestone.

### Fate of today's campaign (Phase GSD-02.01, 16 plans, 24 commits on `feat/milestone-prefixed-phase-ids` @ `5219f746`)

The campaign implemented the **milestone-prefixed** model + the corrected one-hyphen-then-dots D-20 flip. Under the bracket pivot:

| Plan | Decision | Fate under bracket model |
|---|---|---|
| 11 | D-20 dot→hyphen flip | **LIKELY REVERT** — milestone in `[CK.02]` removes the semver collision the hyphen solved; token reverts to dots + plan-hyphen |
| 12 | D-23 Block-1 migrator features | **REWORK** — migrator retargets the bracket form; the 3 Block-1 features themselves still apply |
| 13 | D-21 read-side numeric matcher | **KEEP** — model-agnostic padding tolerance; this is what actually fixed the original duplicate-dir bug (proven on live CareKit) |
| 14 | D-22 auto-trigger | **REWORK** — drift detection retargets the bracket canonical form |
| 15 | D-25 banner/label render | **REWORK** — `getPhaseDisplayLabel` emits `[CK.02] 02.02-00` instead of `[GSD] 02-01` |
| 16 | D-26 statusline | **REWORK** — token rendering retargets bracket form; two-line opt-in + D-19 glyph survive |

All 24 commits stay on the branch as intermediate history. Suite was green at pivot: **9423/9424** (the 1 failure is pre-existing `bug-3164`, milestone-archive consistency — unrelated; worth fixing separately for a clean PR suite).

### ⚠️ OPEN — settle FIRST before re-tooling: on-disk encoding

Paths can't hold brackets, so the `[project.milestone]` part needs an on-disk encoding. Two candidates:

- **Option A — milestone-grouped folders:** `.planning/phases/CK.02/02.02-slug/`. Cleanest namespace; mirrors the existing `.planning/milestones/v*-phases/` archive shape. **But** breaks GSD's deep assumption that phase dirs are flat siblings under `phases/` (SDK globs `phases/*`, the migrator, discovery all assume flat) → large SDK change.
- **Option B — inline `project.milestone` prefix (RECOMMENDED):** `CK.02-02.02-slug/`. Stays flat. **Tiny delta from today's D-20 form** — only the project↔milestone joiner changes (`CK-02` → `CK.02`). Critically, the **file** name then omits the milestone (it's in the dir prefix): a subphase plan is `02.02-00-PLAN.md` = phase.subphase-plan = dots + one hyphen → **the plan collision dissolves on disk too**, no marker. (Note the cosmetic double-number: `CK.02-02.02` = project.milestone `CK.02`, phase `02`, subphase... parseable, anchored by the `[A-Z]+\.\d+` prefix.)

**Migration must handle THREE input forms:** legacy dot (`CK-02.02`), today's milestone-prefixed (`CK-02-02.01`), and the new bracket-on-disk target. Idempotence + dirty-tree guard (D-11/D-12) carry over.

### Next session — re-architecture plan

1. **Settle the on-disk encoding** (recommend Option B) + the exact dir/file/ROADMAP/cross-ref grammar. This is a schema decision — review with Brandon (schema-review-with-user).
2. **Capture as new decisions** (supersede D-20/D-25/D-26; keep D-21/D-23 intent) — likely a fresh phase rather than more plans bolted onto GSD-02.01, since this is a re-foundation.
3. **Re-plan + execute:** revert Plan 11's flip; retarget migrator (Plan 12 logic) + auto-trigger (14) + render helper (15) + statusline (16) to the bracket form; keep Plan 13's matcher.
4. **Bar: zero old-form anywhere** — after migration, grep `.planning/` for legacy/prefixed forms must return nothing; GSD's *emit* side must never produce old-form going forward (not just migrate). Plan-IDs are IN scope now (no longer deferred).
5. **Re-dogfood on a disposable CareKit worktree** (the pattern proven this session: `~/code/carekit-worktrees/gsd-dogfood`, off CareKit's current branch — read-only checks on live, mutating checks on the worktree).
6. **Reconsider #3712** — its title/body describe milestone-prefixed; rewrite to the bracket proposal before any PR.

### Validated this session (against LIVE/worktree CareKit — keep as evidence)

- Read-side matcher (Plan 13): `CK-02.03` resolves from `02.3`, deep 3-level works, no false matches — **the original duplicate-dir bug is fixed** (this survives the pivot).
- Migrator dry-run/apply: 15 dirs, idempotent, dirty-tree guard works. Validator: 0 tool noise (5 genuine content gaps remain). Auto-trigger: block+prompt with exact command. Statusline: two-line + token + D-19 glyph render. (These were validated for the *prefixed* form; re-validate after retargeting to bracket.)

### Incidental finding (separate fix, not ours)

CareKit v3.0 discovery STATE renders `· milestone complete` at 0% — looks like a Scene-3 false-trigger in the statusline (`completed===total` when both ~0). Pre-existing; file separately.

---

## Phase 1 (PR A) status — unchanged

- Issue [#2020](https://github.com/gsd-build/get-shit-done/issues/2020) — still awaiting `approved-enhancement`. Branch `feat/announce-project-code` (separate from the convention work).

## ⚠️ Git workflow note

Feature branches cut off `main`; worktrees for parallel sessions; no `release/*` branches. Canonical workflow in `~/.claude/rules/git-workflow.md`. The `feat/milestone-prefixed-phase-ids` branch holds all the convention work (prefixed + the rebased dogfood-tool-fixes); `chore/dogfood-tool-fixes` was rebased in during this session.
