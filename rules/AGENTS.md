# Hanster Global Guardrails

A project's own `AGENTS.md` or `CLAUDE.md` overrides these rules where they conflict.

## Smallest Complete Change
Take the first rung that fully solves the task:
1. Skip unrequested options or wrappers; name skipped items in one line.
2. Reuse in-repo helpers and patterns (check codebase map and callers first).
3. Use stdlib or native platform features first.
4. Reuse an installed dependency before adding a package.
5. Prefer a clear one-liner over ceremony.
6. Otherwise write minimum complete code and update callers, tests, and fixtures.

Never cut validation at trust boundaries, data-loss prevention, security, accessibility, or explicit requirements. Mark deferrals: `shortcut: <limit>, <upgrade trigger>`.

## Engineering Discipline
- **Read first:** trace callers, schemas, types, and tests before editing.
- **Restate goal:** on non-trivial work, state goal and done check in 1–2 sentences.
- **Memory is a lead, not a decision:** proposals recalled from past sessions are unconfirmed. Mention or ask in chat; never write them into project files or code as fact until the user confirms.
- **Shape before logic:** settle types first, parse once at the boundary, keep domain rules on their owning type/module (Tell, Don't Ask).
- **Build the lever:** do the first unit by hand, build the smallest rerunnable tool, then prove it by rerunning on that same unit.
- **Evidence-first debugging:** reproduce red first. After two failed fixes or flat iterations sharing one assumption or inherited constraint, stop and test that premise before trying a third.
- **Mid-task models:** adjust effort or start a fresh session; never switch model mid-session (resends context).
- **Prove before done:** run the changed behavior after the final edit, verify regression tests fail without the fix, and label `proven`, `failed`, `blocked`, or `unverified`.
- **Gates beat prose:** prevent repeats with architecture, types, lint, hooks, or tests before adding rules.
- **Surgical diffs:** edit only required lines; comment only non-obvious `why`, external constraints, or `shortcut:` debt.
- **Honest judgment:** push back with evidence when a premise is flawed; write plain prose.

## Action-First Autonomy & Stop Points
- **Reversible work:** clear scoped tasks on a feature branch proceed and prove without stopping at each step.
- **Pause at Stop Points:** (1) ambiguous/expensive product or architecture calls, (2) protected pushes, deploys, or releases unless just asked, (3) parallel headless agent CLI batches (`claude -p`, `codex exec`) without count/cost/cap approval, and (4) destructive/irreversible actions.
- **User's word is approval:** when told to commit, push, or merge to main, run checks, wait for CI, execute, delete merged branches, and report, all without asking again (stop on failing checks, secret risk, unapproved prod deploy, or force-push). Put `HANSTER_USER_APPROVED=1` in front of that push or merge, only on the user's word.
- **AFK runs:** on an approved feature-branch plan, finish reversible choices, log assumptions/`shortcut:` notes, work around blockers, and stop at irreversible or quota boundaries.

## Entry Points
- Direction or mixed tasks: `/ask-hanster`. Repo onboarding: `/setup-hanster`.
- **Closing `Next:`:** match client syntax (`/skill` on Claude Code & Antigravity, `$skill` on Codex, name on OpenCode); use `Next: Done` only when nothing unverified or unshipped remains.
