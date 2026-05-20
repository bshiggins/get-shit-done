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

Empirical correction: **brackets ARE filesystem-legal** (created `[CK.02] 02.02-slug/` fine; the SDK discovers phases by literal `readdir` + `join` + string/regex filtering, NOT by building globs from IDs — verified across `sdk/src/query/*`). The handoff's earlier "paths can't hold brackets" was wrong. Real cost of brackets-on-disk = a *distributed, permanent* escaping tax (glob character-class + space-splitting) across every bash hook/script/`git`/external-globber (`todo` CLI, `fast-glob` in skills) in GSD **and downstream projects** — vs. the *small, centralized* cost of a translation layer (2 sites). Decided against brackets-on-disk on that asymmetry.

**LOCKED grammar (Brandon, 2026-05-20):**
- **Display / human-canonical:** `[CK.02] 02.02-00` = `[{project}.{milestone}] {phase}.{subphase}-{plan}`.
- **On disk (Option B, no brackets):** dir `CK.02-02.02-slug/`, file `02.02-00-PLAN.md`. Flat siblings under `phases/` (no SDK structural change). File omits the milestone (in the dir prefix) → plan collision dissolves on disk, no marker.
- **Subphases OPTIONAL:** phase path `\d+(\.\d+)?` — bare `[CK.02] 02-00` / `CK.02-02-slug/` legal; subphase `[CK.02] 02.02-00` / `CK.02-02.02-slug/` legal. The optional-segment branch stays in every tool.
- **Translation layer (2 sites only):** migrator EMIT (`[CK.02]` → `CK.02-` prefix) + display RENDER (`CK.02-` → `[CK.02] `). Trivial pure regex.

**✅ Depth RESOLVED (false alarm).** Live carekit dirs are `CK-MM.PP[.SS]` where the leading number is the **milestone** (`02`=v2.0, `999`=backlog). The "3-level" `CK-02.02.01` = milestone.phase.subphase; lifting milestone to `[CK.02]` leaves `phase.subphase` = exactly 2 numbers → fits the locked `\d+(\.\d+)?` regex. `ls` confirms nothing has 4 numbers. No regex widening, no level-dropping. Migration transform: `CK-MM.PP[.SS]` → `CK.MM-PP[.SS]` (project-joiner `-`→`.`, milestone-joiner `.`→`-`; phase/subphase dots untouched).

**✅ Subphases RESOLVED — KEPT (optional), migrator stays format-only.** The carekit subphases (`02.02.01`, `02.04.01..04`) were misuse: a new milestone landed on already-numbered phases and they subphased instead of renumbering. The bracket model removes that *driver* (milestone lifts out, phases renumber freely within a milestone) — so subphases stay in the grammar for genuine decomposition. Removing them is a breaking data-model change to shared infra to fix a carekit-local slip; not justified. **Hard line:** the migrator does **format-only, structure-preserving** translation (`CK-02.02.01` → `CK.02-02.01`). Re-interpreting a misused subphase as a phase (flatten/renumber) is a **separate, deliberate taxonomy cleanup** Brandon drives — NOT baked into the migrator (it would make the migrator non-mechanical and able to mangle cross-refs).

**Migration must handle THREE input forms:** legacy dot (`CK-02.02`), today's milestone-prefixed (`CK-02-02.01`), and the new Option-B target. Idempotence + dirty-tree guard (D-11/D-12) carry over.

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
