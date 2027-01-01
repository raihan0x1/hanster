---
name: setup-hanster
description: Run once per repository to detect the tech stack, review existing agent files, choose git tracking (commit vs local-only ignore), and write a tailored Project Blueprint after user approval.
disable-model-invocation: true
---

# Setup Hanster

Answer in the user's language. Run this skill **inside a project repository** to build one clear **Project Blueprint** alongside existing agent files. Operates strictly on the repository (plus external backups under `~/.hanster-backups/`) and leaves global laptop config untouched.

## 1. Inspect the Repository Silently First

Check repository facts directly before consulting the user:
- **Stack & runtime:** `package.json`, `tsconfig.json`, `pyproject.toml`, `Cargo.toml`, `go.mod`, `supabase/`, `prisma/`, `drizzle.config.*`, SQL migration dirs.
- **UI surface:** frontend routes, pages, components, stylesheets, or HTML entry points (determines whether `DESIGN.md` applies).
- **Commands & checks:** `scripts` in `package.json`, `Makefile`, `justfile`, `.github/workflows/`, linters/typecheckers/tests.
- **Tracker & git host:** `git remote -v`, issue/PR templates, `.gitignore`, and `.git/info/exclude`.
- **Existing project docs:** `AGENTS.md`, `CLAUDE.md`, `GLOSSARY.md`, `CODING_STANDARDS.md`, `CONSTRAINTS.md`, `DESIGN.md`, `docs/adr/`, `docs/agents/`. Check Git tracking (`git ls-files`) and flag symlinks to external folders before proposing edits.
- **Other agent files:** tool-specific rules, project-local skills/plugins, lock files. Note owners and flag only real conflicts: duplicated rules, contradictions, or dead file pointers.
- **Weakened standards (report only):** run the read-only scan in [weakened-standards.md](./references/weakened-standards.md) and include its results in close-out (never revert or fix without approval).

## 2. Propose the Blueprint Plan (Stop Point)

Present one grouped proposal for user approval:

1. **Detected stack, UI & verified commands** (language, framework, DB, UI yes/no, exact test/lint/typecheck/build commands).
2. **Existing agent files (`keep`, `merge`, or `delete` per file):**
   - **Keep by default.** Other skills, plugins, lock files, and tool-specific rules belong to the user and team. Not being part of Hanster is never a reason to remove them.
   - Propose merge/delete only for duplicates, contradictions, or dead pointers, naming the exact conflict.
   - Confirm approved removals are backed up first at `~/.hanster-backups/setup-hanster/<repo>/<timestamp>/`.
3. **Hanster Blueprint files (`create`, `migrate & keep`, `rewrite fresh`, or `skip`):**
   - **`AGENTS.md`** — concise repo map: purpose, stack, verified commands, navigation pointers, repo-only rules (`CLAUDE.md` → `@AGENTS.md` when Claude Code is used).
   - **`CODING_STANDARDS.md`** — review-time judgement standards tailored to the stack.
   - **`CONSTRAINTS.md`** — only when real quality gates exist; pair each standard with its runnable failing check command, or mark `unverified / judgement-only`.
   - **`DESIGN.md`** — UI repos only, grounded strictly in observed repo facts.
   - **`docs/agents/tracker.md`** — only when tracking tickets (GitHub, GitLab, Gitea, Linear, or `.scratch/`).
   - **`GLOSSARY.md` & `docs/adr/`** — keep if populated; otherwise stay lazy until first term or 3-gate ADR.
4. **Git tracking & ignore strategy (required in git repos):** recommend a default (personal vs shared team repo):
   - **Option A — Commit & push:** track Blueprint files in Git; ignore only `.scratch/` and `.recast/`.
   - **Option B — Local only via `.git/info/exclude`:** keep Blueprint files (including lazy `GLOSSARY.md`, `docs/adr/`, `docs/agents/`, Hanster-created `CLAUDE.md`) plus `.scratch/` and `.recast/` local so team `.gitignore` & `git status` stay clean.
   - **Option C — Custom split / `.gitignore`:** per-file tracked vs ignored choice.
   - Always ignore `.scratch/` and `.recast/`. If a local-only file is already committed (`git ls-files`), warn that ignore rules do not untrack committed files and ask before running `git rm --cached`.
5. **Missing mechanical guardrails (report only):** 1–3 concrete lines if lint, typecheck, tests, or a live verify script is absent.

Wait for explicit confirmation before modifying, excluding, or removing files.

**Empty or new folder:** when there are no project files or agent docs, nothing can be lost and the user's request is the approval. Write the smallest blueprint that fits, ignore `.scratch/` and `.recast/` if git is initialized, state stack assumptions, and continue with the requested task. Take the product purpose from the user's words or repo files; if it comes only from agent memory, ask before writing it. Without an answer, write `Purpose: not decided yet` and add no rules based on the guess.

## 3. Backup, Apply & Verify

1. Copy approved removals to `~/.hanster-backups/setup-hanster/<repo>/<timestamp>/` before deleting.
2. Apply approved cleanups/merges and write Blueprint files from [blueprint-templates.md](./references/blueprint-templates.md) (in `CONSTRAINTS.md`, pair each standard with its runnable check or mark `unverified / judgement-only`, never `enforced`).
3. Idempotently append a `# Hanster Suite` block to `.git/info/exclude` (via `git rev-parse --git-path info/exclude`) or `.gitignore` as approved, using the matching [ignore block](./references/blueprint-templates.md#git-tracking--local-only-exclusion).
4. Verify all relative links in `AGENTS.md` and `DESIGN.md` resolve, run `git status --short`, and smoke-check one recorded command (or label `unverified`).

## 4. Close Out

Report: backup path & removed files, Blueprint files created/upgraded, Git tracking applied, commands verified vs `unverified`, Weakened standards result, and `Next: /ask-hanster <task>`, `/compass <idea>`, `recast`, or `Done`.
