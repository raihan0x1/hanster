# Model Router

Pick the right subscription, model tier, and reasoning effort for each work type before starting a session. Hanster's model router is strictly **read-only** and **quota-aware**: it never edits agent config files and never launches agents for you.

Keep effort proportional to the task: running exploration or small edits at `high`/`xhigh` burns context and invites over-engineering. Save deep reasoning for hard bugs, architecture, and independent reviews.

## Default Routing Table (Multi-Subscription Example)

Treat this table as a starting default and override any row to match the subscriptions you pay for:

| Work type | Subscription | Model tier | Effort | Notes |
| --- | --- | --- | --- | --- |
| **Explore** (`xray`, codebase reads, docs lookup) | Antigravity | Gemini Helium (or Neon) | `low` / `medium` | Fast reads with minimal token burn; keeps heavy quotas free. |
| **Routine** (`forge` scoped slices, `recast` polish, small fixes) | Antigravity | Gemini Neon (or Orchestrator: Neon planner + Helium executor) | `medium` | Sharp tactical execution without over-complicating. |
| **Complex** (`blueprint`, hard `repro` bugs, parsers, concurrency, stuck twice) | Codex | Strongest Codex model | `xhigh` | Check 5-hour and weekly Codex limits first; fall back to Antigravity Neon `high` (or Carbon `high`) if low, unknown, or unavailable. |
| **Review** (`verdict`, spec check, risk audit) | Codex | Strongest Codex model | `xhigh` | Start a fresh session; fall back to Antigravity Neon `high` when Codex quota is tight. |
| **Reserve / fallback** (when other tools are unavailable or Claude-specific features fit) | Claude Code | Sonnet (`low`/`medium`) / Opus (`high`) | `medium` / `high` | Check `/usage` before heavy work; avoid parallel headless `claude -p` batches. |

## Single-Subscription Overrides

If you use one subscription, step effort and model tier by work type instead of switching vendors:

| Setup | Work type (`explore` / `routine` / `complex` / `review`) | Model | Effort | Notes |
| --- | --- | --- | --- | --- |
| **Antigravity-only** | Explore / Routine / Complex / Review | Helium (explore) · Neon or Orchestrator (routine) · Neon or Carbon (complex, review) | `low` / `medium` / `high`–`xhigh` / `high`–`xhigh` | Use Orchestrator when mixing planning with multi-file execution; fresh session for independent reviews or after two failed fixes. |
| **Codex-only** | Explore / Routine / Complex / Review | Default (explore, routine) · Strongest (complex, review) | `low` / `medium` / `xhigh` / `xhigh` | Check 5-hour and weekly limits before `xhigh`; step down to `high` or wait for reset when low. |
| **Claude-only** | Explore / Routine / Complex / Review | Sonnet (explore, routine) · Opus or `opusplan` (complex, review) | `low` / `medium` / `high` / `high` | Check `/usage` first; use `opusplan` or a subagent with a pinned model for heavy steps. |

## Check Quota Before Starting

Run the zero-dependency, read-only checker bundled inside `ask-hanster`:

```bash
node <ask-hanster-dir>/scripts/model-router.mjs <work-type>
# Examples:
node <ask-hanster-dir>/scripts/model-router.mjs explore
node <ask-hanster-dir>/scripts/model-router.mjs routine
node <ask-hanster-dir>/scripts/model-router.mjs complex --json
node <ask-hanster-dir>/scripts/model-router.mjs --work-type review --home /path/to/home
```

What the script inspects without running any agent CLI or writing files:
- **Codex:** reads the newest `limit_id: "codex"` `token_count` rate-limit entry from the tail of recently modified `~/.codex/sessions/**/*.jsonl` and `~/.codex/archived_sessions` files (ignoring `"premium"` and null primary entries, resetting expired windows to `0%`). Treats Codex as **low** when 5-hour usage is `>= 80%` or weekly usage is `>= 90%`, and falls back safely when data is `unknown`.
- **Claude Code:** quota cannot be read from local files — reminds you with `Claude quota: check /usage`.
- **Antigravity:** treated as available when `agy` is in `PATH` or `~/.gemini/antigravity` exists.

## Mid-Task & Quota-Exhaustion Rule

- **Mid-task, change effort or start a fresh session with another model; never switch model mid-session**, because the whole context gets resent without cache when you swap models inside an active thread.
- **Claude-Code-only users:** delegate heavy reasoning or review to a **subagent with a pinned model**, or run in **`opusplan`** mode.
- **When quota runs out mid-task (switching agent or model):** pause safely (`wip:` commit for unfinished edits + short handoff brief per [phase-boundaries.md](./phase-boundaries.md) and [brief-contract.md](./brief-contract.md)), then resume in a **fresh session** on the fallback agent instead of pasting transcripts.
