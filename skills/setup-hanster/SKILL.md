---
name: setup-hanster
description: Run once per repository to detect the tech stack, review existing agent files, and write a tailored Project Blueprint (AGENTS.md, CODING_STANDARDS.md, CONSTRAINTS.md, DESIGN.md for UI, tracker.md) after user approval.
disable-model-invocation: true
---

# Setup Hanster

Answer in the user's language. Run this skill **inside a project repository** to give agents one clear **Project Blueprint**, working with the agent files already there. It operates strictly on the repository (plus an external backup folder under `~/.hanster-backups/`) and leaves global laptop config untouched.

## 1. Inspect the repository silently first

Inspect repository facts directly before consulting the user:

- **Stack & runtime:** `package.json`, `tsconfig.json`, `pyproject.toml`, `Cargo.toml`, `go.mod`, `supabase/`, `prisma/`, `drizzle.config.*`, SQL migration dirs.
- **UI surface:** frontend routes, pages, components, stylesheets, or HTML entry points (determines whether `DESIGN.md` belongs here).
- **Commands & checks:** `scripts` in `package.json`, `Makefile`, `justfile`, CI workflows under `.github/workflows/`, linters/typecheckers/test runners.
- **Tracker & git host:** `git remote -v` (GitHub, GitLab, Gitea) and existing issue/PR templates.
- **Existing project docs:** `AGENTS.md`, `CLAUDE.md`, `GLOSSARY.md`, `CODING_STANDARDS.md`, `CONSTRAINTS.md`, `DESIGN.md`, `docs/adr/`, and any custom project domain notes under `docs/agents/`. Check whether `AGENTS.md` or `CLAUDE.md` is a symlink to a shared external folder (flag it clearly before proposing changes).
- **Other agent files:** rules files for other tools, project-local skills and plugins, and lock files. Note who uses each one and look for real problems only: duplicated rules (such as the same text in `CLAUDE.md` and `AGENTS.md`), instructions that contradict each other, and pointers to files that no longer exist.

## 2. Propose the Blueprint Plan (Stop Point)

Present one clear, grouped proposal for user approval:

1. **Detected stack, UI & verified commands** (language, framework, DB, UI yes/no, exact test/lint/typecheck/build commands found).
2. **Existing agent files:** list what you found and one action for each (see [Existing Agent Files](./references/blueprint-templates.md#existing-agent-files)).
   - **Keep by default.** Other skills, plugins, lock files and tool-specific rules belong to the user and their team. Not being part of Hanster is never a reason to remove them.
   - Propose a merge or removal only for a duplicate, a contradiction or a dead pointer, and name the exact conflict.
   - Say that anything the user approves for removal is first backed up outside the repo at `~/.hanster-backups/setup-hanster/<repo>/<timestamp>/`.
3. **Existing project knowledge vs fresh rewrite:**
   List genuine project-specific content found (`AGENTS.md` repo rules/commands, `CODING_STANDARDS.md`, `GLOSSARY.md`, `DESIGN.md`, custom domain docs) and ask explicitly: **Migrate & keep inside the Hanster Blueprint (default), or rewrite fresh from scratch?**
4. **Hanster Blueprint files to create or upgrade:**
   - **`AGENTS.md`** — concise repo map: purpose, stack, verified commands, navigation pointers, and repo-only rules (plus `CLAUDE.md` set to `@AGENTS.md` when Claude Code is used).
   - **`CODING_STANDARDS.md`** — review-time judgement standards tailored to the detected stack.
   - **`CONSTRAINTS.md`** — only when real quality gates exist (coverage, latency, security, pagination, bundle).
   - **`DESIGN.md`** — UI repos only; factual anchor for `recast` built from what the repo already uses.
   - **`docs/agents/tracker.md`** — only when tracking tickets (GitHub, GitLab, Gitea, Linear, or local `.scratch/`).
   - **`GLOSSARY.md` & `docs/adr/`** — keep if already populated; otherwise note they stay lazy until the first domain term or 3-gate ADR.
5. **Missing mechanical guardrails (report only):** 1–3 concrete lines if linting, typechecking, tests, or a live verify script is absent.

Ask the user to confirm ("all yes", or per-item overrides such as keeping or wiping specific items). Wait for explicit confirmation before modifying or removing any file.

**Empty or new folder:** when there are no project files or agent docs, nothing can be lost and the user's request is the approval. Write the smallest blueprint that fits, say what you assumed about the stack, and continue with the task they named.

## 3. Backup, clean, write & verify

1. **Back up outside the repo first:** Copy every approved file/folder scheduled for removal to `~/.hanster-backups/setup-hanster/<repo>/<timestamp>/` before deleting (keep `.bak` copies out of the repository).
2. **Apply approved cleanup:** Delete only the files and folders the user approved, and merge approved duplicates.
3. **Write the Hanster Blueprint:** Use [blueprint-templates.md](./references/blueprint-templates.md). Keep approved project-specific commands, domain docs, glossary terms, and design rules intact; leave out generic advice that is not specific to this repository.
4. **Verify:** Check that every relative link in `AGENTS.md` and `DESIGN.md` resolves to an existing file, and run one lightweight check on recorded commands (or mark `unverified` if prerequisites are missing).

## 4. Close out

Report:
- Backup path and exact files/folders removed (or "nothing removed"),
- Exact Hanster Blueprint files created or upgraded (with paths),
- Commands verified vs `unverified`,
- `Next: /ask-hanster <task>` for daily work, `/compass <idea>` for a new feature, `recast` for UI work, or `Done` if only onboarding this repo.
