# HANDOFF — get-shit-done

## Active — Phase 2.01 milestone-prefixed convention (2026-05-18 close)

**Primary branch:** `feat/milestone-prefixed-phase-ids` at `a86ed00d` — 32 commits ahead of `origin/main` (not pushed)
**Worktree branch with additional fixes:** `chore/dogfood-tool-fixes` at `28f933d3` — 5 commits NOT YET rebased into the primary PR branch
**Worktree path:** `/Users/Higgins/code/get-shit-done-worktrees/tool-fixes/`
**Upstream issue:** [#3712](https://github.com/gsd-build/get-shit-done/issues/3712) filed 2026-05-18 — currently `needs-triage`, awaiting `approved-enhancement`

### What this session shipped

**Plan 09 fully executed and closed** (all 4 sub-objectives):
- Dogfood snapshot + 4 evidence checkpoints captured
- CHANGELOG `[Unreleased]` entries (hyphen-form per D-20)
- W021 next-step pointer + installer post-upgrade discovery notice
- ENHANCEMENT-ISSUE.md drafted, reviewed, and FILED at gsd-build/get-shit-done#3712

**D-20 (NEW decision, Brandon-directed 2026-05-18):** convention separator flipped dot→hyphen (`Phase M-NN` not `M.NN`) to avoid semver collision at milestone ≥10. Rationale captured in issue body Part 1 + Alternative #7. Prototype code (Plans 01-07) still uses dot — Plan 10's first task is the flip.

**Real-world dogfood findings + tool fixes** (on `chore/dogfood-tool-fixes` worktree):
| Commit | Finding | What |
|---|---|---|
| `1e072bce` | #3 | validator W006/W007 canonical pairing (dir + heading harmonize via getPhaseDirFromPhaseId) |
| `6f08c0dd` | #5 | validator archive walk: no fallback to previous-milestone archive when active milestone has no archive dir |
| `430419f5` | I + #4 | helper accepts active-milestone override + W021 detector tightened to H2-only sections |
| `28f933d3` | #2 | migrator detects padding drift on already-decimal phase IDs (CK-02.1 → CK-02.01), internal file renames, bulk cross-ref rewrites across all .md (archive excluded) |

**Empirical validation:** ran extended migrator against fresh-from-main Carekit worktree. Result: 14 dir renames + 164 internal file renames + 150 cross-ref rewrites, atomic, zero duplicates. Matches manual cleanup script output exactly for Block 2 work. Carekit went 56 → 3 warnings on the manual-cleanup branch.

**Caught + fixed mid-dogfood:** rewrite-ordering bug (writes happened after renames, created duplicates). Fix landed in `28f933d3` with comment block documenting the bug to prevent regression. Validates the dogfood loop itself.

### Next session priorities (after `/vision-refresh`)

**Pre-requisites before opening the upstream PR:**
1. **Dot → hyphen flip** across prototype code (~1-2 hr regex+test pass across helpers.ts, helpers.generated.cjs, roadmap-upgrade.cjs, verify.cjs, all tests with dot-form fixtures)
2. **Rebase `chore/dogfood-tool-fixes` into `feat/milestone-prefixed-phase-ids`** (~15 min) — 5 commits forward
3. **Run `cd sdk && npm install && npm run gen:helpers`** to regenerate CJS adapter properly (manually mirrored during session)

**Strongly recommended before opening the PR:**
4. **Build Block 1 migrator features** (~2 hr total) — wave frontmatter retrofit, orphan SUMMARY slug matching, deprecated config key removal. Closes the "59% there" gap (23 of 56 Carekit warnings still need these).

**Nice to have:**
5. **Dogfood on more projects** (MUC, Eclipse, CCCo, finance) — pattern variance check, ~15 min each
6. **Decide sentinel β padding** (open question, currently skipped to preserve existing test)

**After `approved-enhancement` label arrives** (Plan 10):
7. Push fork + open PR + STOP-AT-PUSH per D-16

### Already complete (this convention work, cumulative)

| Plan | What | Status |
|---|---|---|
| 01 | SDK helpers + CJS adapter | ✅ on primary branch |
| 02 | Heading regex bracket tolerance | ✅ on primary branch |
| 03 | `phase_id_convention` config field + gen-time manifest fix | ✅ on primary branch |
| 04 | core.cjs adopts helpers; prefix bug structural fix | ✅ on primary branch |
| 05 | W021 validation + `roadmap validate` subcommand | ✅ on primary branch |
| 06 | Migration tool (`gsd-tools roadmap upgrade`) | ✅ on primary branch (extended on worktree) |
| 07 | Workflow files surface canonical phase-dir | ✅ on primary branch |
| 08 | HQ statusline D-19 mismatch glyph | ✅ in HQ repo |
| 09 | Dogfood + CHANGELOG + discoverability + ENHANCEMENT-ISSUE.md filed | ✅ closed; issue #3712 |
| 10 | Push fork + open PR | 🚧 gated on `approved-enhancement` |

### Related: Carekit cleanup (cross-project this session)

- Manual cleanup branch `chore/milestone-prefixed-cleanup` (worktree at `~/code/carekit-worktrees/milestone-prefixed-cleanup`) — 4 commits, NOT yet merged to main, validates at 3 warnings (all known intentional drift)
- Carekit primary checkout is on `chore/planning-state-2.8-wave1-sync` branch (the 2026-05-15 rescope commit landed via Brandon during this session) — NOT yet on main

### Detailed findings + scoreboard

Full session-by-session evidence in `.planning/phases/GSD-02.01-milestone-prefixed-phase-ids-migration/CAREKIT-DOGFOOD-FINDINGS.md` — 8 findings, the empirical scoreboard, recommended Plan 10 bundling, and follow-up issue scope.

### Install status (unchanged from session start, with hot-copies for testing)

- `~/.claude/get-shit-done/` runtime distribution at `v1.50.0-canary.0`
- Hot-copied during this session for live testing of the 5 worktree-branch fixes (verify.cjs, helpers.generated.cjs, roadmap-upgrade.cjs all match `chore/dogfood-tool-fixes` worktree as of session end)
- Production install path (symlink + npm install -g) unchanged from prior session HANDOFF

### Phase 1 (PR A) status — unchanged

- Issue [#2020](https://github.com/gsd-build/get-shit-done/issues/2020) — still awaiting `approved-enhancement`
- Branch: `feat/announce-project-code` (separate from Phase 2.01)

---

## ⚠️ Git workflow note — 2026-05-14

Feature branches cut off `main`; worktrees for parallel sessions; no `release/*` branches. Canonical workflow lives in `~/.claude/rules/git-workflow.md`.
