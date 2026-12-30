# Weakened Standards Diff Scan (Report Only)

Run this read-only check during `/setup-hanster` to surface silently lowered quality gates without modifying or reverting anything without user approval.

## 1. Resolve Base & Collect Diff

If inside a git repo with history:
1. Resolve the default branch via `git symbolic-ref --short refs/remotes/origin/HEAD` (falling back to `main` or `master`).
2. Compute `BASE=$(git merge-base HEAD <default-branch>)`. If there is no git history or no base can be resolved, report `not checked (no git history)` and stop.
3. Inspect `git diff "$BASE"` (covers branch, staged, and unstaged edits) AND scan every untracked file from `git ls-files --others --exclude-standard` (for example `git diff --no-index -- /dev/null <file>`).

## 2. Patterns to Flag

Report each finding with `file:line`:
- **Added lint/type suppressions:** `eslint-disable`, `@ts-ignore`, `@ts-expect-error`, `# noqa`, `# type: ignore`, `#[allow(...)]`, `biome-ignore`, and similar directives.
- **Newly skipped, focused, or deleted tests:** `.skip`, `xit`, `xdescribe`, `@pytest.mark.skip`, `t.Skip`, `#[ignore]`, removed test files/cases, or `.only`/`fit`/`fdescribe` (which prevent the rest of the suite from running).
- **Weakened assertions or thresholds:** reduced/removed assertions, updated or deleted snapshots, raised timeouts, added or increased retries, and lowered thresholds in `CONSTRAINTS.md` or tool configs (minimum moved down or maximum moved up; flag ambiguous direction for review).
- **CI config weakening:** removed steps/checks, `continue-on-error`, `allow_failure`, or skipped jobs.

## 3. Reporting Rule

- When a weakening is explained by an intended behavior change in the same diff (such as removing a test together with the feature it tested), record it as `explained` with the reason rather than a finding.
- Report in `/setup-hanster` close-out as: `<list with file:line>` (plus any `explained` items), `none found (base: <commit>)`, or `not checked (no git history)`. Never revert or fix findings without explicit user approval.
