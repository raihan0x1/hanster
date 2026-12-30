---
name: forge
description: Build features, vertical slices, or refactors using smallest-complete-change discipline, agreed-seam test-driven development (red-green slices), existing codebase reuse, and optional parallel worktrees for multi-slice specs.
---

# Forge

Answer in the user's language. Build the smallest complete change that solves the real requirement — reusing existing code first and proving each slice with observable tests.

Read [testing-discipline.md](./references/testing-discipline.md) when designing new tests or boundary mocks.

## 1. Ground before writing

1. Read the slice/spec (or task), `GLOSSARY.md`, `CONSTRAINTS.md`, and `CODING_STANDARDS.md` if present, then run a drift check before starting: compare the ticket's assumptions (files, functions, data shapes, callers) against the current code. If they have drifted, make a small plan update that keeps the agreed behavior and log it in `.scratch/<task>/decisions.md` (creating it if it does not exist yet, and keeping it append-only if it does), or return to `/compass` when the decision itself changes.
2. Check existing exports (from the session's codebase map when one was provided, otherwise by searching the repo) and read every file and caller your change will touch.
3. Confirm the core **data shape** and **test seam(s)** before writing implementation code. If a non-trivial spec left seams open, propose 1–2 high-leverage seams (naming what each catches and misses) before writing the first test.
4. If more than one approach could solve the same problem and a small trial can tell them apart, make those attempts, then keep the best or combine their strongest parts. Before trying, write three to six criteria you can score. Only when the quota for an extra model is approved, choose the winner through a reviewer on a different model that took no part in the attempts (pick the judge model via [model-router.md](../ask-hanster/references/model-router.md)); the judge scores each attempt against each criterion from only the criteria and candidate diffs/results — never the authors' self-scores — and can pick a different winner or recommend combining parts. Otherwise score each attempt against each criterion yourself and note `same-model judge` in the decision note. Record the judge's verdict (or `same-model judge` note) in `.scratch/<task>/decisions.md`, creating it if missing and keeping it append-only. Skip this when one approach is already settled.

## 2. Apply the Smallest Complete Change Ladder

Stop at the first rung that fully solves the task:
1. **Delete or skip:** omit unrequested options, configs, or speculative wrappers; name skipped items in one line.
2. **Reuse in-repo:** call existing helpers, components, services, and shared primitives.
3. **Standard library / platform native:** prefer built-in runtime/browser/SQL features over hand-rolled utilities.
4. **Installed dependency:** reuse what is already installed; avoid adding a new package for a few lines.
5. **Clear one-liner:** use it when readable at a glance.
6. **Minimum complete code:** update every affected caller, test, and fixture.

Keep trust-boundary validation, data-loss prevention, security, accessibility, and explicit user requirements intact. Keep domain decisions with the data's owning type or module (Tell, Don't Ask): once a second caller inspects the same raw fields to compute a business rule, pull that rule into the owner so callers tell it what they need. Route external third-party SDKs (payments, auth, LLMs) through one boundary module instead of importing them across multiple features. Mark deliberate deferrals with one line: `shortcut: <limit>, <upgrade trigger>`.

## 3. Build in Vertical Red → Green Slices

For each behavioral slice (avoid writing all tests up front and all code after):
1. **Red:** write one behavior-level test at the agreed seam asserting what a caller observes. Run it and confirm it fails **for the right reason** (missing behavior, not a syntax/setup crash).
2. **Green:** write the smallest code that passes that test, checking official docs or installed types when calling unfamiliar APIs.
3. **Verify incrementally:** run typecheck and the targeted test file after each slice.
4. **Pragmatic escape:** for purely declarative glue, config, or trivial copy changes where a unit test would only test mocks, skip a bad test and verify with a real runnable check instead.

When touching non-trivial logic (branches, parsers, money, auth, concurrency, data writes), leave at least one focused behavior test that fails when the behavior breaks and survives internal refactors.

## 4. Multi-Slice Mode (Spec with Multiple Tickets)

When implementing a multi-ticket `/compass` slice graph:
- Work on one integration branch.
- Run independent unblocked slices in parallel using fresh subagents in isolated git worktrees (verify worktree env/fixtures first so tests do not silently skip).
- Merge each verified slice back into the integration branch, unlocking dependent slices, and run one unified review at the end.
- If a single slice balloons past ~400 non-generated lines, pause and propose splitting it before pushing.

## 5. Close Out

1. **Starter-prune checklist (when building from a starter template):** dead-code scanners (`vulture`, `knip`) only check source code — when pruning dead starter domains, also prune or update stale starter `README.md` files, unused `.env.example` keys, and `docker-compose.yml` / infra manifests so docs and config match the real app.
2. Run the project's full lint, typecheck, test, and build checks (where defined) and read the actual output.
3. **Self-check before review** for the paths you changed: a user without access (including lists, notifications and counts), two concurrent requests racing on the same guarded write (stock, quota, balance), switching to another record or project while state is open, and empty, missing or very long input. Fix what breaks.
4. Hand off to `prove` (real-artifact verification) and `verdict` (independent review) before shipping; keep UI craft and browser visual QA under `recast`.
5. **Ticket deviations & close-out report:** when implementation hits a decision not covered by the ticket, take the most easily reversible path and record it in `.scratch/<task>/decisions.md` (creating it if it does not exist yet, and keeping it append-only if it does — do not introduce a separate deviations file) as `ticket said X, did Y, why, how to revisit`; one-way calls or anything that alters scope still pause at the Stop Point. End with 1–2 concise lines stating what was verified (`proven`), what was skipped or `unverified`, any ticket deviations logged, and any known risk or `shortcut:` introduced, followed by `Next: prove and verdict` (or `Next: /launch` if both already passed).
