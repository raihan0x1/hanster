# Project Blueprint Templates

Keep every file short, factual, and tailored to what actually exists in the repository. Delete any section that does not apply.

## 1. `AGENTS.md` (Project Root)

```md
# <Project Name>

<1–2 sentences: what this repo is and who uses it.>

## Commands
- Test: `<exact command>`
- Typecheck / Lint: `<exact command>`
- Build / Run: `<exact command>`

## Map
- `<src/or/app/>` — <what lives here>
- [CODING_STANDARDS.md](CODING_STANDARDS.md) — review standards (judgement calls)
- [CONSTRAINTS.md](CONSTRAINTS.md) — non-negotiable quality gates *(include only if created)*
- [DESIGN.md](DESIGN.md) — UI tokens and visual anchors *(UI repos only)*
- [GLOSSARY.md](GLOSSARY.md) — domain vocabulary *(add pointer once created)*

## Repo Rules
- <Only rules unique to this repository that a linter cannot enforce.>
```

If `CLAUDE.md` already exists and duplicates `AGENTS.md`, ask to replace duplicated sections with `@AGENTS.md` so one file stays the source of truth.

## 2. `CODING_STANDARDS.md` (Review-Time Judgement Calls)

Seed only the blocks matching the detected stack. Never duplicate rules already enforced by ESLint, Ruff, TypeScript, or Clippy.

- **TypeScript / React / Next.js:**
  - Parse external API/form/env payloads once at the boundary; avoid `as` casts to silence real type mismatches.
  - Keep state minimal: model exclusive states as one tagged union instead of overlapping booleans.
  - Reuse shared UI primitives and check both closed and open states (keyboard + focus) before adding new controls.
- **Python:**
  - Validate external inputs once at boundaries (Pydantic/dataclasses); keep core logic in pure typed functions.
  - Bound batch/history queries explicitly and avoid per-item DB or network calls inside loops.
  - Prefer `uv`, `ruff`, and `ty`/`mypy` for mechanical checks; keep side effects explicit.
- **Postgres / Supabase:**
  - Every schema migration must state whether it is additive/reversible or destructive; never drop data without an explicit Stop Point.
  - Index foreign keys and filter predicates used by hot paths; verify RLS policies with negative tenant tests where RLS is enabled.
  - Bound list queries (`LIMIT`) and avoid `SELECT *` on wide tables in application paths.
- **Rust:**
  - Encode domain invariants in types/enums; return typed errors (`thiserror`/`anyhow` at boundaries) instead of `.unwrap()` in production paths.
  - Keep `unsafe` blocks isolated with a `// SAFETY:` invariant comment; eliminate shared mutable state before reaching for locks.

## 3. `CONSTRAINTS.md` (Only When Real Gates Exist)

Pair every standard with the exact runnable command that checks it. An `enforced` check command must fail (non-zero exit) when the standard is violated; a command that only prints a number is not enforcement. If a standard has no runnable failing check, mark **Status** as `unverified / judgement-only` — never present it as `enforced`. See [constraints-example.md](./constraints-example.md) for a filled-in example.

```md
# Project Constraints

Do not add lint/type suppressions, skip tests, weaken assertions, or lower thresholds to reach green.

| Standard | Reason | Check command | Status |
|---|---|---|---|
| <observable threshold or invariant> | <what breaks if lowered> | `<exact runnable command>` | `enforced` |
| <judgement-only standard without a check> | <what breaks if ignored> | `none (review only)` | `unverified / judgement-only` |
```

## 4. `DESIGN.md` (UI Repos Only)

Record only **verified facts** read from the repository (never invent fonts or colors):

```md
# Design Anchor

- **Product & primary user task:** <observed from routes/docs>
- **Visual surface / stack:** <framework, styling system, theme support>
- **Observed fonts & tokens:** <exact files/CSS variables found in repo>
- **Key routes / controls:** <primary screens and shared controls>
- **Non-negotiables:** <accessibility, contrast, keyboard/focus rules>
```

## 5. `docs/agents/tracker.md` (Optional — Only When Using a Tracker)

```md
# Issue & PR Tracker

- **Tracker:** <GitHub Issues | GitLab | Gitea | Linear | Local `.scratch/`>
- **Repo / Project:** `<owner/repo or URL>`
- **CLI / Tool:** `<gh | glab | tracker CLI | local markdown>`
- **Ticket rules:** <labels, branch naming, PR merge rule>
```

## Existing Agent Files

Keep everything by default. Propose a change only for the problem named here, and wait for approval.

| Found in the repository | Default action |
|---|---|
| Project-local skills, plugins, their config and lock files | Keep. Mention one only if its instructions contradict the project's own rules |
| Rules files for other tools | Keep. If one repeats `AGENTS.md`, offer to replace the repeated part with a pointer |
| The same rules in `CLAUDE.md` and `AGENTS.md` | Offer to merge unique rules into `AGENTS.md` and set `CLAUDE.md` to `@AGENTS.md` |
| `AGENTS.md` or `CLAUDE.md` that links to a shared file outside the repo | Leave the shared file alone and ask before replacing the link |
| Several files describing the same tracker setup | Offer to combine them into `docs/agents/tracker.md` |
| A pointer to a file that no longer exists | Offer to fix or remove the pointer |
| Project knowledge (standards, glossary, design rules, domain docs) | Migrate and keep. Rewrite only if the user asks |

## Git Tracking & Local-Only Exclusion

Always ask the user before assuming whether Hanster Blueprint files belong in Git history or stay local. Use `git rev-parse --git-path info/exclude` so rules work in both normal clones and Git worktrees.

### Option A — Shared with team (commit Blueprint, ignore scratch only)

```gitignore
# Hanster Suite (scratch artifacts)
.scratch/
.recast/
```

### Option B — Local only (`.git/info/exclude`, zero impact on team `.gitignore`)

Include only entries not already committed (`git ls-files`) plus lazy paths the user wants kept local:

```gitignore
# Hanster Suite (local-only blueprint & scratch)
AGENTS.md
CLAUDE.md
CODING_STANDARDS.md
CONSTRAINTS.md
DESIGN.md
GLOSSARY.md
docs/adr/
docs/agents/
.scratch/
.recast/
```

### Option C — Custom split

Keep team-agreed files tracked (for example `AGENTS.md` and `CONSTRAINTS.md`) and list only personal/local files (such as `docs/adr/`, `docs/agents/`, `.scratch/`, `.recast/`) under `.git/info/exclude` or `.gitignore` as approved.
