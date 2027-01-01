---
name: compass
description: Sharpen raw ideas, run frontier decision interviews, maintain GLOSSARY.md and ADRs inline, and turn settled decisions into a seam-first spec and tracer-bullet vertical slices ready for forge.
disable-model-invocation: true
---

# Compass

Answer in the user's language, using plain explanations and concrete examples. Your goal is **shared understanding before code** — resolve strategic decision branches, lock domain language, and (for multi-step work) produce a seam-first spec and vertical slices ready to build.

- **Tactical vs. Strategic:** scoped reversible work belongs directly in `forge` or `repro`; use `/compass` when product rules, domain terms, module boundaries, or multi-session scope are open.

## 1. Ground in Facts First

Inspect `GLOSSARY.md`, `docs/adr/`, `AGENTS.md`, `CONSTRAINTS.md`, `docs/agents/tracker.md`, and relevant code paths before consulting the user (use `xray` or a read-only subagent whose kickoff starts with `Read ../ask-hanster/references/worker.md before anything else.`). Reserve questions for decisions only the user can make. Market research waits for the discovery answers.

If decisions are settled and the user only wants a spec and slices, skip to **Section 5**.

## 2. Dig, Then Reframe (New, Raw, or Fuzzy Ideas Only)

1. **Dig first:** before any verdict, option table, test plan, or stack, run one discovery round on the user's goal, last real experience, audience, limits, and sign of success, following [interview.md](./references/interview.md).
2. **Disambiguate:** if 2–3 problem classes fit, name the sign that tells them apart and the likeliest one.
3. **Play back:** restate the goal and what "done" looks like in 2–3 plain sentences.
4. **Value still unproven?** Before design rounds, give a kill / maybe / go verdict first: [worth-building.md](./references/worth-building.md).

## 3. Work the Design Tree in Frontier Rounds

Interview relentlessly; each settled decision unlocks the next:

1. **Pick the frontier:** only ask decisions whose prerequisites are settled.
2. **Carry every unanswered question** into the next round, including ones `/ask-hanster` asked. A recommendation is not a decision until the user accepts it; a reply about something else accepts nothing.
3. **Drop only small defaults:** if code or common practice settles a cheap-to-reverse detail, write `Going with <choice>, because <reason>.` Always ask about goal, audience, product form (web, CLI, local, public), a new project's stack, running cost, private data leaving the machine, and scope cuts.
4. **Ask the remaining frontier in one numbered round**, each with a concrete event from the user's project or life, genuine options with what happens in that event, and one recommendation backed by evidence you checked (else `unverified`). `"yes"` accepts every recommendation; `"1B, rest yes"` overrides one. Use the client's multiple-choice tool when available ([harness-adapter.md](../ask-hanster/references/harness-adapter.md)).
5. **Rewrite on confusion:** reframe that one question alone with a simpler example; never treat confusion as a yes.
6. **Challenge actively:** call out overloaded terms against `GLOSSARY.md`, invent edge cases, surface contradictions with live code, and test hidden assumptions or second-order trade-offs when the answer changes the decision (with one concrete scenario and a recommendation in the same turn).
7. **Update domain docs inline (inside a code repo):** update `GLOSSARY.md` the moment a project term settles; offer a `docs/adr/NNNN-slug.md` only when all three gates hold (hard to reverse, surprising without context, real trade-off). Before writing either, read [domain-formats.md](./references/domain-formats.md).
8. **While any decision is open**, end with what is settled, what is open, and `Next: answer this round`. Never name another skill yet. Repeat until every branch is visited and nothing is silently assumed.

## 4. Multi-Session Fog & External Questionnaires

- **Fog mode (huge or greenfield initiatives):** switch to a **Decision Map** per [domain-formats.md](./references/domain-formats.md) and settle one branch at a time across sessions.
- **External prerequisites & questionnaires:** when an item needs an answer from someone else (teammate, client, vendor), produce one copy-pasteable questionnaire per recipient and route returned answers following [questionnaire.md](./references/questionnaire.md) (immediately in fog mode, or at the Stop Point otherwise).

## 5. Seam-First Spec & Vertical Slices (Multi-Step Work)

For a small single-session task, skip this section and go to the Stop Point. For multi-step features or risky migrations, stay in this same context window so primary-source reasoning stays intact:

1. **Agree on test seams first:** propose 1–2 high-leverage seams (naming what bug classes each catches and misses) before writing prose.
2. **Draft the compact spec** using [slice-templates.md](./references/slice-templates.md) (Problem, Observable Behavior, Key Decisions & Seams, Five Likely Failure/Edge Inputs, Out of Scope).
3. **Plan-vs-code check:** verify the draft against the live codebase for legacy/on-disk user data, concurrent runs, sibling callers sharing state, mid-flight failures, parity with comparable features, and every accepted input variant. Fold each gap into the failure inputs and slice acceptance checks; reject designs that hurt existing users unless approved.
4. **Cut tracer-bullet vertical slices** with the [ticket template](./references/slice-templates.md#2-vertical-slice-ticket-scratchfeatureissues01-slugmd-or-tracker-issue) (one fresh context window each): vertical end-to-end slices (not horizontal layers), riskiest unknown first, expand–contract green waves for breaking migrations, explicit `Blocked by:` edges, and per-slice **What I need from you** items.
5. **Builder check:** have a fresh subagent (`Read ../ask-hanster/references/worker.md before anything else.`) — or a cold self-pass — read the draft spec and slices as the implementer, resolve codebase-settled gaps, and verify every ticket against [brief-contract.md](../ask-hanster/references/brief-contract.md).

## 6. Combined Stop Point

Do not edit application code during `/compass`. Once the frontier is empty, run the [Conviction check](./references/interview.md#conviction-check), then present **one consolidated approval package**:
- Settled decisions, updated glossary terms/ADRs, and explicit out-of-scope items,
- **What I need from you** *(omit if none)*: `- **<item>**: <purpose>. Free alternative: <option or none>. Runs locally: <yes | no>. Needed: <now | before which step>.`
- *(For multi-step work)* Spec summary + vertical-slice dependency list (order, blocking edges, per-slice prerequisites).

Wait for explicit confirmation. Once approved, publish multi-step specs/slices to the configured tracker or `.scratch/<feature>/spec.md` and `.scratch/<feature>/issues/01-<slug>.md`, suggest a fresh context per slice, and end with `Next: forge` (single-session or first slice), `Next: blueprint` / `recast` / `/canvas` (open design), or `Next: Done` if only recording decisions.
