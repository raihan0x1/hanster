# Suite Hub portability, 15-skill budget, and action-first autonomy

Hanster v2.0.0 keeps shared cross-skill contracts and read-only tools inside the **Suite Hub** (`skills/ask-hanster/`), maintains the 15-skill budget (`8 Orchestrators + 7 Workers`) by merging `/slice` into `/compass` and splitting static brand assets out of `recast` into `/emblem`, and adopts action-first autonomy for clear, reversible work on feature branches while preserving strict **Stop Points**.

## Considered Options

- **Keep shared contracts at repository root (`rules/`, `scripts/`) and link them from skills:** Rejected because plugin and `npx skills` installs copy or link `skills/` into external repositories where Hanster's repo root is not present, causing broken path references across skills.
- **Duplicate per-harness skill trees (for example separate `claude-code/` and `cursor/` folders) or copy shared docs into every skill:** Rejected because duplicated prompts drift quickly across four supported agents; one concise `skills/ask-hanster/references/harness-adapter.md` maps agent tool primitives in one place.
- **Keep `/slice` and add `/emblem` as a 16th skill (or keep brand assets inside `recast`):** Rejected because `/compass` and `/slice` always ran back-to-back on multi-step work (adding an extra Stop Point), while static brand assets needed zero browser scripts and inflated `recast/SKILL.md`.
- **Ask for route approval before every tactical edit:** Rejected because clear, reversible work on a feature branch (typo fixes, localized bug fixes, bounded tweaks) gets slower without reducing real risk; Stop Points matter where mistakes are costly or irreversible.

## Consequences

- Hanster is documented and installed as a **complete 15-skill suite** so sibling skills resolve `../ask-hanster/...` contracts cleanly; `tests/check-suite.mjs` rejects non-bundled repo-root path references inside `skills/`.
- `scripts/install.mjs` automatically prunes stale symlinks inside agent skill folders that point to retired skills under this repository's `skills/` directory (such as `slice` when upgrading from v1.x) without touching third-party skills.
- All 15 `SKILL.md` files stay compact (`<= 7 KB` target, `<= 12 KB` and `<= 300 lines` hard cap) by offloading rare procedures and templates to `references/`, while `rules/AGENTS.md` stays `<= 3.5 KB`.
