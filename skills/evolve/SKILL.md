---
name: evolve
description: Retrospective and structural self-improvement. Mines recurring agent or team mistakes (2+ occurrences) and converts them into the strongest durable gate (architecture, types/lint/hooks, tests, review standards, then prose last) while pruning stale instruction bloat, or drafts and updates a personal <handle>-mode working-style skill.
disable-model-invocation: true
---

# Evolve

Answer in the user's language. Improve the **engineering environment, checks, and skills** so the same class of mistake cannot repeat — never just pile more prose onto `AGENTS.md`.

References: [gate-hierarchy.md](./references/gate-hierarchy.md) (enforcement ladder & prose hygiene), [session-sources.md](./references/session-sources.md) (reading sessions from another project or agent), and [eval-and-mode.md](./references/eval-and-mode.md) (skill trigger test, rule ablation test, and `<handle>-mode`).

## Optional project retrospective

Only when the user asks, follow [retrospective.md](./references/retrospective.md) before section 2. Keep the default flow below for other requests.

- `/evolve ruminate` looks for missed corrections and preferences across project sessions.
- `/evolve meditate` compares existing memories with current code, checks and skill instructions.

Both start read-only and can use local reports from a connected memory service. Present proposals at the section 4 Stop Point before changing anything.

## 1. Mine Real Evidence (Skip One-Off Glitches)

When pointed at another chat, project, or agent transcript, read that session via [session-sources.md](./references/session-sources.md); otherwise inspect the current session, recent commits, reverts, and PR review comments for **recurring failure classes** (2+ occurrences, or 1 severe near-miss):
- Navigation dead ends,
- Mechanical mistakes that slipped past missing lint, typecheck, or hook checks,
- Judgement mistakes repeating in review,
- Skill triggers that missed, over-fired, or wasted tokens without lifting output quality,
- Stale, contradicted, or redundant lines bloating `AGENTS.md`, `CLAUDE.md`, or skills.

Skip trivial one-time typos — propose only changes that pay off across future sessions.

## 2. Pick the Highest Gate That Works

Route every recurring mistake to the **strongest durable level** (top wins):
1. **Architecture / Data Model:** reshape the API or type so the illegal state cannot be constructed.
2. **Deterministic Gate (Types, Lint, CI, or Guard Hook):** catch mechanical rules automatically at zero token cost.
3. **Behavior Test:** add a regression test locking the invariant — and **prove it fails on the real past mistake** first.
4. **Review Standard (`CODING_STANDARDS.md`):** place judgement rules where the low-context reviewer (`verdict`) checks them instead of crowding `AGENTS.md`.
5. **Prose / Skill Edit (Last Resort):** tighten a skill trigger, pointer, or `AGENTS.md` line only when levels 1–4 cannot enforce it — concrete, positive, zero duplication.

## 3. Prune Dead Prose (`no-prose` Hygiene)

Whenever reviewing `AGENTS.md`, `CLAUDE.md`, `CODING_STANDARDS.md`, or skills:
- Inventory file byte counts, delete prose already enforced by linters/types, and drop stale pointers to renamed files or retired tools.
- Propose deleting prose that adds token cost without observable benefit.
- **Skill trigger test:** when proposing a new skill or frontmatter `description` change, follow [eval-and-mode.md](./references/eval-and-mode.md#1-skill-trigger-test-frontmatter-description-changes) (cross-skill suite matrix on real past prompts; quota approval required for any extra agent runs).
- **Rule ablation test (on request only):** when explicitly asked to ablate rules, follow [eval-and-mode.md](./references/eval-and-mode.md#2-rule-ablation-test-on-request-only) (quota approval first; temp copy/worktree outside repo; never edit real rule files).

## 4. Stop Point — Present Ranked Proposals First

Present findings ordered **most severe first**, showing for each item:
- **Recurring pattern** (exact evidence: session event, commit, or PR thread),
- **Target level** (`Architecture` / `Lint-Hook` / `Test` / `CODING_STANDARDS` / `Skill-Prose` / `Delete bloat`),
- **Exact proposed change** and **how to verify it catches the old mistake**.

After a skill edit, call the problem fixed only once the original case passes (prefer the user's next real task; extra agent runs need quota approval first). **Wait for explicit approval** before editing any rule, lint config, hook, or skill file, and keep those changes in their own clean commit.

## Personal Working-Style Mode (`<handle>-mode`)

Use this mode only when the user asks to capture or refresh their personal working style as a skill (for recurring mistakes or stale rules, use sections 1–4 instead). Follow [eval-and-mode.md](./references/eval-and-mode.md#3-personal-working-style-mode-handle-mode) to mine this workspace's recent history, interview briefly, draft one explicit-invocation `<handle>-mode` skill, and land it safely after user review.

## Closing

For either the gate flow (sections 1–4) or Personal Working-Style Mode, once approved changes are applied and verified, end with `Next: /launch` to ship a git-repo commit — or `Next: Done` when saved to user scope, already shipped, or no changes were needed.

*License, modifications & credits: Original prose in `evolve` is MIT-licensed under [`LICENSE`](../../LICENSE); the skill trigger test idea in section 3 and [eval-and-mode.md](./references/eval-and-mode.md) was adapted and rewritten from [anthropics/skills](https://github.com/anthropics/skills/blob/main/skills/skill-creator/SKILL.md) `skill-creator` ([Apache-2.0](https://www.apache.org/licenses/LICENSE-2.0)) and [bmad-code-org/BMAD-METHOD](https://github.com/bmad-code-org/BMAD-METHOD/tree/main/skills/toolsmith/bmad-eval) `bmad-eval` (MIT), and the rule ablation test idea was adapted and rewritten from [coleam00/skills](https://github.com/coleam00/skills/blob/502ed5557c482435bb732397a75de129950ab4cf/.claude/skills/ablate-ai-layer/SKILL.md) `ablate-ai-layer` (MIT) — see [`NOTICE.md`](../../NOTICE.md).*
