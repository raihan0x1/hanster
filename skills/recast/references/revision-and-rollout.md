# Revision Loop, Pilot Rollout & Coverage Checks

Detailed operational rules for `recast` Phases 3–4 (kept here so `SKILL.md` stays scannable).

## 1. Revision Loop (Reread After Compaction or Resume)

For each round of feedback:
1. **Fix what was named and keep what was liked.** "Too plain" asks for stronger content, scale, or color; "too busy" asks for clearer priority. Deleting elements alone answers neither.
2. **Give every metric, label, and icon a job.** Name the decision it helps with or replace it. Use one icon library; skip tinted icon boxes and repeated identical row icons. Show people with [avatars](./senior-craft-recipes.md), not initials.
3. **Test real volume:** check 1, 10, and 80 items plus the longest real name in every view the user can switch to.
4. **After a color or theme change:** open menus, dialogs, and drawers in each theme and visit every changed route to catch leftovers of the old palette.
5. **Read all of `kept_check.summary`** from `slop-scan.mjs --kept` and resolve findings or state why one stays.
6. **Backend boundaries:** treat a new endpoint or access rule as backend work — build with an unauthorized-user test (`forge`) and independent review (`verdict`) before commit.

**Picks & Session Hygiene:**
- Save any library, link, or asset the user names (even in passing) under **Picks** in `.recast/brief.md` with when to use it, and check Picks before picking icons, avatars, fonts, or images.
- **One screen per session:** update `.recast/brief.md` after each approval; when a screen is approved and checked, recommend a new session for the next screen with its opening line (e.g. `recast: continue from .recast/brief.md`).
- **Rollout order:** update shared primitives first; run lint, typecheck, tests, and build early; cover selected routes, table action alignment, conditional pagination, sorting, races, real confirmations, focus, and reduced motion. Preserve unrelated decisions and never port placeholder metrics or prototype handlers.

## 2. Offline Reference-Library Coverage Manifest

When `.recast/references/` or `~/.recast/references/` is non-empty:
- Build/update the manifest offline with `ref-triage.mjs manifest` and `ref-triage.mjs record` (exhaustive by default).
- Partial audits require `--partial --reason "<text>"` on each check, allowed only when the user accepts a sample (`all` / `every` means exhaustive coverage).
- Pass `--manifest <manifest.json>` to `privacy-gate.mjs check-quality` (or run `privacy-gate.mjs check-coverage` on audit-only runs). Omit `--snapshot` when no Phase 1 snapshot exists; later edits invalidate the snapshot (`--kept` reports drift).

*License: MIT-licensed ([`LICENSE`](../../../LICENSE); see [`NOTICE.md`](../../../NOTICE.md)).*
