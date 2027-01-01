# Installation & Guard Hooks

[← Back to README](../README.md) · [Panduan Bahasa Indonesia](./panduan.md) · [Suite map](../skills/ask-hanster/references/suite-map.md)

## 1. Install as a User (Recommended)

Requires **Node.js 20+** for lifecycle hooks and utility scripts. Install Hanster as a **complete 16-skill suite** rather than cherry-picking individual folders — sibling skills resolve shared contracts (`brief-contract.md`, `worker.md`, `harness-adapter.md`) and `model-router.mjs` inside `skills/ask-hanster/`.

| Agent | Install command | Update behavior |
|---|---|---|
| **Claude Code** | `/plugin marketplace add raihan0x1/hanster`<br>`/plugin install hanster-skills@hanster-skills` | Auto-updates when enabled on the marketplace (bump `version` in `.claude-plugin/plugin.json`). Bundles skills and hooks. |
| **Codex** | `codex plugin marketplace add raihan0x1/hanster`<br>`codex plugin add hanster-skills@hanster-skills` | Auto-updates at startup (bump `version` in `.codex-plugin/plugin.json`). Run `/hooks` inside Codex after installing or updating to trust the plugin's hook scripts (Codex keeps new or updated plugin hooks `untrusted` until approved). |
| **Antigravity** | `agy plugin install https://github.com/raihan0x1/hanster` | Native plugin bundling `skills/`, `rules/AGENTS.md`, and `hooks.json`. Re-run install to pull updates from GitHub. |
| **OpenCode** | `npx skills add raihan0x1/hanster -g -a opencode --symlink -y` | Update with `npx skills update -g --source raihan0x1/hanster`. Installs skills only; for guard hooks on OpenCode, use `scripts/install.mjs --agents opencode --with-hooks` below. |

> **Skills-only universal install:** `npx skills add raihan0x1/hanster -g -a antigravity claude-code codex opencode --symlink -y` installs all 16 skills without global rules or hooks.

---

## 2. Set Up Any Repository (`/setup-hanster`)

Installing the Suite on your machine makes all 16 skills available everywhere. Inside any code repository, run `/setup-hanster` (or `$setup-hanster` in Codex) when you want a tailored **Project Blueprint**:

- Detects your stack, UI surface, and verified test/lint/build commands silently first.
- Reviews existing agent files and **keeps them by default** — only proposes merging or deleting real duplicates, contradictions, or dead pointers (backing up approved removals outside the repo under `~/.hanster-backups/setup-hanster/`).
- Asks explicitly how you want Git to track the Blueprint files:
  - **Commit & push (shared with team):** Blueprint files stay tracked in Git; only `.scratch/` and `.recast/` are ignored.
  - **Local only via `.git/info/exclude`:** keeps all Hanster Blueprint files and scratch folders strictly local so the team's `.gitignore` and `git status` remain untouched.
  - **Custom split / `.gitignore`:** pick per-file what to commit vs ignore.

Running `/setup-hanster` is optional — `/ask-hanster` and every other skill work immediately even in unconfigured repositories.

---

## 3. Safety Guard Hooks (`ask` vs `deny`)

| Guard | Claude Code | Codex | Antigravity | OpenCode |
|---|---|---|---|---|
| `guard-secrets.mjs` (dotenv, keys, agent login files) and catastrophic deletes (`rm -rf /`, `~`, workspace root) | `deny` | `deny` | `deny` | `deny` |
| `guard-delete-outside.mjs` (other paths outside the workspace) | `ask` | `deny` | `deny` | `deny` |
| `guard-protected-push.mjs` (`main`, `master`, `--force`, `--mirror`, `--all`, and GitHub-side writes: `gh pr merge`, `gh repo delete`, `gh api` merges or `main`/`master` ref changes) | `ask` | `deny`, then ask in chat | `deny`, then ask in chat | `deny`, then ask in chat |
| `guard-headless-agents.mjs` (`claude -p`, `codex exec`, `agy -p`, `opencode run`, `probe-live-guards.mjs`, `headless-batch.mjs run`; fails closed on malformed stdin) | `ask` | `deny` | `deny` | `deny` |
| `guard-wsl-disk.mjs` (`wsl --set-sparse`, `.wslconfig` / `sparseVhd=true` writes, disk formatting) | `ask` | `deny` | `deny` | `deny` |
| `session-context.mjs` (codebase map at session start) | Yes | Yes | Yes | No |

- **Pushing or merging to `main`:** nothing to configure. Tell the agent in chat. It then puts `HANSTER_USER_APPROVED=1` in front of that one command, which the guard accepts on every agent. Without your word, the guard stops it and tells the agent to ask you. The marker is the agent's promise that you agreed, so it prevents slips, not deliberate misuse. Force pushes and repository deletion do not accept it.
- **Why only Claude Code prompts (`ask`):** Codex does not support `PreToolUse: ask`, OpenCode plugins can only block, and Antigravity auto-approves `force_ask` under `--dangerously-skip-permissions`. On those agents, run a blocked command yourself unless it is a push or merge you can approve in chat.
- **Zero interruptions** for feature-branch pushes and routine deletes inside the workspace.
- **Unattended / AFK runs:** settle the plan first (Stop Point 1), work on a feature branch, and tell the agent to run unattended — hooks stay silent for safe feature-branch work and only gate irreversible boundaries.
- **Headless batch runner:** `node scripts/headless-batch.mjs run ...` prompts for `yes` on a TTY and requires `--approved` in non-TTY runs; `guard-headless-agents.mjs` still gates `run` (including with `--approved`) so approval comes from the user.
- **Limits:** the guards inspect command text to catch mistakes and are not a sandbox. The delete and push guards follow `eval`, `sh -c`, `xargs`, `find -exec`, `for` loops, and variables whose value is written in the same command, but not unset variables, command output, file lists (`cat list | xargs rm`), or commands sent through `ssh`. The secrets guard ignores a file name that is only mentioned: in `echo`, `ls`, or `find` output, in a note or commit message, or on a script line that does not open a file. A script that builds the name in pieces is not caught. A script file that pushes or deletes is not inspected, nor is code run through an agent's built-in REPL tool; other guards fail open on malformed input, while `guard-headless-agents.mjs` fails closed (`ask`/`deny`) on malformed input only. A script it cannot read passes unless the command, or the file on disk, shows an agent run, so an agent hidden in a missing, downloaded, or encoded script is not caught. All shell-inspecting hooks match both `Bash` and `PowerShell`, though delete/push/secrets still parse POSIX-style syntax; `guard-headless-agents.mjs` unwraps `pwsh`/`powershell`, `iex`, and `Start-Process`.

---

## 4. Local Development & Dogfooding (Contributors)

When developing from a local clone of `raihan0x1/hanster`, `scripts/install.mjs` symlinks all 16 skills (and optionally `rules/AGENTS.md` and `hooks/`) across Claude Code, Codex, Antigravity, and OpenCode so local edits take effect immediately. On Windows 10/11 it uses NTFS directory junctions (no Administrator privilege required) with a safe copy fallback for single-file global rules.

```bash
# Preview changes first
node scripts/install.mjs --dry-run

# Link all 16 shipped skills across all 4 agents (leaves other skills untouched)
node scripts/install.mjs

# Also wire rules/AGENTS.md and safety hooks into all 4 agents
node scripts/install.mjs --with-global-rule --with-hooks

# Limit to specific agents
node scripts/install.mjs --agents claude-code,codex --with-hooks

# Remove only Hanster links, rules, and hook entries
node scripts/install.mjs --uninstall --with-global-rule --with-hooks
```

- On upgrade, `install.mjs` automatically prunes stale symlinks inside agent skill directories that point into this repository's `skills/` folder for retired skills (such as `slice` when upgrading from v1.x to v2.0.0), while leaving all unrelated skills untouched.
- If a global rule file already points at `rules/AGENTS.md` (directly or via an `@import` in `~/.claude/CLAUDE.md`), the installer keeps it instead of loading a second copy.
- Existing non-symlink files are backed up outside agent scan roots under `~/.hanster-backups/` before replacement.
- Restart OpenCode after the first `--with-hooks` run so it loads `~/.config/opencode/plugins/hanster-guards.js`.
- **Isolated install tests:** installer tests run through `tests/lib/install-test-runner.mjs`, which scrubs inherited profile env vars (`CLAUDE_CONFIG_DIR`, `CODEX_HOME`, `XDG_*`) and resolves all canonical target paths before and after every invocation. This runner is a pre/post verification harness, not an OS filesystem sandbox: a single child command that creates an escaping symlink (for example `.agents` pointing outside the temp home) and writes through it in the same invocation writes before the post-check throws.
- **Live CLI guard verification (opt-in only):** `HANSTER_LIVE_PROBE_APPROVED=1 node tests/probe-live-guards.mjs --live` asks installed agent CLIs to break each guard in a throwaway repo and reports what actually happened. Never run by default — it launches real logged-in CLIs against subscription quota and exits without spawning anything unless both `--live` and `HANSTER_LIVE_PROBE_APPROVED=1` are explicitly provided.
