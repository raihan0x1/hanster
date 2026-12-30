# Harness Adapter (Claude Code, Codex, Antigravity, OpenCode)

Hanster skills are written in harness-neutral prose. Apply the row for the client you are running in whenever a skill mentions manual invocation, subagents, worktrees, or interactive questions. Never pass a tool field the active client schema rejects.

## 1. Invoking Skills

| Concept | Claude Code | Codex | Antigravity | OpenCode |
| --- | --- | --- | --- | --- |
| User-typed Orchestrator (`disable-model-invocation: true`) | User types `/<name>` (or `/hanster-skills:<name>` via plugin). From inside a session, **Read** `<hanster-skills>/<name>/SKILL.md` directly — the `Skill` tool refuses manual skills. | `$<name>` (or Read `SKILL.md` directly). | `/<name>` (or Read `SKILL.md` directly). | Load via `skill` tool or Read `SKILL.md` directly. |
| Auto Worker skill | Loads on demand or Read `SKILL.md`. | Loads on demand or Read `SKILL.md`. | Loads on demand or Read `SKILL.md`. | Loads on demand or Read `SKILL.md`. |
| Closing `Next:` syntax | `/<orchestrator>` or `<worker>` | `$<skill>` | `/<orchestrator>` or `<worker>` | `<skill>` |

## 2. Subagents, Isolation & Questions

| Concept | Claude Code | Codex | Antigravity | OpenCode |
| --- | --- | --- | --- | --- |
| Spawn subagent | `Agent` (`subagent_type: "general-purpose"`). | Parallel session / worktree or Orca worker. | `invoke_subagent` (`TypeName: "self"`). | Subagent task tool. |
| Read-only audit/research | `subagent_type: "Explore"` — note it still has `Bash`, so instruct "do not edit files" and check `git status` after. | Read-only prompt + check `git status` after. | `TypeName: "research"` (read-only sandbox). | Read-only agent + check `git status`. |
| Isolated worktree | `isolation: "worktree"` (name the base branch). | `git worktree` or Orca child worktree. | `Workspace: "branch"` or `"share"`. | `git worktree`. |
| Interactive choices | `AskUserQuestion` (absent in `-p` mode → plain numbered options). | Plain numbered options. | `ask_question` (omit trailing colon before call in Orca). | Plain numbered options. |
| Guard hook actions | Interactive `ask` for reversible-but-risky guards (`deny` on secrets/catastrophic delete). | Hard `deny` (`PreToolUse: ask` unsupported); user runs blocked commands directly. | Hard `deny`; user runs blocked commands directly. | Hard `deny` via plugin; user runs blocked commands directly. |

## 3. Session Transcripts & Cross-Skill Links

- **Suite-level hub:** skills link shared contracts via `../ask-hanster/references/...` and `../ask-hanster/scripts/...`. Resolve `<ask-hanster-dir>` relative to the installed skill folder, never the user's project root.
- **Session logs (for `/evolve`):** see `../evolve/references/session-sources.md` — always scope reads to the active workspace's project folder.
