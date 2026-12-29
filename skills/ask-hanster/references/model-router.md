# Model Router

Pick the right subscription, model, and reasoning effort for each work type before starting a session. Hanster's model router is strictly **read-only** and **quota-aware**: it never edits agent config files and never launches agents for you.

## Default Routing Table (Multi-Subscription Example)

Treat this table as a starting default (Raihan's current multi-subscription rule) and override any row to match the subscriptions you pay for:

| Work type | Subscription | Model | Effort | Notes |
| --- | --- | --- | --- | --- |
| **Routine** (build, small fix, docs, mechanical edits) | Antigravity | Neon | `high` | Default workhorse (for example, the Antigravity agent in Orca); keeps Codex and Claude quotas free. |
| **Complex** (hard bug, architecture, parser/concurrency, stuck twice) | Codex | Strongest Codex model | `xhigh` | Check 5-hour and weekly Codex limits first; fall back to Antigravity / Neon `high` if Codex is low, unknown, or unavailable. |
| **Review / judgment** (diff review, spec check, `verdict`) | Codex | Strongest Codex model | `xhigh` | Same quota check as complex work; fall back to Antigravity / Neon `high` when Codex quota is tight. |
| **Reserve / fallback** (when other tools are unavailable or Claude-specific features fit) | Claude Code | Claude Sonnet / Opus | `default` / `high` | Saved (Pro quota); run `/usage` in Claude Code before heavy work. |

## Single-Subscription Overrides

If you only use one subscription, pick effort by work type instead of switching vendors:

| Setup | Work type | Subscription | Model | Effort | Notes |
| --- | --- | --- | --- | --- | --- |
| **Codex-only** | Routine / Complex / Review | Codex | Default (routine) / Strongest (complex, review) | `medium` / `xhigh` / `xhigh` | Check Codex 5-hour and weekly limits before `xhigh`; step down to `high` or wait for reset when low. Start a fresh session for independent reviews and after two failed attempts on a hard bug. |
| **Claude-only** | Routine / Complex / Review | Claude Code | Sonnet (routine) / Opus or `opusplan` (complex, review) | `default` / `high` / `high` | Check `/usage` first; use `opusplan` mode or a subagent with a pinned model for heavy steps. Start a fresh session for independent reviews and after two failed attempts on a hard bug. |
| **Antigravity-only** | Routine / Complex / Review | Antigravity | Neon | `high` / `high` / `high` | Start a fresh session for independent reviews and after two failed attempts on a hard bug. |

## Check Quota Before Starting

Run the zero-dependency, read-only checker from the repository root:

```bash
node scripts/model-router.mjs <work-type>
# Examples:
node scripts/model-router.mjs routine
node scripts/model-router.mjs complex
node scripts/model-router.mjs review --json
node scripts/model-router.mjs --work-type complex --home /path/to/home
```

What the script checks without executing any agent CLI or writing files:
- **Codex:** reads the newest `limit_id: "codex"` `token_count` rate-limit entry from the tail of recently modified `~/.codex/sessions/**/*.jsonl` and `~/.codex/archived_sessions` files (ignoring `"premium"` and null primary entries, and resetting windows whose `resets_at` has passed to `0%`). Treats Codex as **low** when 5-hour usage is `>= 80%` or weekly usage is `>= 90%`; when data is `unknown`, it falls back rather than blindly spending heavy quota.
- **Claude Code:** quota cannot be read from local files — the script reminds you with `Claude quota: check /usage`.
- **Antigravity / Neon:** no local quota file — treated as available when `agy` is found in `PATH` or `~/.gemini/antigravity` exists.

## Mid-Task Rule

- **Mid-task, change effort or start a fresh session with another model; never switch model mid-session**, because the whole context gets resent when you swap models inside an active thread.
- When handing off to a fresh session on another model, carry a compact handoff brief (see [phase-boundaries.md](./phase-boundaries.md)) instead of pasting transcripts.
- **Claude-Code-only users:** instead of switching the main session's model, delegate heavy reasoning or review work to a **subagent with a pinned model**, or run in **`opusplan`** mode.
