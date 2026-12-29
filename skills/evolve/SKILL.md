---
name: evolve
description: Retrospective and structural self-improvement. Mines recurring agent or team mistakes (2+ occurrences) and converts them into the strongest durable gate (architecture, types/lint/hooks, tests, review standards, then prose last) while pruning stale instruction bloat, or drafts and updates a personal <handle>-mode working-style skill.
disable-model-invocation: true
---

# Evolve

Answer in the user's language. Improve the **engineering environment, checks, and skills** so the same class of mistake cannot repeat — never just pile more prose onto `AGENTS.md`.

Read [gate-hierarchy.md](./references/gate-hierarchy.md) for the enforcement ladder, reviewer-vs-implementer placement rule, and prose-pruning checklist. When asked to mine a session from another project or agent, read [session-sources.md](./references/session-sources.md) first.

## 1. Mine Real Evidence (Skip One-Off Glitches)

When the user points to another chat, project, or agent transcript, locate and read that session via [session-sources.md](./references/session-sources.md) instead of guessing from memory; otherwise inspect the current session, recent commits, reverts, and PR review comments for **recurring failure classes** (2+ occurrences, or 1 severe near-miss):
- Places where the agent got lost navigating the codebase,
- Mechanical mistakes that slipped past missing lint, typecheck, or hook checks,
- Judgement mistakes that kept showing up during review,
- Skill triggers that missed, over-fired, or wasted tokens without improving results,
- Stale, contradicted, or redundant lines bloating `AGENTS.md`, `CLAUDE.md`, or skills.

Skip trivial one-time typos — only propose changes that pay off across future sessions.

## 2. Pick the Highest Gate That Works

Route every recurring mistake to the **strongest durable level** (top wins):

1. **Architecture / Data Model:** reshape the API or type so the illegal state cannot be constructed.
2. **Deterministic Gate (Types, Lint, CI, or Guard Hook):** catch mechanical rules automatically with zero token cost.
3. **Behavior Test:** add a regression test locking the invariant — and **prove the new check fails on the real past mistake** before trusting it.
4. **Review Standard (`CODING_STANDARDS.md`):** place human-judgement rules here so the low-context-pressure reviewer (`verdict`) enforces them instead of crowding the implementer's `AGENTS.md`.
5. **Prose / Skill Edit (Last Resort):** tighten a skill trigger, navigation pointer, or `AGENTS.md` line only when levels 1–4 cannot enforce it — using positive, concrete instructions and zero duplication.

## 3. Prune Dead Prose (`no-prose` Hygiene)

Whenever reviewing agent docs (`AGENTS.md`, `CLAUDE.md`, `CODING_STANDARDS.md`, or skills):
- Inventory file byte counts and flag rules that are already enforced by linters/types (delete the prose duplicate),
- Flag stale pointers to renamed files or retired tools,
- Propose deleting prose that adds token cost without observable benefit (and test high-stakes skill edits against real past tasks with and without the change before keeping them).
- **Skill trigger test:** When proposing a new skill or a change to a skill's frontmatter `description` (the text that decides whether the skill loads), test the proposed description across all skills in `skills/` at once, not one skill alone, using real user requests from older sessions via [session-sources.md](./references/session-sources.md) instead of made-up prompts. Include both should-trigger requests and similar near-miss requests that must not load the skill, and check for route collisions where two or more skills claim the same request. Count three misses: missed should-trigger requests, false triggers, and route collisions. Recommend keeping the new description only if none of the three goes up and at least one goes down; otherwise recommend discarding it. For a brand-new skill, compare against the suite without that skill. Show the trigger test result as part of the proposal in section 4, and apply or keep the description only after the user's explicit approval. Any extra agent runs this test needs require quota approval first — state the number of runs, estimated cost, and hard cap per the Stop Point quota rule in `rules/AGENTS.md`.
- **Rule ablation test:** Run this only when the user asks for it, and only after the number of runs and their estimated cost are approved, per the Stop Point quota rule in `rules/AGENTS.md`. Replay the user's real tasks, mined from old sessions via [session-sources.md](./references/session-sources.md), not invented ones, on the weakest model the user actually runs; ask the user which models they run if it is not known. Score each rule separately by comparing the same task with the rule and without it. Build the no-rule variant in a temporary copy or worktree outside the repo, and never edit the real rule files (`AGENTS.md` and rules files) during the test. Report results in separate categories, and keep `untested` (no task exercised the rule) apart from `no difference`. A rule that is violated both with and without it becomes a hook or a test, per the gate ladder in section 2; it is not deleted. Removing a rule is only a proposal, presented in section 4 and applied only after the user's explicit approval.

## 4. Stop Point — Present Ranked Proposals First

Present findings ordered **most severe first**, showing for each item:
- **Recurring pattern** (exact evidence: session event, commit, or PR thread),
- **Target level** (`Architecture` / `Lint-Hook` / `Test` / `CODING_STANDARDS` / `Skill-Prose` / `Delete bloat`),
- **Exact proposed change** and **how to verify it catches the old mistake**.

After a skill edit, call the problem fixed only once the original case passes. Prefer the user's next real task as the test. An extra agent run needs its cost approved first.

**Wait for explicit user approval** before editing any rule, lint config, hook, or skill file (keep rule/skill changes in their own clean commit separate from feature code).

## Personal Working-Style Mode (`<handle>-mode`)

Use this mode only when the user asks to capture or refresh their personal working style as a skill; for recurring mistakes, missing checks, or stale rules, use the gate flow in sections 1–4 instead.

1. **Keep one skill per handle:** Create or update one personal working-style skill named `<handle>-mode` in whichever skill folder the user's agent uses (project or user scope). Check for an existing `<handle>-mode` skill first — if it exists, update it in place and never create a second one.
2. **Mine this workspace's history only:** Read agent chat history from this workspace only (using [session-sources.md](./references/session-sources.md) or the active agent's local session logs, never unrelated projects), covering roughly the last 2–4 weeks or the period since `<handle>-mode` was last changed. Look for patterns in answer style, delegation habits, verification standards, code and prose discipline, and git and PR process. Record a new pattern only if it appears at least twice.
3. **Interview briefly:** Ask the user 1–2 multiple-choice questions to confirm priorities and fill gaps, followed by one open question for anything missed.
4. **Write short, operational rules:** Keep the skill short and operational. Reference other skills by path instead of copying their contents, and add a section only when the user has a concrete non-default rule. Configure the skill so it is not auto-activated and is invoked explicitly (`disable-model-invocation: true`, and `allow_implicit_invocation: false` when the agent uses `agents/openai.yaml`).
5. **Review and land safely:** Present the draft for user review and iterate until it matches how they work. When the skill folder lives in a git repository, land the final change through a branch or PR — never commit or push directly to `main`. For a user-scope skill folder outside a git repository, write the file only after the user approves the draft and do not create a new repo or branch there.

## Closing

For either the gate flow (sections 1–4) or Personal Working-Style Mode, once approved changes are applied and verified, end with `Next: /launch` to ship a git-repo commit — or `Next: Done` when saved to user scope, already shipped, or no changes were needed.

*License, modifications & credits: Original prose in `evolve` is MIT-licensed under [`LICENSE`](../../LICENSE); the skill trigger test idea in section 3 was adapted and rewritten from [anthropics/skills](https://github.com/anthropics/skills/blob/main/skills/skill-creator/SKILL.md) `skill-creator` ([Apache-2.0](https://www.apache.org/licenses/LICENSE-2.0)) and [bmad-code-org/BMAD-METHOD](https://github.com/bmad-code-org/BMAD-METHOD/tree/main/skills/toolsmith/bmad-eval) `bmad-eval` (MIT), and the rule ablation test idea in section 3 was adapted and rewritten from [coleam00/skills](https://github.com/coleam00/skills/blob/502ed5557c482435bb732397a75de129950ab4cf/.claude/skills/ablate-ai-layer/SKILL.md) `ablate-ai-layer` (MIT) — see [`NOTICE.md`](../../NOTICE.md).*
