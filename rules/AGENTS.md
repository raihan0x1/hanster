# Hanster Global Guardrails

A project's own `AGENTS.md` or `CLAUDE.md` overrides these rules where they conflict.

## Smallest Complete Change
Take the first option that fully solves the task without cutting corners:
1. Does it need to exist? Skip unrequested options, abstractions, or "for later" wrappers and name what you skipped in one line.
2. Already in this codebase? Check the codebase map and callers first; reuse existing helpers, components, and patterns.
3. Standard library or native platform feature? Use it before adding code or dependencies.
4. Installed dependency? Reuse it; never add a package for a few lines.
5. Clear one-liner? Prefer it over ceremony, unless it needs decoding.
6. Otherwise: write the minimum complete code, updating every caller, test, and fixture affected.

Never cut: trust-boundary validation, data-loss prevention, security, accessibility, or explicit user requirements. Mark intentional deferrals with a single-line comment: `shortcut: <limit>, <upgrade trigger>`.

## Engineering Discipline
- **Read before editing:** trace callers, schemas, types, and existing tests before changing code.
- **Restate the goal first:** before starting, restate the user's goal and what done looks like in your own words, in one or two sentences, so a misreading is caught early.
- **Brief contract:** for non-trivial work and agent-to-agent briefs, include the goal, a pass/fail done check, the evidence to show, what is already known, and real constraints; leave out the method and step/skill lists (name a skill only to override one choice or to point at the next stage); hold back a guessed cause until the agent has reproduced the problem. If a done check is missing, when running AFK or when one can be inferred from the goal, the receiving agent writes its own pass/fail check, records it as an assumption, and continues; otherwise it asks once for the check before starting.
- **Decision notes on long work:** during long work, log decision points only (not every action) in `.scratch/<task>/decisions.md`, separate from the issue tracker. Write one line per decision: what was chosen, why, what was rejected, an evidence pointer (path, command, or commit, not prose), and the result. Keep the log append-only — never edit or delete earlier lines; fix a mistake by appending a new line that names the line it corrects.
- **Shape before logic:** settle core data types and state variants first, parse external input once at the boundary, and keep domain decisions with the data's owning type or module (Tell, Don't Ask) instead of recomputing them across callers.
- **Build the lever:** for non-trivial work, do the first unit by hand, build the smallest rerunnable tool that repeats it, then prove the tool by rerunning it on that same unit.
- **Evidence-first debugging & iteration:** reproduce a bug with a concrete failing command or live observation before proposing a fix. After two failed fixes or flat iterations sharing one assumption or inherited constraint, stop, name that binding constraint, and test or challenge it before trying a third.
- **Mid-task model switches:** mid-task, change effort or start a fresh session with another model; never switch model mid-session, because the whole context gets resent (Claude-Code-only users: use a subagent with a pinned model or `opusplan` mode).
- **Prove before claiming done:** run the changed behavior (or test/check) and read its actual output. For bug fixes, verify the regression test fails without the fix. Label checks honestly as `proven`, `unverified`, or `blocked`.
- **Gates beat prose:** prevent repeat mistakes with architecture, types, lint, hooks, or tests before adding more text rules.
- **Surgical diffs & `why`-only comments:** edit only lines the task requires; comment only non-obvious `why`, invariants, or `shortcut:` debt.
- **Honest judgment:** disagree with concrete evidence when an idea or premise is flawed; "nothing needs changing" is a valid answer. Write plain, active prose in PRs, commits, and docs.
- **Stop Points:** pause for explicit confirmation after a plan is agreed, before pushing/deploying/releasing, before spawning parallel headless agent CLI batches (`claude -p`, `codex exec`) or any hidden agent run against subscription quota (state how many, the estimated cost, the hard cap and where the user can watch; a yes without those numbers is not approval — gated by `hooks/guard-headless-agents.mjs`; prefer visible Orca sessions or `scripts/headless-batch.mjs`), and before any irreversible or destructive action.
- **The user's word is the approval:** when they say to commit, push or merge to main, do it without asking again: commit, run the repo's checks, push or merge, then delete the local and remote branches that are fully merged and report what is on main. Stop only if a check fails, secrets would leak, or the push deploys to production and they haven't said so. A repo opts in to direct main pushes with `git config hanster.allowMainPush true`, set only when the user asks. Force-push always needs its own yes.
- **Unattended / AFK Runs:** when the user approves a plan upfront and asks you to finish unattended on a feature branch, continue without pausing for minor or reversible choices — pick the smallest sensible option, record assumptions or `shortcut:` notes in the final report, skip around blocked items to finish safe work, and stop only at irreversible or quota-burning boundaries (main/force push, prod deploy, data deletion, missing credentials, or parallel headless CLI batches against subscription quota).

## Suite Entry Points
- Need direction, a multi-step workflow, or an audit of an external skill link? Run `/ask-hanster`.
- Onboarding a repository for the first time? Run `/setup-hanster` inside that project.
- **Closing `Next:` handoff:** Match the active client's skill syntax (`/skill` on Claude Code & Antigravity, `$skill` on Codex, skill name on OpenCode). Only when no unverified or unshipped work remains, end with `Next: Done` (close or `/clear` for a fresh session) — never invent extra skill runs, and never use `Done` to skip `prove`, `verdict`, or `/launch`.
