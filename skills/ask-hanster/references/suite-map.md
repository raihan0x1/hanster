# Hanster Suite Map (6 Stages + Anytime — 16 / 16 Shipped)

All 16 skills use unique one-word names (except `ask-hanster` and `setup-hanster`) to prevent collisions across Claude Code, Codex, Antigravity, and OpenCode.

- **Orchestrator** (`disable-model-invocation: true`, `allow_implicit_invocation: false`): zero standing context cost until typed. May call **Worker** skills; never calls another **Orchestrator**.
- **Worker** (model-invoked): deep single-job discipline, usable directly or invoked by an **Orchestrator**.

## Anytime (3 Orchestrators)

| Skill | Tier | Status | Core job |
|---|---|---|---|
| `/ask-hanster` | Orchestrator | Shipped | Front-desk mentor, workflow runner, mixed-task splitter, external skill evaluator |
| `/setup-hanster` | Orchestrator | Shipped | Per-project stack detector, existing agent-file review, and **Project Blueprint** writer |
| `/dojo` | Orchestrator | Shipped | Read-only adaptive mastery coaching: diagnostics, worked-example fading, Socratic drills, devil's advocate, spaced retrieval |

## 6 Lifecycle Stages (6 Orchestrators + 7 Workers)

| Stage | Skill | Tier | Status | Core job |
|---|---|---|---|---|
| **1. Plan** | `xray` | Worker | Shipped | Trace live code mechanics, git/PR history (`why`), primary-source research, progressive diagrams |
| **1. Plan** | `/compass` | Orchestrator | Shipped | Reframe vague ideas, judge unproven ones (kill / maybe / go), run frontier decision interviews, update `GLOSSARY.md` & ADRs, and cut seam-first specs & vertical slices |
| **2. Design** | `blueprint` | Worker | Shipped | Deep module shape, data types first, competing designs, throwaway logic prototypes |
| **2. Design** | `/canvas` | Orchestrator | Shipped | Map screens, states and flows from code in any stack, prove buttons by clicking, plan flows on an offline board and build them once approved |
| **2. Design** | `recast` | Worker | Shipped | Web UI/UX audit & craft across 3 surfaces (6 landing styles, app pilots, docs), offline HTML prototypes, browser QA |
| **2. Design** | `/emblem` | Orchestrator | Shipped | Static brand & repo visual assets: logos, emblems, Light/Dark README banners (`1600x400`), OG cards (`1280x640`), avatars, and 4-gate visual QA |
| **3. Build** | `forge` | Worker | Shipped | Vertical-slice implementation, agreed-seam TDD, smallest-complete-change ladder, parallel worktrees |
| **3. Build** | `repro` | Worker | Shipped | Red-loop-first debugging, attack-the-premise after 2 failed fixes, benchmarked performance work |
| **4. Test** | `prove` | Worker | Shipped | Live-app evidence, mutation/test-gap checks, project-local `verify-<app>` harness generator |
| **4. Test** | `verdict` | Worker | Shipped | Unbiased 6-dimension + spec review, proof-backed blast radius, PR security checks |
| **5. Deploy** | `/launch` | Orchestrator | Shipped | Visual evidence PRs, review-loop babysitting, human-step bash wizards, rollout & rollback plans |
| **6. Maintain** | `/checkup` | Orchestrator | Shipped | Whole-repo health audit, architecture deepening report, `shortcut:` debt ledger, observability & issue intake |
| **6. Maintain** | `/evolve` | Orchestrator | Shipped | Turn recurring mistakes into structural gates (architecture → types/lint/hooks → tests → standards), prune dead prose, or draft/update a personal `<handle>-mode` working-style skill |

## Non-Skill Guardrails & Stack Guides (Layer 3)

Global rules, the codebase map and hooks live in the Hanster repository. They are present only with a plugin or local install, not with a standalone skills-only install.

| Guardrail | Location | Job |
|---|---|---|
| Global standing rules | `rules/AGENTS.md` | Smallest-complete-change ladder, `shortcut:` debt, core engineering principles, Stop Points & Unattended / AFK Runs |
| Project Blueprint | Created per repo by `/setup-hanster` | `AGENTS.md`, `CODING_STANDARDS.md`, `CONSTRAINTS.md`, `DESIGN.md` (UI), `docs/agents/tracker.md`, lazy `GLOSSARY.md` & `docs/adr/` |
| Codebase Map | `scripts/codebase-map.mjs` | Zero-dependency `<2KB` export/symbol map so agents reuse existing helpers first |
| Security Guard Hooks | `hooks/guard-*.mjs` | Deterministic guards: hard `deny` on secrets & catastrophic deletes; interactive `ask` on Claude Code only (`deny` on Antigravity, Codex, and OpenCode) for outside deletes, main/force pushes, WSL sparse/`.wslconfig`/disk formatting, and headless agent CLI runs (`guard-headless-agents.mjs`, fail-closed on malformed input; unreadable scripts stop only when an agent run is visible) |
| Headless Batch Runner | `scripts/headless-batch.mjs` | Approved sequential Claude batch runner (`plan` / `run`, requires `--approved` in non-TTY runs) enforcing hard session, cost, and per-session timeout caps |
| Stack Guides (on-demand) | [typescript-react](./stack-guides/typescript-react.md), [python](./stack-guides/python.md), [postgres-supabase](./stack-guides/postgres-supabase.md), [rust](./stack-guides/rust.md) | Concise stack references loaded only when working on that stack (zero extra items in global skill menu) |
