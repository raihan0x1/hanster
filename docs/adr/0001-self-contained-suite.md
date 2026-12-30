# Self-contained engineering suite without third-party skill dependencies

We build `raihan0x1/hanster` as a self-contained 15-skill **Suite** (installed as a complete unit so skills resolve shared contracts under the **Suite Hub** in `skills/ask-hanster/`) with zero runtime dependency on external engineering skill packs (`pstack`, `mattpocock/skills`, `ponytail`, `super-board`, `addyosmani/agent-skills`, or vendor stack packs). Separate products, optional user-installed test CLIs (such as `e2e`), and application-owned **Tool Skills** stay outside the **Suite**.

## Considered Options

- **Curate and wrap third-party packs (the old `ask-raihan` approach):** Dropped because upstream packs have incompatible conventions, cursor-only or GitHub-Projects-only lock-in, large overlaps across 48 installed skills (~4,500 tokens/turn in system prompts), and local fixes risked being overwritten by `npx skills update`.
- **Single mega-skill covering all stages:** Dropped because distinct engineering jobs (understanding code, interviewing decisions, designing UI in `recast`, reproducing bugs, reviewing diffs, shipping with rollback) require different stop boundaries and need to be tested and pruned independently.

## Consequences

- Every skill in the **Suite** must earn its place through real-project trials and carry clean attribution in root `NOTICE.md` for third-party ideas synthesized from upstream packs.
- Stack-specific rules (TypeScript/React, Python, Postgres, Rust) ship inside the repo as **Project Blueprint** templates and on-demand **Stack Guides** rather than extra third-party skills.
