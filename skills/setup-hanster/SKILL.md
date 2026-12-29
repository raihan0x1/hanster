---
name: setup-hanster
description: Run once per repository to detect the tech stack, review existing agent files, choose git tracking (commit vs local-only ignore), and write a tailored Project Blueprint after user approval.
disable-model-invocation: true
---

# Setup Hanster

Answer in the user's language. Run this skill **inside a project repository** to give agents one clear **Project Blueprint**, working with the agent files already there. It operates strictly on the repository (plus an external backup folder under `~/.hanster-backups/`) and leaves global laptop config untouched.

## 1. Inspect the repository silently first

Inspect repository facts directly before consulting the user:

- **Stack & runtime:** `package.json`, `tsconfig.json`, `pyproject.toml`, `Cargo.toml`, `go.mod`, `supabase/`, `prisma/`, `drizzle.config.*`, SQL migration dirs.
- **UI surface:** frontend routes, pages, components, stylesheets, or HTML entry points (determines whether `DESIGN.md` belongs here).
- **Commands & checks:** `scripts` in `package.json`, `Makefile`, `justfile`, CI workflows under `.github/workflows/`, linters/typecheckers/test runners.
- **Tracker & git host:** `git remote -v` (GitHub, GitLab, Gitea), existing issue/PR templates, `.gitignore`, and `.git/info/exclude` (when inside a git repo).
- **Existing project docs:** `AGENTS.md`, `CLAUDE.md`, `GLOSSARY.md`, `CODING_STANDARDS.md`, `CONSTRAINTS.md`, `DESIGN.md`, `docs/adr/`, and any custom project domain notes under `docs/agents/`. Check which ones are already tracked by Git (`git ls-files`) and whether `AGENTS.md` or `CLAUDE.md` is a symlink to a shared external folder (flag it clearly before proposing changes).
- **Other agent files:** rules files for other tools, project-local skills and plugins, and lock files. Note who uses each one and look for real problems only: duplicated rules (such as the same text in `CLAUDE.md` and `AGENTS.md`), instructions that contradict each other, and pointers to files that no longer exist.
- **Weakened standards (report only):** if inside a git repo with history, resolve the default branch via `git symbolic-ref --short refs/remotes/origin/HEAD` (falling back to `main` or `master`) and compute `git merge-base HEAD <default-branch>`. If there is no git history or no base can be found, report `not checked`. Otherwise inspect `git diff <base>` (covers branch, staged, and unstaged changes) and read/scan the content of each untracked file from `git ls-files --others --exclude-standard` (e.g. `git diff --no-index -- /dev/null <file>`) for:
  - Added lint/type suppressions (`eslint-disable`, `@ts-ignore`, `@ts-expect-error`, `# noqa`, `# type: ignore`, `#[allow(...)]`, `biome-ignore`, etc.).
  - Newly skipped, focused, or deleted tests (`.skip`, `xit`, `xdescribe`, `@pytest.mark.skip`, `t.Skip`, `#[ignore]`, removed test files/cases, or `.only`/`fit`/`fdescribe` which stop the rest of the suite from running).
  - Reduced or removed assertions in test files, snapshot changes (updated or deleted snapshots), raised timeouts, added or increased retries, and lowered thresholds in `CONSTRAINTS.md` or tool configs (a minimum moved down or a maximum moved up; if the direction is unclear, report it for review rather than ignoring it).
  - CI config weakening (e.g. steps removed, `continue-on-error`, `allow_failure`, skipped jobs).
  Record findings with `file:line` for the closing report; when a weakening is explained by an intended behavior change in the same diff (e.g. a test removed together with the feature it tested), record it as `explained` with the reason rather than a finding. Never revert or fix them without approval.

## 2. Propose the Blueprint Plan (Stop Point)

Present one clear, grouped proposal for user approval:

1. **Detected stack, UI & verified commands** (language, framework, DB, UI yes/no, exact test/lint/typecheck/build commands found).
2. **Existing agent files (per-file action: `keep`, `merge`, or `delete`):** list what you found and one concrete action for each (see [Existing Agent Files](./references/blueprint-templates.md#existing-agent-files)).
   - **Keep by default.** Other skills, plugins, lock files and tool-specific rules belong to the user and their team. Not being part of Hanster is never a reason to remove them.
   - Propose a merge or deletion only for a duplicate, a contradiction or a dead pointer, and name the exact conflict.
   - State explicitly that anything approved for removal is first backed up outside the repo at `~/.hanster-backups/setup-hanster/<repo>/<timestamp>/`.
3. **Hanster Blueprint files (per-file action: `create`, `migrate & keep`, `rewrite fresh`, or `skip`):**
   List genuine project-specific content found and propose one explicit action for each candidate file:
   - **`AGENTS.md`** — concise repo map: purpose, stack, verified commands, navigation pointers, and repo-only rules (plus `CLAUDE.md` set to `@AGENTS.md` when Claude Code is used).
   - **`CODING_STANDARDS.md`** — review-time judgement standards tailored to the detected stack.
   - **`CONSTRAINTS.md`** — only when real quality gates exist (coverage, latency, security, pagination, bundle); pair each standard with its exact runnable check command, or mark it `unverified / judgement-only`.
   - **`DESIGN.md`** — UI repos only; factual anchor for `recast` built from what the repo already uses.
   - **`docs/agents/tracker.md`** — only when tracking tickets (GitHub, GitLab, Gitea, Linear, or local `.scratch/`).
   - **`GLOSSARY.md` & `docs/adr/`** — keep if already populated; otherwise note they stay lazy until the first domain term or 3-gate ADR.
4. **Git tracking & ignore strategy (required choice in git repos):**
   Ask explicitly how the Blueprint files should be handled in Git, with a recommended default based on whether this looks like a personal repo vs a shared/client team repo:
   - **Option A — Commit & push (shared with team):** track Blueprint files in Git; exclude only temporary scratch folders (`.scratch/`, `.recast/`).
   - **Option B — Local only via `.git/info/exclude` (keeps team `.gitignore` & `git status` clean):** add created/local Blueprint files (including lazy `GLOSSARY.md`, `docs/adr/`, `docs/agents/`, and any Hanster-created `CLAUDE.md`) plus `.scratch/` and `.recast/` to `.git/info/exclude` so nothing leaks into team commits or PRs.
   - **Option C — Custom split / `.gitignore`:** pick per-file which files are committed vs ignored (via `.gitignore` or `.git/info/exclude`).
   - Always exclude `.scratch/` and `.recast/` unless already covered. If a file the user wants local-only is already committed (`git ls-files`), warn explicitly that ignore rules alone do not untrack committed files and ask before running `git rm --cached`.
5. **Missing mechanical guardrails (report only):** 1–3 concrete lines if linting, typechecking, tests, or a live verify script is absent.

Ask the user to confirm ("all yes", or per-item overrides such as keeping, skipping, or wiping specific files, plus their Git tracking choice A/B/C). Wait for explicit confirmation before modifying, excluding, or removing any file.

**Empty or new folder:** when there are no project files or agent docs, nothing can be lost and the user's request is the approval. Write the smallest blueprint that fits, ignore `.scratch/` and `.recast/` if git is initialized, say what you assumed about the stack, and continue with the task they named.

## 3. Backup, clean, write, wire git ignores & verify

1. **Back up outside the repo first:** Copy every approved file/folder scheduled for removal to `~/.hanster-backups/setup-hanster/<repo>/<timestamp>/` before deleting (keep `.bak` copies out of the repository).
2. **Apply approved cleanup:** Delete only the files and folders the user approved, and merge approved duplicates.
3. **Write the Hanster Blueprint:** Use [blueprint-templates.md](./references/blueprint-templates.md). Keep approved project-specific commands, domain docs, glossary terms, and design rules intact; leave out generic advice that is not specific to this repository. In `CONSTRAINTS.md`, write every standard together with the exact runnable command that checks it; mark any standard without a runnable check as `unverified / judgement-only`, never `enforced`.
4. **Apply approved Git tracking / ignore rules:** Idempotently append a `# Hanster Suite` block to `.git/info/exclude` (resolved via `git rev-parse --git-path info/exclude` so worktrees work too) or `.gitignore` as approved — never duplicate existing entries.
5. **Verify:** Check that every relative link in `AGENTS.md` and `DESIGN.md` resolves to an existing file, run `git status --short` to confirm local-only files do not show up as untracked, and run one lightweight check on recorded commands (or mark `unverified` if prerequisites are missing).

## 4. Close out

Report:
- Backup path and exact files/folders removed (or "nothing removed"),
- Exact Hanster Blueprint files created or upgraded (with paths),
- Git tracking applied (which files stay tracked vs excluded in `.git/info/exclude` or `.gitignore`),
- Commands verified vs `unverified`,
- Weakened standards: `<list with file:line>` (plus any `explained` items with reasons), `none found (base: <commit>)`, or `not checked (no git history)` (report only; never revert or fix without approval),
- `Next: /ask-hanster <task>` for daily work, `/compass <idea>` for a new feature, `recast` for UI work, or `Done` if only onboarding this repo.
