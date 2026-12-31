# Review Rubric: Blast Radius, Smells & Multi-Model Teardown

## 1. Five-Rung Blast-Radius Proof Ladder

When a change looks small but touches shared state, interfaces, schemas, or dependencies, look **beyond grep** (re-exports, dynamic keys, DB/wire formats, teardown/timer order, pinned dependencies, 2–3 hops downstream) and label the proof honestly:

1. **Level 1 (Asserted):** claimed from memory without inspecting code — insufficient for `Ship`.
2. **Level 2 (`file:line`):** cited exact definition/caller lines read in this session.
3. **Level 3 (Traced path):** walked callers, data shape, and edge states end-to-end.
4. **Level 4 (Executed check):** ran a real test or minimal script proving the invariant holds.
5. **Level 5 (Live repro):** verified directly inside the running application or staging environment.

**Runtime dependency upgrades:** when a diff bumps auth, security, DB, or HTTP runtime dependencies, mocked unit tests top out at Level 3 — inspect upstream release notes or installed `dist` behavior for breaking defaults (new SSRF/CORS/strict checks or required env vars) and require Level 4–5 runtime proof or an explicit `Not checked:` warning.

## 2. Built-In Code Smell Baseline (Advisory; Repo `CODING_STANDARDS.md` Overrides)

Flag only when concrete readability, testability, or change-cost harm is visible:
- **Long Function / Mixed Jobs** — one function doing unrelated jobs (split by job, never by line count alone).
- **Large Module / Divergent Change** — one module edited for multiple unrelated reasons.
- **Shotgun Surgery** — one conceptual change forcing edits across many scattered files.
- **Feature Envy** — a caller pulling another type or module's raw fields to recompute a domain decision instead of telling the data owner (*Tell, Don't Ask*), especially once 2+ callers repeat the rule.
- **Data Clumps / Primitive Obsession** — repeated raw parameter groups or unbranded primitives/booleans where one typed domain value belongs.
- **Repeated Switches / Provider Pileup** — the same variant switch duplicated across files, or 2+ real providers/implementations piled into one growing `if/else` file instead of a shared contract with one module per implementation.
- **Speculative Generality** — unused options, single-implementation abstractions, or pass-through wrappers failing the deletion test.
- **Swallowed / Silent Errors** — empty catch blocks or fallback defaults hiding real failures.

## 3. Re-Review Anti-Amnesia & Multi-Model Rules

- **Re-reviewing a branch/PR:** assign stable finding IDs (`R1`, `R2`...). On follow-up rounds, re-verify every prior open finding in the actual code (a resolved PR thread alone is not proof) and do not re-litigate items already marked accepted/intended unless new concrete evidence appears.
- **Multi-model teardown:** give each independent reviewer the same diff scope and 1-paragraph goal without the parent's bias. Findings raised independently by 2+ models receive top priority; still verify every finding against live code/execution before keeping it, and print a short `Dropped (N)` summary stating why dismissed items were filtered out.

## 4. Residual & Asset-Parity Audit (Renames, Rebrands & Migrations)

When a diff renames, rebrands, or migrates a product, domain, or identifier, inspect **outside the diff** before calling `Ship.`:

1. **Legacy terms & aliases:** search repo-wide for the old name **and** sibling legacy aliases (old product/module labels, subtitles, prefixes) across UI copy, user-facing in-app release notes/What's New data, diagrams/code blocks, and sync/seed scripts. Flag unreplaced hits not explicitly recorded as out-of-scope or immutable historical archives.
2. **Copy/caption vs. static-media parity:** if the diff updates image captions, alt text, branding chrome, or doc pages referencing static screenshots/images (`public/`, `docs/`, `assets/`), verify those image files were actually refreshed in the diff (or inspect them visually). Updated captions or brand copy pointing at unchanged old-brand screenshots is a concrete finding.
3. **Replacement-map & AST completeness:** inspect string-replacement or migration maps for self-preserving outputs (e.g., mapping `Legacy X` → `New Legacy` while leaving standalone `Legacy` untouched), case-sensitivity gaps, or skipped AST/rich-text node types (code blocks, callout titles, diagram labels, metadata columns).
