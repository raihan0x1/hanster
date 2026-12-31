# Suite Hub portability, one-job skill boundaries, and action-first autonomy

Hanster v2 keeps shared cross-skill contracts and read-only tools inside the **Suite Hub** (`skills/ask-hanster/`), enforces **one distinct job per skill** (currently 16 skills: `9 Orchestrators + 7 Workers` — merging back-to-back `/slice` into `/compass`, splitting static brand assets out of `recast` into `/emblem`, and giving adaptive mastery coaching its own `/dojo` Orchestrator rather than crowding `xray`), and adopts action-first autonomy for clear, reversible work on feature branches while preserving strict **Stop Points**.

## Considered Options

- **Keep shared contracts at repository root (`rules/`, `scripts/`) and link them from skills:** Rejected because plugin and `npx skills` installs copy or link `skills/` into external repositories where Hanster's repo root is not present, causing broken path references across skills.
- **Duplicate per-harness skill trees (for example separate `claude-code/` and `cursor/` folders) or copy shared docs into every skill:** Rejected because duplicated prompts drift quickly across four supported agents; one concise `skills/ask-hanster/references/harness-adapter.md` maps agent tool primitives in one place.
- **Cram distinct workflows into existing skills to hold a rigid skill count (keeping brand assets inside `recast` or hiding Socratic drills inside `xray`):** Rejected because unrelated modes dilute single-job discipline and hide discoverable workflows; a new **Orchestrator Skill** carries zero standing context cost until invoked and stays guided by `/ask-hanster`, while tightly coupled steps (like `/slice` after `/compass`) still merge to remove unnecessary Stop Points.
- **Ask for route approval before every tactical edit:** Rejected because clear, reversible work on a feature branch (typo fixes, localized bug fixes, bounded tweaks) gets slower without reducing real risk; Stop Points matter where mistakes are costly or irreversible.

## Consequences

- Hanster is documented and installed as a **complete 16-skill suite** so sibling skills resolve `../ask-hanster/...` contracts cleanly; `tests/check-suite.mjs` rejects non-bundled repo-root path references inside `skills/`.
- `scripts/install.mjs` automatically prunes stale symlinks inside agent skill folders that point to retired skills under this repository's `skills/` directory (such as `slice` when upgrading from v1.x) without touching third-party skills.
- All 16 `SKILL.md` files stay compact (`<= 7 KB` target, `<= 12 KB` and `<= 300 lines` hard cap) by offloading rare procedures and templates to `references/`, while `rules/AGENTS.md` stays `<= 3.5 KB`.
