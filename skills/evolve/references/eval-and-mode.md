# Skill Evaluation & Personal Working-Style Mode (`<handle>-mode`)

Loaded on demand from `/evolve` when testing skill frontmatter descriptions, ablating rules, or creating/updating a personal working-style skill.

## 1. Skill Trigger Test (Frontmatter Description Changes)

When proposing a new skill or a change to a skill's frontmatter `description` (the text that decides whether the skill loads):
- Test the proposed description across **all skills in `skills/` at once, not one skill alone**, using real user requests from older sessions via [session-sources.md](./session-sources.md) instead of made-up prompts.
- Include both should-trigger requests and similar near-miss requests that must not load the skill, and check for route collisions where two or more skills claim the same request.
- Count three misses: missed should-trigger requests, false triggers, and route collisions.
- Recommend keeping the new description only if none of the three goes up and at least one goes down; otherwise recommend discarding it. For a brand-new skill, compare against the suite without that skill.
- Show the trigger test result as part of the proposal in `/evolve` section 4, and apply or keep the description only after the user's explicit approval.
- Any extra agent runs this test needs require quota approval first — state the number of runs, estimated cost, and hard cap before running (Stop Point quota rule).

## 2. Rule Ablation Test (On Request Only)

Run this **only when the user asks for it**, and **only after the number of runs and their estimated cost are approved** (Stop Point quota rule):
- Replay the user's real tasks, mined from old sessions via [session-sources.md](./session-sources.md), not invented ones, on the weakest model the user actually runs; ask the user which models they run if it is not known.
- Score each rule separately by comparing the same task with the rule and without it.
- Build the no-rule variant in a temporary copy or worktree outside the repo, and never edit the real rule files (`AGENTS.md` and rules files) during the test.
- Report results in separate categories, and keep `untested` (no task exercised the rule) apart from `no difference`.
- A rule that is violated both with and without it becomes a hook or a test, per the gate ladder in `/evolve` section 2; it is not deleted.
- Removing a rule is only a proposal, presented in `/evolve` section 4 and applied only after the user's explicit approval.

## 3. Personal Working-Style Mode (`<handle>-mode`)

Use this mode only when the user asks to capture or refresh their personal working style as a skill; for recurring mistakes, missing checks, or stale rules, use `/evolve`'s gate flow (sections 1–4) instead.

1. **Keep one skill per handle:** Create or update one personal working-style skill named `<handle>-mode` in whichever skill folder the user's agent uses (project or user scope). Check for an existing `<handle>-mode` skill first — if it exists, update it in place and never create a second one.
2. **Mine this workspace's history only:** Read agent chat history from this workspace only (using [session-sources.md](./session-sources.md) or the active agent's local session logs, never unrelated projects), covering roughly the last 2–4 weeks or the period since `<handle>-mode` was last changed. Look for patterns in answer style, delegation habits, verification standards, code and prose discipline, and git and PR process. Record a new pattern only if it appears at least twice.
3. **Interview briefly:** Ask the user 1–2 multiple-choice questions to confirm priorities and fill gaps, followed by one open question for anything missed.
4. **Write short, operational rules:** Keep the skill short and operational. Reference other skills by path instead of copying their contents, and add a section only when the user has a concrete non-default rule. Configure the skill so it is not auto-activated and is invoked explicitly (`disable-model-invocation: true`, and `allow_implicit_invocation: false` when the agent uses `agents/openai.yaml`).
5. **Review and land safely:** Present the draft for user review and iterate until it matches how they work. When the skill folder lives in a git repository, land the final change through a branch or PR — never commit or push directly to `main`. For a user-scope skill folder outside a git repository, write the file only after the user approves the draft and do not create a new repo or branch there.

*License, modifications & credits: Original prose is MIT-licensed under [`LICENSE`](../../../LICENSE); section 1 (skill trigger test) was adapted and rewritten from [anthropics/skills](https://github.com/anthropics/skills/blob/main/skills/skill-creator/SKILL.md) `skill-creator` ([Apache-2.0](https://www.apache.org/licenses/LICENSE-2.0)) and [bmad-code-org/BMAD-METHOD](https://github.com/bmad-code-org/BMAD-METHOD/tree/main/skills/toolsmith/bmad-eval) `bmad-eval` (MIT), and section 2 (rule ablation test) was adapted and rewritten from [coleam00/skills](https://github.com/coleam00/skills/blob/502ed5557c482435bb732397a75de129950ab4cf/.claude/skills/ablate-ai-layer/SKILL.md) `ablate-ai-layer` (MIT) — see [`NOTICE.md`](../../../NOTICE.md).*
