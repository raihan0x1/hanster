---
name: recast
description: "Audit and improve web UI, originate visual direction, redesign dashboards or landing pages, polish UX/motion, build offline HTML prototypes, and run browser QA. (Static brand assets → /emblem; screen flows → /canvas.)"
---

# Recast

Work in the user's language. Audit-only and QA-only stop at findings; prototype-only stops at the tested prototype (never claim app QA from a prototype).

**Clarify surface and style before building** when open (check `.recast/brief.md` and `DESIGN.md` first). Ask one round via interactive multiple-choice or numbered options (recommended first); skip settled/delegated items.

## Four Steps

1. **Check the library.** Read `.recast/references/` and `~/.recast/references/` via `INDEX.md` and its shortlist. If the library folder exists and is non-empty without a shortlist, use `INDEX.md` and triage via local review or approved [Jev triage](./references/audit-and-direction.md#6-reference-selection-and-comparison) (`ref-triage.mjs`).
2. **Fill missing references.** Only when the private reference library folder is absent or empty, use the product's own domain material and note in `.recast/brief.md` that no local reference library was present. Reuse supplied links or ask once for 3–5 sites (`ref-capture.mjs`).
3. **Build from evidence.** Open 2–3 shortlisted matches live in a browser at desktop (1440) and mobile (390) (or all available). Record each [live study](./references/motion-and-feel.md#study-references-live) in `.recast/brief.md` (reasoning, structure, and detail; how to beat it, not copy it). Never copy look, branding, copy, or code. Without references, pick a [skeleton](./references/patterns-skeletons.md), [type and space](./references/patterns-type-space.md), and [motion](./references/patterns-motion.md); ban title-left/card-right heroes and system fonts.
4. **Prove the result.** Before saying done, compare against references at 1440 and 390 (`compare-sheet.mjs`; match/beat layout boldness, scale, typography and motion feel; without references use Phase 4 criteria). [Verify in motion](./references/motion-and-feel.md#6-verify-it-in-motion) (`motion-capture.mjs`: reduced motion + recording or frame sequence across scroll and key interactions on desktop and mobile). Check [slop traits](./references/slop-traits.md), write down in `.recast/brief.md` where it still looks like AI slop and where motion or UX still feels unconsidered or generic, then fix gaps or explicitly flag any remaining ones.

## Surface & Build Path

Three web surfaces (static logos, README banners, OG cards → `/emblem`):
- **New landing page, launch or showcase (`Persuade` / `Experience`)** → [landing pages](./references/persuade-pages.md) and work from it alone (existing ones use Phases 1–4 + `persuade-pages.md` in Phase 2).
- **App, dashboard, or tool (`Operate`)** → for new apps, pick style (`daylight-cards`, `workbench`, `telemetry` in [creative synthesis](./references/creative-synthesis.md)), theme, and primary task, then [app screens](./references/app-screens.md) and work from it alone (existing apps start at Phase 1).
- **Docs or catalog (`Read`)** → clarify reading vs browse focus and theme, then Phases 1–4.

**Build path** (for existing UI, `Operate`, and `Read` surfaces):
- **Redesign** replaces composition ([creative synthesis](./references/creative-synthesis.md#1-find-the-working-surface-new-apps-and-redesigns)); [feature fit check](./references/audit-and-direction.md#feature-fit) first, then keep behavior, content, brand, status meanings; leave `DESIGN.md` untouched until approved.
- **Polish only** keeps layout; fix affected controls directly.
- **Existing UI** or **approved design** → **Direct Code**.
- **No UI and no settled design** → **Design First (Design Before Code)** under `.recast/mockups/` ([design-before-code.md](./references/design-before-code.md)).

## Phase 1 — Audit

Read [audit and direction](./references/audit-and-direction.md); resume `.recast/brief.md` if present. Inspect docs, `DESIGN.md`, routes, callers, assets, keyboard, and unhappy states read-only. For existing UI, capture wiring once:

```sh
node <skill-dir>/scripts/slop-scan.mjs <ui-root> --before <snapshot> --json
```

Show prioritized findings (defects vs taste) before direction.

## Phase 2 — Direction & Scope

Apply [creative synthesis](./references/creative-synthesis.md#1-find-the-working-surface-new-apps-and-redesigns); show rendered screens, not text options. Ask trade-offs one at a time, map owners, read [craft recipes](./references/senior-craft-recipes.md) for tables, forms, overlays or motion, save a [QA plan](./references/stateful-qa-critic.md#3-prove-outcomes), and gate previews with `slop-scan.mjs` + `page-check.mjs`.

## Phase 3 — Build & Revise

- **Design First:** [design-before-code.md](./references/design-before-code.md) (`scripts/preview.mjs`); keep app code untouched until approved.
- **Direct Code / Redesign:** feature branch/worktree (no prod writes). Redesigns start with a **One-Screen Pilot**: verify **populated state** and **empty state** via local sample/fixture, compare before/after side by side, share **live preview** URL, and get **explicit approval** before remaining routes.
- **Feedback, resume or rollout:** follow the [revision loop](./references/revision-and-rollout.md#1-revision-loop-reread-after-compaction-or-resume).
- **Craft:** fix ladder (`1. Delete -> 2. Reuse accessible house controls -> 3. Native platform when it fits closed and open -> 4. Adjust value -> 5. Add only what is needed`). Discover existing project Select via shared UI exports and live callers (no blanket ban, no new dependency; check open menus). Keep the anchor as anti-drift reference. When the user names a library, link or asset, save it under Picks in `.recast/brief.md`. Ask permission before saving an approved design.

## Phase 4 — QA & Verdict

Run [stateful QA](./references/stateful-qa-critic.md) on `Operate`, `Read`, and existing-UI paths (standalone landings: `page-check.mjs --landing`; standalone apps: `app-screens.md#4-compare-and-verify`):

```sh
node <skill-dir>/scripts/slop-scan.mjs <ui-root> --kept <snapshot> --json
node <skill-dir>/scripts/page-check.mjs <page.html | http://localhost:PORT/route> [--landing]
node <skill-dir>/scripts/privacy-gate.mjs check-quality --plan <private-plan.json> --evidence <private-qa.json> --snapshot <snapshot> --json
```

Run 4-Pillar Validation and open-state reviews (`--manifest` when a reference library exists per the [coverage manifest](./references/revision-and-rollout.md#2-offline-reference-library-coverage-manifest)). With no reference, check the match: [landing pages](./references/persuade-pages.md) or [app screens](./references/app-screens.md) (primary task visible within 5 seconds, one distinctive trade shape doing a job, clear empty, error, and loading states). Report verdict (`PASS`/`FAIL`/`BLOCKED`/`UNVERIFIED`) and evidence. Work is never automatically uploaded or used to retrain models.

End with `Next:` naming blockers for `recast` QA, or on `PASS` `Next: verdict` / `/launch` (or `Next: Done` for audit/prototype-only).

*License & credits: MIT ([`LICENSE`](../../LICENSE), [`NOTICE.md`](../../NOTICE.md)); adapted from `heydamir/unslop` (CC-BY-4.0), `pbakaus/impeccable` (Apache-2.0), `google-labs-code/design.md` (Apache-2.0), and MIT works.*
