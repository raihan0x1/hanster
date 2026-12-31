---
name: forge
description: Build features, vertical slices, or refactors using smallest-complete-change discipline, agreed-seam test-driven development (red-green slices), existing codebase reuse, and optional parallel worktrees for multi-slice specs.
---

# Forge

Answer in the user's language. Build the smallest complete change that solves the real requirement — reusing existing code first and proving each slice with observable tests.

Read [testing-discipline.md](./references/testing-discipline.md) when designing new tests or boundary mocks, and [execution-notes.md](./references/execution-notes.md) when weighing competing approaches or cleaning comments before review.

## 1. Ground before writing

1. Read the slice/spec (or task), `GLOSSARY.md`, `CONSTRAINTS.md`, and `CODING_STANDARDS.md` if present, then run a drift check before starting: compare the ticket's assumptions (files, functions, data shapes, callers) against the current code. If they have drifted, make a small plan update that keeps the agreed behavior and log it in `.scratch/<task>/decisions.md` (creating it if it does not exist yet, and keeping it append-only if it does), or return to `/compass` when the decision itself changes.
2. Check existing exports (from the session's codebase map or repo search) and read every file and caller your change touches.
3. Confirm the core **data shape** and **test seam(s)** before writing code (propose 1–2 high-leverage seams if left open).
4. **Sweep scope contract (renames, rebrands & migrations):** before editing, list every legacy term **and related alias** (product name, subtitle, prefix, old module label) plus every **non-code surface** (DB/CMS-backed docs, static screenshots/images, in-app release notes/changelogs, diagrams/code blocks). Confirm what is in scope vs. explicitly deferred in `.scratch/<task>/decisions.md` (ask once at the Stop Point if ambiguous) — never silently narrow a "full" or "total" request to one keyword and report full completion.
5. **Competing approaches (when unsettled):** if a small trial can separate multiple valid shapes, follow [execution-notes.md](./references/execution-notes.md#1-competing-approaches--optional-cross-model-judge) (3–6 scorable criteria, optional approved cross-model judge via [model-router.md](../ask-hanster/references/model-router.md), verdict logged in `.scratch/<task>/decisions.md`).

## 2. Smallest Complete Change Ladder

Stop at the first rung that fully solves the task:
1. **Delete or skip:** omit unrequested options, configs, or speculative wrappers; name skipped items in one line.
2. **Reuse in-repo:** call existing helpers, components, services, and shared primitives.
3. **Standard library / platform native:** prefer built-in runtime/browser/SQL features.
4. **Installed dependency:** reuse what is installed; avoid adding a package for a few lines.
5. **Clear one-liner:** use it when readable at a glance.
6. **Minimum complete code:** update every affected caller, test, and fixture.

Never cut trust-boundary validation, data-loss prevention, security, accessibility, or explicit requirements. Keep domain decisions with their owning type/module (Tell, Don't Ask) once a second caller repeats a rule. Route third-party SDKs (payments, auth, LLMs) through one boundary module. Mark deliberate deferrals: `shortcut: <limit>, <upgrade trigger>`.

## 3. Build in Vertical Red → Green Slices

For each behavioral slice (never write all tests up front and all code after):
1. **Red:** write one behavior-level test at the agreed seam asserting what a caller observes; run it and confirm it fails **for the right reason**.
2. **Green:** write the smallest code that passes, checking official docs or installed types for unfamiliar APIs.
3. **Verify incrementally:** run typecheck and targeted tests after each slice.
4. **Pragmatic escape:** for declarative glue, config, or trivial copy where unit tests would only test mocks, verify with a real runnable check instead.

Leave at least one focused behavior test for non-trivial logic (branches, parsers, money, auth, concurrency, data writes).

## 4. Multi-Slice Mode (Spec with Multiple Tickets)

- Work on one integration branch.
- Run independent unblocked slices in parallel using fresh subagents in isolated git worktrees (start every kickoff with `Read ../ask-hanster/references/worker.md before anything else.`, and verify worktree env/fixtures so tests do not silently skip).
- Merge each verified slice back into the integration branch to unlock dependents, then run one unified review. Pause and propose splitting if a slice balloons past ~400 non-generated lines.

## 5. Close Out

1. **Starter-prune & comment hygiene:** when pruning starter domains, also clean stale starter `README.md`, unused `.env.example` keys, and infra manifests. Strip narration/workaround comments and unexplained suppressions per [execution-notes.md](./references/execution-notes.md#2-pre-review-comment--suppression-hygiene).
2. Run full project lint, typecheck, test, and build checks and read their real output.
3. **Self-check changed paths:** unauthorized user access (lists, notifications, counts), concurrent racing writes (stock, quota, balance), switching records/projects while state is open, and empty/missing/very long input. Fix what breaks.
4. **Ticket deviations & close-out report:** for uncovered decisions, take the most reversible path and log it in `.scratch/<task>/decisions.md` (creating it if missing, append-only) as `ticket said X, did Y, why, how to revisit`; pause one-way or scope-altering calls at the Stop Point. Close with 1–2 concise lines stating what is `proven`, `unverified`, logged ticket deviations, and any `shortcut:` debt, followed by `Next: prove and verdict` (or `Next: /launch` if both passed).
