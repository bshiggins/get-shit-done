# Phase ID Convention (Bracket Model)

Reference for the bracket-model phase ID grammar used across GSD. Onboarding and
training material for implementers. Feeds the #3712 rewrite.

See also: [decimal-phase-calculation.md](decimal-phase-calculation.md) for `phase.next-decimal` usage.

---

## Annotated Grammar

The human-canonical (display) form of a full phase plan ID:

```
[GSD.02] 05.03-01
 │   │   │  │   │
 │   │   │  │   └── plan        01   (one hyphen; only ever the plan)
 │   │   │  └────── subphase    03   (dot separator; optional)
 │   │   └───────── phase       05
 │   └───────────── milestone   02   (v2.0)
 └───────────────── project     GSD
```

**3 numeric dimensions, 2 separators.** Lifting the milestone into `[project.milestone]`
leaves the token with only phase-levels (dots) and one plan (one hyphen) — zero collision,
no disambiguation marker needed.

---

## Grammar Rules

| Segment | Format | Example |
|---------|--------|---------|
| Project | Uppercase alpha code | `GSD`, `CK` |
| Milestone | Dot-joined into bracket | `.02` inside `[GSD.02]` |
| Phase | Zero-padded integer | `05` |
| Subphase | Optional `.NN` | `.03` (omit when none) |
| Plan | One hyphen + zero-padded integer | `-01` |

Phase path regex: `\d+(\.\d+)?` — subphases are optional.

---

## Display Form

```
[CK.02] 02.02-00     # full phase + subphase + plan
[CK.02] 02-00        # no subphase (bare phase + plan)
[CK.02] 02.02        # phase reference (no plan suffix)
```

No "Phase" word anywhere — the bracket token is the canonical identifier on every
human-facing surface (runtime banners, agent descriptions, statusline, ROADMAP headings).

---

## On-Disk Encoding (Option B — no brackets)

Brackets are filesystem-legal but impose a distributed, permanent escaping tax across
bash hooks, git, fast-glob, and every external globber. The translation cost is small
and centralized (2 sites). Therefore: **no brackets on disk.**

| Surface | Form | Example |
|---------|------|---------|
| Display / human-canonical | `[{project}.{milestone}] {phase}[.{subphase}][-{plan}]` | `[CK.02] 02.02-00` |
| Directory | `{project}.{milestone}-{phase}[.{subphase}]-{slug}/` | `CK.02-02.02-some-feature/` |
| Plan file | `{phase}[.{subphase}]-{plan}-PLAN.md` | `02.02-00-PLAN.md` |
| Summary file | `{phase}[.{subphase}]-{plan}-SUMMARY.md` | `02.02-00-SUMMARY.md` |

The milestone is in the **directory prefix** (not the filename). Plan files use only
the all-dot phase token + plan index — the milestone is unambiguous from the directory
context, so it is not repeated inside the file.

---

## Translation Layer (2 sites only)

On-disk and display forms share a trivial translation:

- **Migrator EMIT:** `[CK.02]` → `CK.02-` (dir prefix)
- **Display RENDER:** `CK.02-` dir prefix → `[CK.02]` display token

No other site changes. The SDK discovers phases by `readdir` + string filtering —
the discovery path is bracket-agnostic.

---

## Optional Subphases

The subphase segment `.NN` is optional. Both forms are legal:

```
[CK.02] 02-00        # phase 02, no subphase, plan 00
[CK.02] 02.02-00     # phase 02, subphase 02, plan 00
```

On disk:

```
CK.02-02-some-feature/         # no subphase
CK.02-02.02-specific-feature/  # with subphase
```

Subphases are for **genuine decomposition** only. The bracket model removes the
historic driver of misuse: milestone is now in the bracket, so phases renumber
freely within a milestone.

---

## ROADMAP Heading Forms

```markdown
### [GSD.02] 02.02: Feature Name     # detail heading
**[GSD.02] 02.02: Feature Name**     # bullet / summary line
```

No "Phase" word. No milestone section headers use this form — milestone sections
use `## [GSD] v2.0 …` (project code without integer, no plan segment).

---

## Rationale

The D-20 milestone-prefixed model (`GSD-02-02.01`) crammed 3 dimensions (milestone,
phase-path, plan) into one token using only 2 separators — forcing a collision
between the subphase-dot and plan-dot. The bracket model lifts the milestone out
into `[GSD.02]`, leaving the token with only phase-levels (dots) and one plan
(one hyphen). The collision disappears structurally, with no disambiguation marker.

The bracket also removes the semver-ambiguity that the D-20 hyphen flip was
navigating (`Phase 10.01` reads as a version number). With the milestone lifted
out, the token no longer leads with the milestone integer.
