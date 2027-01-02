# Installation

[← Back to README](../README.md) · [Panduan Bahasa Indonesia](./panduan.md) · [Suite map](../skills/ask-hanster/references/suite-map.md)

## 1. Install as a User (Recommended)

Requires **Node.js 20+** for utility scripts. Install Hanster as a **complete 16-skill suite** rather than cherry-picking individual folders — sibling skills resolve shared contracts (`brief-contract.md`, `worker.md`, `harness-adapter.md`) and `model-router.mjs` inside `skills/ask-hanster/`.

| Agent | Install command | Update behavior |
|---|---|---|
| **Claude Code** | `/plugin marketplace add raihan0x1/hanster`<br>`/plugin install hanster-skills@hanster-skills` | Auto-updates when enabled on the marketplace (bump `version` in `.claude-plugin/plugin.json`). |
| **Codex** | `codex plugin marketplace add raihan0x1/hanster`<br>`codex plugin add hanster-skills@hanster-skills` | Auto-updates at startup (bump `version` in `.codex-plugin/plugin.json`). |
| **Antigravity** | `agy plugin install https://github.com/raihan0x1/hanster` | Native plugin bundling `skills/` and `rules/AGENTS.md`. Re-run install to pull updates from GitHub. |
| **OpenCode** | `npx skills add raihan0x1/hanster -g -a opencode --symlink -y` | Update with `npx skills update -g --source raihan0x1/hanster`. Installs skills only. |

> **Skills-only universal install:** `npx skills add raihan0x1/hanster -g -a antigravity claude-code codex opencode --symlink -y` installs all 16 skills without global rules.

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

## 3. Local Development & Dogfooding (Contributors)

When developing from a local clone of `raihan0x1/hanster`, `scripts/install.mjs` symlinks all 16 skills (and optionally `rules/AGENTS.md`) across Claude Code, Codex, Antigravity, and OpenCode so local edits take effect immediately. On Windows 10/11 it uses NTFS directory junctions (no Administrator privilege required) with a safe copy fallback for single-file global rules.

```bash
# Preview changes first
node scripts/install.mjs --dry-run

# Link all 16 shipped skills across all 4 agents (leaves other skills untouched)
node scripts/install.mjs

# Also wire rules/AGENTS.md into all 4 agents
node scripts/install.mjs --with-global-rule

# Limit to specific agents
node scripts/install.mjs --agents claude-code,codex

# Remove only Hanster links and rules
node scripts/install.mjs --uninstall --with-global-rule
```

- On upgrade, `install.mjs` automatically prunes stale symlinks inside agent skill directories that point into this repository's `skills/` folder for retired skills (such as `slice` when upgrading from v1.x to v2.0.0), while leaving all unrelated skills untouched.
- Hanster no longer ships hooks. Every `install.mjs` run removes hook entries left by older versions, backs up the config first, and leaves other tools' hooks alone.
- If a global rule file already points at `rules/AGENTS.md` (directly or via an `@import` in `~/.claude/CLAUDE.md`), the installer keeps it instead of loading a second copy.
- Existing non-symlink files are backed up outside agent scan roots under `~/.hanster-backups/` before replacement.
- **Isolated install tests:** installer tests run through `tests/lib/install-test-runner.mjs`, which scrubs inherited profile env vars (`CLAUDE_CONFIG_DIR`, `CODEX_HOME`, `XDG_*`) and resolves all canonical target paths before and after every invocation. This runner is a pre/post verification harness, not an OS filesystem sandbox: a single child command that creates an escaping symlink (for example `.agents` pointing outside the temp home) and writes through it in the same invocation writes before the post-check throws.
