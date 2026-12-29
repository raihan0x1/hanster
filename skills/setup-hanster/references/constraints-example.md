# Project Constraints (Example — TypeScript Web App)

Example `CONSTRAINTS.md` for a small TypeScript web app (`acme-notes`). Do not add lint/type suppressions, skip or focus tests, weaken assertions, or lower thresholds to reach green. Every `enforced` check command exits non-zero when the standard is violated.

| Standard | Reason | Check command | Status |
|---|---|---|---|
| Line coverage >= 80% on `src/core/` | Prevents silent regressions in sync and parsing logic | `pnpm test -- --coverage` (enforced by `coverage.thresholds.lines: 80` in `vitest.config.ts`; exits non-zero below 80%) | `enforced` |
| Main client bundle <= 150 KB gzipped | Keeps initial page load under 1.5s on mid-tier mobile | `pnpm run check:size` (runs `size-limit` against `.size-limit.json`; exits non-zero above 150 KB) | `enforced` |
| Zero TypeScript errors and zero lint errors | Catches contract drift and unsafe casts before merge | `pnpm typecheck && pnpm lint` (exits non-zero on any TS or lint error) | `enforced` |
| Primary routes pass automated axe accessibility checks | Prevents keyboard traps and contrast regressions | `pnpm test:e2e -- --grep @a11y` (exits non-zero on any axe violation) | `enforced` |
| API error responses stay plain and actionable for end users | Raw stack traces or codes confuse users and leak internals | `none (review only)` | `unverified / judgement-only` |
| No new runtime dependency without justifying bundle and maintenance cost | Keeps install footprint and upgrade risk low | `none (review only)` | `unverified / judgement-only` |

## Weakening check

Run against the branch base and scan the content of every untracked file before claiming green:

```sh
DEFAULT_BRANCH=$(git symbolic-ref --short refs/remotes/origin/HEAD 2>/dev/null || echo main)
BASE=$(git merge-base HEAD "$DEFAULT_BRANCH")
git diff "$BASE"
git ls-files --others --exclude-standard | while IFS= read -r f; do git diff --no-index -- /dev/null "$f"; done
```

Scan added lines (including untracked files) for new suppressions (`eslint-disable`, `@ts-ignore`, `@ts-expect-error`, `biome-ignore`), skipped tests (`.skip`, `xit`, `xdescribe`), and focused tests (`.only`, `fit`, `fdescribe`, which stop the rest of the suite from running). Scan removed lines in test files for deleted tests or assertions, and check diffs in `CONSTRAINTS.md` or tool configs (`vitest.config.ts`, `.size-limit.json`, `package.json`) for lowered thresholds (minimums moved down or maximums moved up; report unclear changes for review). Report findings with `file:line`; do not revert without approval. If no base can be resolved, report `not checked`.
