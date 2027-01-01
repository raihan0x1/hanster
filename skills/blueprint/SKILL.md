---
name: blueprint
description: Design code architecture, deep module interfaces, core data shapes, competing design sketches, and throwaway logic prototypes before implementation. Use when new code crosses module boundaries, when a design is expensive to reverse, or when a state/logic question is better answered by running a sketch than debating. (For UI/UX design, use recast.)
---

# Blueprint

Answer in the user's language. Settle the **shape of the data and module boundaries** before writing production logic — for UI/UX design, use **`recast`** instead.

## 1. Ground in existing boundaries

Inspect `GLOSSARY.md`, `docs/adr/`, existing callers, and the module's current exports (via `xray` or direct reads) before proposing shapes. Design as if the requirement were foundational from day one instead of bolting compatibility layers onto a weak core.

## 2. Shape Before Logic (Data & Deep Modules)

1. **Name the core data shape first:** model exclusive states as one tagged union/enum instead of overlapping booleans; make illegal states unrepresentable; parse external data once at the system boundary and trust internal types inside pure business logic.
2. **Design deep modules & Tell, Don't Ask:** pack meaningful behavior behind a small, stable interface and keep domain decisions with the type or module that owns the data (e.g., `order.total()` or `orderTotal(order)` in `domain/order`) rather than letting callers pull raw fields and recompute the same rule. Measure depth by how much callers are simplified, not by lines of code, and keep concepts that change together close enough to read without jumping across files. Balance this with the **Deletion Test** — if deleting a proposed module or wrapper makes callers no harder to read, collapse it.
3. **Earn every seam (and isolate third-party SDKs):** wrap external third-party SDKs (payments, auth, LLMs) in one concrete boundary module so vendor imports do not scatter across features; split into a shared interface with one module per implementation once **2+ real implementations or providers** exist (for example, production adapter + test fake or multiple LLM/storage backends) instead of piling `if/else` branches into one file. A single-implementation interface is speculative indirection. By dependency type:
   - **In-process pure code:** call directly with zero seams.
   - **Local-substitutable (SQLite, temp dirs, local HTTP):** use directly behind simple helpers and test with real local instances.
   - **Remote but owned (internal APIs, queues, Postgres):** add a focused typed adapter only when live + fake/test adapters are needed.
   - **External third-party:** wrap at the outermost boundary with typed domain errors so vendor types never leak inward.
4. **Minimize reader load:** count hops between question and answer; collapse one-caller pass-through wrappers and shrink mutable shared state (separate writers by key/file before reaching for locks).
5. **Make operations idempotent:** derive each step from the current state rather than assuming a clean start; make leftovers from an earlier run recognizable as stale; write outputs to a temp file then rename into place; and ask at each step, "What happens if this runs twice or crashes at each point?"

## 3. Design-It-Twice (When Lock-In Is High)

Whenever a new module spans multiple callers, introduces shared state, or would be expensive to reverse, do not settle on the first sketch:
1. Produce **2–3 genuinely different designs** under contrasting constraints (for example: smallest possible interface vs. caller-ergonomics-first vs. explicit ports-and-adapters). For major boundaries, spawn fresh subagents in parallel (each kickoff starting with `Read ../ask-hanster/references/worker.md before anything else.`) so each explores independently.
2. Compare the sketches side-by-side on interface size, testability at the seam, failure modes, and deletion cost.
3. Give an opinionated recommendation (grafting the strongest ideas coherently under one mental model, not averaging weak compromises).
4. Write a concise interface outline (types, signatures, invariants — no full implementation yet). If implementation later keeps fighting the sketch with workarounds, scrap the sketch and redesign smaller.

## 4. Throwaway Logic Prototype (When Running Beats Debating)

If an open question about state transitions, rules, or edge cases cannot be settled cleanly on paper:
- Build a minimal **throwaway logic prototype** (a single zero-bundler HTML file in plain domain language or a small standalone script) with a **pure, liftable state/reducer module** completely decoupled from DOM/UI glue.
- For an HTML prototype, show a visible state inspector, free-play controls, and 2–3 guided edge-case walkthrough buttons.
- Keep the validated prototype as a primary source on a throwaway `prototype/<name>` branch (never merged directly into production), link it from the spec or issue, and port only the settled decision or pure logic module into real code via `forge`.

## Stop Point

Present the settled data shape, interface outline, rejected alternatives, and any 3-gate ADR candidate, then wait for confirmation. Once confirmed, end with `Next: /compass` (multi-slice spec/tickets) or `Next: forge` (direct build).
