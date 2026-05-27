# HANDOFF — get-shit-done

## ✅ STATUS (2026-05-27): bracket EMIT-PATH hardening COMPLETE + progress parity relaxed

On `feat/milestone-prefixed-phase-ids`. The two emit-path follow-ups the prior STATUS flagged are **done**, plus phase.remove (which the investigation revealed was unbuilt in BOTH impls). 5 atomic commits (`e2f84599`..`1b5a8357`), TDD, run as hardening commits (same cadence as #1–#5 / C1–C5).

**What landed (all SDK, convention-gated on `phase_id_convention === 'bracket'`):**
- **`e2f84599` phase.add EMIT** — was the chicken-and-egg: numbering was fixed (C2) but emit stayed legacy (`GSD-03` + `### Phase 3:`). Now emits bracket dir `{PROJECT}.{MM}-{N}-slug`, heading `### [{PROJECT}.{MM}] {N}:` (no "Phase" word), `**Depends on:** {N}`. New SDK `deriveMilestonePadded` (reads STATE.md `milestone:`, byte-equiv to CJS). **Verified live:** dry-run on this repo now returns `GSD.01-03-smoke-probe` + `### [GSD.01] 3:` (milestone 01 because this repo's STATE says `v1.0` — internally consistent; the prior handoff's "GSD.02-03" guess didn't account for STATE).
- **`fa642661` phase.insert** — was bracket-blind on BOTH read (3 heading patterns keyed on `Phase N:` → couldn't find the after-phase) and emit. Shared bracket-tolerant `HEADING_PREFIX` alternation + bracket emit.
- **`a5d8b724` phase.remove** — was UNBUILT in both SDK and CJS (CJS `renameIntegerPhases` identically bracket-blind). Now **milestone-scoped**: disk renumber (both rename helpers capture+preserve the `{PROJECT}.{MM}-` prefix, scoped to the removed phase's milestone), ROADMAP bracket section-removal + heading-renumber scoped to the exact prefix. **Fixed a latent cascade bug** (descending global string-replace re-matches a just-renumbered heading — present in the legacy path too; made ASCENDING). **Deliberate scope:** bare-number ROADMAP refs (plan-id checkboxes, table rows, inline "Phase N", bare `Depends on`) are NOT rewritten on bracket repos — milestone-ambiguous; bracket carries renumber semantics in the heading prefix. Linchpin test: two milestones w/ same phase numbers, remove from one, assert the other untouched on disk AND ROADMAP.
- **`737af3a6` progress golden parity relaxed** — strips the two bracket-blind fields (`phases[].number`/`name`) before `toEqual`, keeps strict parity on all else, positively asserts SDK is bracket-correct. Per ADR-3524 (SDK leads, CJS retiring) + Brandon's call. Does NOT mirror into CJS, does NOT revert the SDK fix.
- **`1b5a8357` doc** — `references/phase-id-convention.md` gains a "Read & Emit Hardening" section (grammar unchanged).

**Gating decision (differs from CJS, intentional):** SDK emit gates on `phase_id_convention === 'bracket'`; the CJS `phase.cjs` gates on `project_code` presence. The drift gate fires ONLY when convention is already bracket (verified `roadmap-upgrade.cjs:1711`), so it does NOT backstop a legacy-repo-with-project_code — meaning the CJS `project_code`-gate is a **latent bug** (would emit bracket into a legacy repo). The SDK does not inherit it. **Flagged for CJS cleanup-or-retirement, NOT fixed here** (`phase.cjs:641/733/827`).

**init.ts:** confirmed NON-issue — it has no notion of `phase_id_convention`, so legacy-at-init is correct (convention is set later by the migrator).

**Suite:** golden+query **5 failed / 1258 passed** (was 6 — the lone NEW read-sweep failure `progress` is now relaxed). phase-lifecycle 89/89. The remaining **5 are pre-existing, NON-convention baseline failures** for separate triage: `config-mutation > configNewProject` (defaults), `golden-policy` (registry coverage), `golden.integration > validate.health` (repairable_count + warning fix-text divergence — a genuine SDK/CJS logic diff entangled with this repo's stale STATE.md, NOT clean bracket-blindness — do NOT relax it as bracket), `read-only-parity > stats.json` + `history.digest` (git/timestamp state). Full E2E (phase-runner/lifecycle-e2e) untouched by SDK changes (they spawn the CJS) — confirmed flaky-in-concurrent, pass in isolation.

**Per Brandon (2026-05-27): nothing goes up to Tom until the product is complete.** The emit story is now complete (add/insert/remove). PR to redux stays gated.

**Next arc (pre-PR):** triage the 5 baseline failures (esp. validate.health — its own thing); optionally mirror the read+emit sweep into core.cjs OR formally retire the CJS dir-scanners; the CJS `project_code`-emit-gate latent bug; then CHANGELOG + #39 bracket re-frame → PR to `open-gsd/get-shit-done-redux`.

---

## ✅ STATUS (2026-05-26 late PM): bracket READ-PATH hardening sweep COMPLETE (C1–C5)

On `feat/milestone-prefixed-phase-ids`. The Brandon-approved read-path sweep is done — 5 atomic commits (`4a5ed53a`..`2cb85a2d`), run as hardening commits like findings #1–#5 (Option B; no formal phase, since phase.add was the bootstrap chicken-and-egg). All ~12 bracket-blind dir-scanners now route through ONE centralized, bracket-aware helper.

**What landed:**
- **C1 `4a5ed53a`** — centralized `PHASE_DIR_TOKEN_RE` + `roadmapHeadingPhaseRe()` (moved out of validate.ts) + new `extractPhaseNumber()` / `extractPhaseNumberAndName()` in `helpers.ts`. Zero behavior change.
- **C2 `fe31bcdf`** — phase.add proven repro FIXED. `scanSequentialMaxPhaseFromDirs` (dir prefix) + `scanSequentialMaxPhaseFromMilestone` (heading label) + `searchPhaseInDir`. **Verified live:** dry-run `phase.add` on this repo now returns `phase_number 3` (was `01`).
- **C3 `f48f9d8a`** — verify / progress (×2) / audit-open (×3) / uat.
- **C4 `65fd8bb9`** — init (initMilestoneOp) / init-complex (initProgress, ×2 sites).
- **C5 `2cb85a2d`** — phase-lifecycle phaseComplete (×2) / state-mutation stateSync.

**Test coverage accounting (honest):** dedicated bracket tests added at 7 handlers — helpers (C1, 13 cases), findPhase, phaseAdd (integration), scanSequentialMaxPhaseFrom{Dirs,Milestone}, progress (progressJson), auditUat, initProgress. The remaining sites — `verify.ts:159` (its old fallback was the benign `normalized`), `audit-open` (×3, no unit-test file → golden/integration only), `initMilestoneOp`, `phaseComplete` (×2), `stateSync` — ride the **identical proven idiom** + the C1 helper unit tests; building bespoke bracket harnesses for them is diminishing returns. Zero regression confirmed against the full pre-existing suite.

**⚠️ METHODOLOGY FINDING — trust the grep, not the inherited list.** The handoff's site list was empirically INCOMPLETE: a comprehensive `grep -rn 'match(/\^(\\d' src/ --include='*.ts'` (non-test) caught **`progress.ts:95`** (a second, more-restrictive scan `progressJson` actually uses for `phases[].number`) — NOT in the list, surfaced by a bracket test that failed. If you ever do similar hardening, sweep with grep across `src/` rather than trusting an inherited site list.

**🔻 TWO emit-path follow-ups deliberately OUT of this read-path sweep (next arc):**
1. **phase.add EMIT form** — dry-run still emits legacy `GSD-03-...` dir + `### Phase 3:` heading (not bracket `GSD.02-03-...`). The numbering is fixed; the emit form is not. Sites: `computePhaseDirectory` / `buildPhaseRoadmapEntry` in `phase-lifecycle-policy.ts` + the migrator translation layer.
2. **`phase-lifecycle.ts:699`** (phaseRemove dir-rename helper) — a sibling found by the grep that is bracket-blind, but it **reconstructs** the dir from parsed milestone/letter/decimal/slug parts to rename it. Routing only its read would make it *detect then mangle* bracket dirs to legacy form — WORSE than the current clean skip. Needs the emit-form decision; belongs with follow-up #1, NOT a read-path fix.

**Pre-PR doc task (carry forward):** `references/phase-id-convention.md` still doesn't document findings #1–#5 **or** this read-path sweep — add a `docs(GSD-02.02)` commit before the PR (the sweep hardens read internals to match the existing grammar; it does not change the grammar contract, so the doc gets one appended bullet, not a rewrite).

**Suite:** post-sweep 6 failed / 1976 passed (1990 total; +23 tests from this sweep's bracket cases). The 5 baseline failures are all UNCHANGED — `config-mutation > configNewProject`, `golden-policy`, `golden.integration`/validate.health, `read-only-parity.integration` stats.json + history.digest (the last two are git/timestamp-state-sensitive, not bracket; see the "(prior)" caveat).

**ONE new failure, expected and accepted: `golden.integration > progress`.** SAME CLASS as the baseline `validate.health`: the SDK now correctly extracts the bracket phase number (`number: "01"`, real name) while the **legacy CJS (`get-shit-done/bin/lib/core.cjs`) stays bracket-blind** (`number: "GSD.01-01-..."`, empty name), and the golden parity test pins SDK output to CJS. The cause is the read-path sweep being *correct* — not a regression. Per ADR-3524 (SDK owns behavior) the SDK leading the CJS during migration is the expected state; this rolls into the **pre-PR parity triage** the handoff already defers, alongside validate.health. Resolution options (next arc, NOT this sweep): either mirror the sweep into core.cjs's progress/dir scanners (same ~12 sites — core.cjs's `extractPhaseToken` is already bracket-aware but its dir-SCANNERS are not), OR relax the golden parity to allow SDK-leads-CJS on bracket repos. Do NOT keep CJS in lockstep by reverting the SDK fix.

**Phase-runner E2E:** a full-suite re-run showed 2 extra failures (`phase-runner.integration` ×2, 326s + 976s durations) — runaway timeouts caused by running two vitest suites concurrently. **Confirmed flaky: in isolation all 9 phase-runner + lifecycle-e2e tests PASS** (genuinely slow real-subprocess E2E — 132s/173s/672s, ~15 min total; they spawn the untouched CJS). Not code-related. NOTE for future runs: don't run a second vitest suite concurrently with the full suite — these E2E tests will time out. Repo left on `feat/milestone-prefixed-phase-ids`.

---

## ✅ STATUS (2026-05-26 PM): release blocker FIXED (finding #4); upstream confirmed by Tom — PR unblocked

On `feat/milestone-prefixed-phase-ids`. The `next-decimal` bracket-blindness release blocker is **fixed** (`89225669`, finding #4) — see below. **Upstream confirmed:** Tom Boucher replied 2026-05-22 ("Yes, this is me"; LinkedIn Tom Boucher / SAS Institute), so the migration is verified good-faith and the **PR gate is cleared**. PR work (CHANGELOG rewrite + #39 bracket re-frame, retargeted to redux) is now actionable.

> ⚠️ **Suite caveat:** the prior "9489/9489" was environment-specific. **This checkout has 5 pre-existing failures** unrelated to the convention work — `config-mutation` (configNewProject defaults), `golden-policy` (registry coverage), `golden.integration` (validate.health), `read-only-parity` (stats.json, history.digest). All are git-history/`.planning`-state-sensitive parity tests; **confirmed present on clean HEAD with finding #4 stashed** (zero regression from this change). Worth a separate triage pass; they gate a clean PR suite.

### Real-repo findings #1–#3 (prior, shipped) — atomic TDD, each live-validated read-only, repos untouched:

- **#1 — project_code inference** (`4a6f72bc`): config-unset repos (design-desk) infer project_code via prefix-first cascade (existing `XX-` dir prefix → repo-name initials → git remote → none), written back to config on `--apply`. `resolveProjectCode` + `deriveCodeFrom*` in roadmap-upgrade.cjs.
- **#2 — dup half-migrated dir collisions** (`adeed386`): two source dirs → one canonical target (design-desk `01-`/`DD-01-`). Most-canonical survivor; collapse strict content-subset twins (reversible staging), REFUSE on divergence. `resolveDirCollisions`.
- **#3 — sentinel-range dirs** (`3ffb7c87`): `0.x`/`999.x` (TCCC `00.1-blake-…`) migrate into full bracket form `[TCCC.01] 00.1` (milestone attached, token kept so `isSentinelPhaseId` still flags it). **Reverses D-07's dir-naming exemption** (semantics preserved via retained token). Brandon decision.

### ✅ RELEASE BLOCKER FIXED — `next-decimal` bracket-awareness (`89225669`, finding #4)

`next-decimal` was blind to bracket-form dirs/headings, so it re-issued an existing decimal → collision. Two additive fixes in `sdk/src/query/phase-lifecycle-policy.ts` (the collectors `phaseNextDecimal` feeds, NOT `computeNextDecimalPhase` itself, which is a pure consumer):
- `collectDecimalSuffixesFromDirNames` — prefix alternation now optionally consumes the `.{milestone}` segment (`(?:\.\d+)?`) so `GSD.02-06.1-foo` matches; legacy `GSD-`/`MYAPP01-`/bare forms unchanged (CR-3267 still green).
- `collectDecimalSuffixesFromRoadmap` — heading regex now also matches bracket headings `[XX.MM] N.M:` (which drop the literal word "Phase").

Verified end-to-end: CLI `query phase.next-decimal 06` on a bracket fixture returns `next:06.4 / existing:[06.1,06.2,06.3]` (was `next:06.1 / existing:[]`). 5 new unit tests + 2 regression guards; `phase-lifecycle.test.ts` 77/77. `phase.next-decimal` golden parity passes.

### Open items (next session)
- **DD-04 — RESOLVED (no finding #5).** design-desk's `DD-04-…` is an empty stub (`.gitkeep` only, from a manual "wip reorg" commit), no ROADMAP entry, no project_code in config → no derivable milestone, so the migrator *cannot* bracket-migrate it without inventing data (violates the format-only hard line). Brandon's call: this is a **setup problem**, not a migrator concern — design-desk (and similar) need a proper GSD setup (phases via `phase.add` keep dir↔ROADMAP atomic). Orphan/drift reconciliation is the validator's job, not the migrator's. The DD-04 stub is design-desk data hygiene (roadmap-or-delete), out of GSD scope.
  - **✅ Finding #5 FIXED (`6a04e3e7`):** `validate.consistency` + `validate.health` were inert on bracket repos (both phase-sets empty → checks passed vacuously). DRY'd the copy-pasted blind pattern into `PHASE_DIR_TOKEN_RE` + `roadmapHeadingPhaseRe()`; routed all 4 dir scans + 3 heading scans through them. 3 new tests; validate.test.ts 39/39; consistency golden parity unchanged.

### ✅ DONE: Bracket read-path hardening sweep (Brandon approved 2026-05-26 → completed same day, C1–C5; see top STATUS)
The original approach notes are retained below for the record. All sibling sites in the list were routed through the centralized helper (plus `progress.ts:95`, found by grep, NOT in this list). `phase.ts:107` (phase.add) numbering is fixed; its EMIT form + `phase-lifecycle.ts:699` are the two flagged emit-path follow-ups (see top STATUS).

The bracket migration (GSD-02.02) hardened the **primary** read path (`extractPhaseToken`/`phaseTokenMatches`/`getPhaseDisplayLabel`) but left **secondary dir-scanners** using `/^(\d+[A-Z]?(?:\.\d+)*)/` (leading-digit only) — blind to bracket dirs (`GSD.02-…` starts with a letter). Findings #4 (next-decimal) and #5 (validate) are the first two fixed. The SDK-wide sweep found these sibling sites (per-site verification still needed, but all share the pattern):
`verify.ts:159`, `progress.ts:228`, `phase-lifecycle.ts:1207/1218`, `audit-open.ts:298/354/407`, `uat.ts:300`, `state-mutation.ts:1433`, `init.ts:958`, `init-complex.ts:381/382/388`, `phase.ts:107`. (`helpers.ts:551/560` are `extractPhaseToken`'s intentional legacy fallbacks — NOT bugs.)

**⚠️ `phase.ts:107` (phase.add) is now a PROVEN repro, not a candidate.** Running `gsd-sdk query phase.add "X"` on this repo numbered the new phase **`01`** (blind to existing bracket dirs `GSD.02-01`/`GSD.02-02`) and emitted **legacy `GSD-01-` form**, not bracket. This means **GSD's own phase-management can't scaffold a bracket phase here** — the formal discuss→plan→execute path is blocked BY this bug (chicken-and-egg). Reverted by hand (gitignored `.planning/`; dir → `~/.Trash`, ROADMAP entry removed; STATE.md untouched — verified clean).

**Approach (Brandon-approved):** centralize dir→phase-number extraction through ONE bracket-aware helper — export `extractPhaseNumber()` from `helpers.ts` (prefix-stripping + bracket-aware, mirroring `PHASE_DIR_TOKEN_RE` from finding #5); verify + route all sites through it (kills the copy-paste root cause); TDD per handler. **Bootstrapping note:** since `phase.add` is broken here, either fix `phase.add` FIRST as the sweep's first commit (then formal phase-scaffolding works), OR run the sweep as atomic hardening commits like #1–#5 (no formal phase). Decide at session start. `plan-phase`/other GSD skills may also hit sibling blindness — watch for it.
- **Reference doc stale**: `get-shit-done/references/phase-id-convention.md` doesn't document #1/#2/#3/#4 — it's the contract Tom reviews against. Add a `docs(GSD-02.02)` commit before the PR.
- **5 pre-existing suite failures** (see STATUS caveat) — triage before a clean PR suite. Not convention-related.
- **Repo `CLAUDE.md`** still says `--repo gsd-build/get-shit-done` — STALE (see upstream migration below).

### ✅ UPSTREAM MIGRATED (2026-05-22) — CONFIRMED by Tom; retarget PRs to the fork
`gsd-build/get-shit-done` was deprecated by maintainer **Tom Boucher (`trek-e`)** → active fork **`open-gsd/get-shit-done-redux`** (the org `GSD-redux` seen in GitHub notifications is the old name; it redirects to `open-gsd`). Issue **#3712 → redux #39** (already carries `approved-enhancement`). Verified good-faith migration (real `$GSD` *crypto-token* rug-pull, separate from the dev tool; TÂCHES vanished). **Tom confirmed account-not-compromised out-of-band** (email 2026-05-22, "Yes, this is me"; LinkedIn Tom Boucher / SAS Institute) — **PR gate cleared.** A bracket-framed re-frame comment for #39 is drafted (note: #39's title still reads the superseded "Milestone-prefixed phase IDs (M-NN convention)" — re-frame to the bracket model before/at PR). The eventual PR + CHANGELOG retarget to **redux**, not gsd-build. Full detail: `~/.claude/projects/-Users-Higgins/memory/projects/gsd-upstream-migration.md`.

---

## (prior) STATUS (2026-05-22 PM): migrator hardened across real projects; suite fully green; deploy is Brandon's (next week)

Phase **GSD.02-02** (bracket-model re-foundation) is built, dogfooded against real projects, and **fully green: suite 9473/9473** (bug-3164 fixed this session). Convention work lives on `feat/milestone-prefixed-phase-ids`; this session's hardening + bug-3164 + auto-prompt enabler are consolidated onto it. The PIVOT spec below is the implemented design.

### This session (PM) — migrator hardening via carekit + cross-project dogfood

The carekit apply dogfood + uc-planner/GSD-v1.0 dry-runs surfaced and fixed **9 migrator gaps** (all TDD, atomic commits):
1. git stderr noise on untracked renames (ls-files probe stdio suppressed)
2. old-bracket `### [GSD] Phase N:` headings skipped + wrong milestone (precise skip + section-milestone for all entries + exact rawLine match)
3. bold bullets corrupted into `###` headings w/ prose loss (in-place token swap)
4. **bare-integer milestone semantics (Brandon decision):** no `## vN.M` section + no dotted ID → **milestone 01, integer is the PHASE** (`### Phase 5:` → `[UC.01] 05`). Single-milestone projects no longer fragment.
5. duplicate dir-rename entries (dedup via scheduledDirs)
6. emoji-marker bullets (`- ➡ **Phase 2.1:`, `- ✓`) skipped (marker-tolerant regex)
7. non-idempotent file re-stripping (isAlreadyCanonical accepts slugs)
8. missing artifact types VERIFICATION/REVIEW/UI-REVIEW/EVAL-REVIEW/SECURITY/HUMAN-UAT
9. unpadded file prefixes (`03.1-CONTEXT.md` in `CK.03-01` dir) not normalized (pad-tolerant compare)

**carekit dogfood result:** disposable worktree, applied clean — 16 dirs / 169 files / 33 ROADMAP edits, **idempotent** (`alreadyMigrated:true`), **zero residual old-form**. Worktree removed (no commits, per Brandon). carekit main untouched.

**bug-3164 fixed:** STATE.md milestone parser now tolerates `**Milestone:** v1.7` (colon inside bold) — was capturing `**`, so the active-milestone-archive never got scanned. Suite went 9466→9471 (all green).

### Auto-prompt deploy model (Brandon, this session)

Deploy is **per-update, not per-repo**: when updated gsd is invoked in any old-form repo it should auto-prompt migrate→check→clean. Enabler shipped: `resolvePhaseIdConvention()` with precedence **repo config → env `GSD_DEFAULT_PHASE_ID_CONVENTION` (if present) → `~/.gsd/defaults.json` → none**. **DEPLOY STEP (required for auto-prompt):** create `~/.gsd/defaults.json` = `{ "phase_id_convention": "bracket" }` (no shell mutation; survives across shells) — OR export `GSD_DEFAULT_PHASE_ID_CONVENTION=bracket`. Then the D-22 drift gate fires on any un-opted-in old-form repo on first invoke (blocks the command, prints the `roadmap upgrade --convention bracket` + `roadmap validate` steps). Repo config always wins; absent both → opt-in preserved. Test suite is hermetic (run-tests + TEST_ENV_BASE force the env to `''`, which also skips the file) — zero blast radius. Verified end-to-end (CLI integration + file-fallback tests). Suite **9473/9473**.

### Cross-project validation (read-only dry-runs — no new bugs)

uc-planner ✅, lifeos ✅, My Care UC ✅ (ROADMAP-only). **Two project-data caveats (NOT migrator bugs) — hand-fix before/at their migration:**
- **design-desk**: `project_code` unset in config **and** duplicate half-migrated dirs (`01-extraction-pipeline` AND `DD-01-extraction-pipeline`). Set project_code=DD + delete the stale half before migrating.
- **TCCC**: lone `00.1-blake-server-access-inserted-urgent` dir not renamed (milestone-00 edge); confirm intent. ROADMAP edits (16) are clean.

### Deferred to Brandon / next week (his explicit calls)

- **Deploy** the new gsd to `~/.claude/get-shit-done/` (auto-deploys on install) — Brandon, next week, after confirming no deploy bugs. Must set `GSD_DEFAULT_PHASE_ID_CONVENTION=bracket`.
- **Statusline** clean-reinstall to `~/.claude/hooks/` — part of the deploy (Brandon).
- **Fan-out** across real repos — handled by the auto-prompt on each repo-open post-deploy (NOT manual per-repo).

### PR-prep batch (secondary; gated on `approved-enhancement` on #3712)

- **CHANGELOG `[Unreleased]`** still describes the SUPERSEDED milestone-prefixed model — rewrite to the bracket re-foundation before any PR.
- **Rewrite issue #3712** from milestone-prefixed framing to the bracket proposal (Brandon-gated; `gh --repo gsd-build/get-shit-done`).
- **`/gsd:pr-branch`** clean bracket-only diff (Brandon chose clean-diff over full 45-commit history).
- **STATE.md** (get-shit-done's own, gitignored) history-table plan-IDs cosmetically mangled from an earlier bad apply — non-functional, lives only in the primary checkout. Low-priority sweep.

**DONE this session (all committed):**
- **Read-side + emit foundation** (Wave 1, `02.02-01`): D-20 hyphen-flip reverted; `getPhaseDisplayLabel(phaseId, projectCodeWithMilestone)` renders `[GSD.02] 02`; `extractPhaseToken` bracket-prefix fix; phase.cjs/core.cjs scan+emit retargeted; D-21 matcher kept.
- **Migrator + validator** (Wave 2, `02.02-02`): bracket EMIT, 3 input forms, idempotent, `phase_id_convention:'bracket'`, D-22 drift gate.
- **Statusline + reference doc** (Wave 2, `02.02-03`): bracket token render (milestone in bracket), `references/phase-id-convention.md` annotated grammar.
- **Gap-closure**: stale tests updated to bracket form (statusline/phase-dir/lifecycle); `references` inventory regen.
- **Migrator generalized + 3 bugs fixed** (TDD, project-agnostic, 38/38): bare-integer dirs (milestone from `## vN.M` OR bold `**[XX] vN.M —**`); stale-prefix file normalization; git-mv→fs fallback for untracked; atomic apply w/ rollback; structured-only cross-ref rewrite.
- **Migrate-first on GSD's OWN dirs**: `GSD.01-01-…`, `GSD.02-01-…`, `GSD.02-02-…` on disk; 48 internal files → prefix-less Option-B; ROADMAP bracket headings; drift gate now 0. (One tracked file via `git mv`; rest gitignored via fs fallback.)

**LOCKED grammar additions this session (Brandon):** one-canonical-form EVERYWHERE incl. ROADMAP headings, no literal "Phase" word; `phase_id_convention: 'bracket'`; legacy fallback (no project_code) drops "Phase" too → bare `2.1`; ship `references/phase-id-convention.md` as onboarding.

Full detail: `.planning/phases/GSD.02-02-bracket-model-phase-id-convention/02-04-SUMMARY.md`. Pre-PM-session rollback SHA `2ce76321`.

---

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
