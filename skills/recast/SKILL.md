---
name: recast
description: "Audit and improve an existing UI, originate a bespoke visual direction from first principles, redesign a product, polish UX and motion, or build an interactive HTML prototype before coding. Use for frontend design, art direction, accessibility, design systems, bespoke data visualization, app flows, and live browser QA."
---

# Recast

Use one flow for landing pages, apps and reading surfaces. The short briefs apply the same four steps directly. For existing UI, carry the decisions through the audit, direction, implementation and QA phases below.

Work in the user's language. Honor explicit scope and format first. Audit-only and QA-only requests stop at findings. A prototype-only request stops at the tested prototype. Never claim app QA from a prototype.

**Clarify surface and style before building when the request is open or vague.** First check `.recast/brief.md` and `DESIGN.md` so settled choices are never re-asked. Asking one short multiple-choice round beats guessing and rebuilding. Use the client's interactive multiple-choice tool when available, or short numbered options with a recommended default first. Skip anything the user already answered, settled with a reference or existing UI, or explicitly delegated ("just build it / you pick").

## Four steps for every page or screen

1. **Check the library.** Read `.recast/references/` and `~/.recast/references/` via `INDEX.md` and its surface shortlist. If the library folder exists and is non-empty without a shortlist, use `INDEX.md` and triage it. Use [Jev triage](./references/audit-and-direction.md#6-reference-selection-and-comparison) (`ref-triage.mjs`) when available and approved, otherwise review locally.
2. **Fill missing references.** Only when the private reference library folder is absent or empty, start with the product's own domain material and note in `.recast/brief.md` that no local reference library was present. Reuse supplied links or ask once for 3–5 sites in the clarification round. Capture user-named sites or HTML with `ref-capture.mjs`. Continue without examples if declined or delegated.
3. **Build from evidence.** Open 2–3 shortlisted matches **live in a browser at desktop (1440) and mobile (390)**, or the available examples if fewer. Record each [live study](./references/motion-and-feel.md#study-references-live) in the brief with reasoning, structure, and detail and how to beat it, not copy it. Adapt skeleton, scale, typography and motion. Replace 100% of reference content with the product's own material. Never copy the look, branding, copy or code. Without references, choose a [skeleton](./references/patterns-skeletons.md), [type and space](./references/patterns-type-space.md) and [motion](./references/patterns-motion.md). Ban the default title-left/card-right hero and system fonts.
4. **Prove the result.** Before saying done, when references exist, compare against references at 1440 and 390 with `compare-sheet.mjs` (skip `compare-sheet.mjs` when building without references and check the surface-specific criteria in Phase 4). [Verify in motion](./references/motion-and-feel.md#6-verify-it-in-motion) using `motion-capture.mjs` including reduced motion and a recording or frame sequence across scroll and key interactions on desktop and mobile. Match or beat each reference in layout boldness, scale, typography and motion feel. Check [slop traits](./references/slop-traits.md), write down in `.recast/brief.md` where it still looks like AI slop and where motion or UX still feels unconsidered or generic. Fix gaps and recapture or explicitly flag any remaining gaps as unresolved.

## Choose the surface and build path

**Group the request into one of four surfaces** (if vague — e.g. "build something for a coffee shop" — ask which surface first):

- **New landing page, launch or showcase (`Persuade` / `Experience`)** → read [landing pages](./references/persuade-pages.md) and work from it alone. Lock a style and visitor action, then build directly. For an **existing** landing page or showcase, use the build path below and Phases 1–4 and apply [landing pages](./references/persuade-pages.md) in Phase 2.
- **App, dashboard, console or store tool (`Operate`)** → for a **new** app with no existing UI or settled design, ask one compact multiple-choice batch covering **style/density** (`daylight-cards` daylight editorial panels, `workbench` mineral-steel master-detail, or `telemetry` obsidian ops bento — defined in [creative synthesis](./references/creative-synthesis.md)), **theme** (`light`, `dark`, or `both`), and **primary task** when unclear. Then read [app screens](./references/app-screens.md) and work from it alone. When the user approves the preview for a real codebase, continue at Phase 3. For an **existing** app redesign, audit first in Phase 1 and resolve open direction choices in Phase 2.
- **Docs, editorial site or catalog (`Read`)** → when new, clarify reading vs browse/search/filter focus and theme; then follow Phases 1–4.
- **Static brand asset (`Asset`)** → logos, banners, OG cards and repo headers → use [brand assets](./references/brand-assets.md) directly.

**Choose the build path from the repo** (for existing UI, `Operate`, and `Read` surfaces; state the default and why):

- **Redesign** (the user asks for a redesign, or says the UI looks dated, ugly, generic or like AI) replaces the composition. Follow the [redesign flow](./references/creative-synthesis.md#1-find-the-working-surface-new-apps-and-redesigns). The current look, including visual rules in `DESIGN.md`, is the *before*, not a limit. Keep behavior, content, brand name and the meaning of status colors, plus anything the user said they like. Leave the `DESIGN.md` file unchanged until the user approves the result.
- **Polish only** keeps the layout and identity. Fix the affected frontend controls or states directly (skip surface/style questions).
- **Existing UI** or **approved design** (even for a new app) → **Direct Code**. Try unsettled details in real components. An approved HTML preview is a visual reference for implementation.
- **No UI and no settled design** → **Design First (Design Before Code)** with interactive offline HTML. Also use it on explicit request. For a radical alternative that cannot be tried cheaply in place, explain the translation cost and get agreement before switching paths. A reference file alone is not a request for another mockup.

## Phase 1 — Audit the existing experience

Read [audit and direction](./references/audit-and-direction.md). If `.recast/brief.md` exists, continue from it. Recover the task, prior decisions and supplied references from the conversation. Inspect product docs, `DESIGN.md`, routes, live callers and shared controls. Open real project assets, fonts and rendered references. Keep sibling repos opt-in. Test responsive layout, keyboard, loading, empty, failure, success and interruption. Capture the starting screen privately at comparable sizes. Leave app files untouched and label source-only observations.

For a new surface, establish the task, content, states and constraints. Skip checks for nonexistent source or routes. For existing UI, record wiring before edits.

From the project root, substitute the installed skill path, UI source root and a fresh private temporary file. Keep the snapshot through QA.

```sh
node <skill-dir>/scripts/slop-scan.mjs <ui-root> --before <snapshot> --json
```

This records wiring, never a visual baseline. Preserve handlers, routes, IDs, test hooks, form names, API behavior, permissions, required confirmations, and real product content.

**Show the audit before asking for a direction.** Give prioritized findings, including what's still broken. Connect location and evidence -> user impact -> applicable standard or heuristic -> proposed fix -> observable acceptance check. Keep a checklist with stable IDs, including deferred items and evidence gaps. Separate defects from aesthetic choices. Don't bury a broken core flow under polish.

## Phase 2 — Recommend a direction and agree on scope

1. Apply the brief and user choices, then follow [find the working surface](./references/creative-synthesis.md#1-find-the-working-surface-new-apps-and-redesigns). **Show directions as rendered screens, never as text options.** Recommend one. When the user is away or says to just build it, pick it yourself and continue. For polish or a settled design, preserve the agreed composition.
2. Ask only about a material unresolved trade-off, one decision at a time. Explain the alternatives on the user's screen and recommend one. Skip answered or delegated questions. Get approval of nontrivial scope before edits. Never infer approval from silence.
3. Map changes to owners using [craft recipes](./references/senior-craft-recipes.md). Before editing, save a [QA plan](./references/stateful-qa-critic.md#3-prove-outcomes) covering each agreed flow and route. When redesigning an existing landing page also apply [landing pages](./references/persuade-pages.md). For app screens use the control and behaviour tables in [motion and feel](./references/motion-and-feel.md) (sections 4 and 5).

**Every preview** (including inline visuals and revisions) must pass the [render and visual review](./references/creative-synthesis.md#6-choreography--mandatory-render-and-look-gate). Run `slop-scan.mjs` and `page-check.mjs` on the relevant source and page. Inspect desktop and mobile captures. Try the primary task by pointer and keyboard, including changed selects and dialogs. Resolve defects before presenting.

## Phase 3 — Build and revise in place

**Design First only.** Follow [design-before-code](./references/design-before-code.md) and its **Full `r01` Ready Gate**. Open the interactive revision under `.recast/mockups/` or the requested single file via `scripts/preview.mjs`. For prototype-only work stop at the tested preview. Otherwise revise and reopen until explicitly approved for implementation. Keep app code, dependencies and `DESIGN.md` untouched during review.

**Before frontend edits**, inspect Git status and the intended base. For a redesign use a new feature branch or isolated worktree by default. Respect a designated task branch, preserve unrelated work and never reset or stash it. If Git is unavailable, disclose that and isolate edits. No production writes, real sends or deploys.

**Direct Code and polish skip HTML.** Preview, revise and test the app on the working branch. If blocked, share the blocker and runnable path. Only redesigns need the rollout checkpoint below.

1. Build a **One-Screen Pilot** on the highest-impact real route with its shell and interactions. Reuse shared primitives and keep visual changes local to the pilot.
2. For data-dependent screens verify a **populated state** and the **empty state**. Trace the visible content to the actual response. If local data is missing, use an existing local sample or a reversible, clearly labeled fixture matching the contract. Verify the user can see it at the shared URL after reload. Never import production data just to fill a preview. If unavailable, identify what remains unverified.
3. **For a redesign, put the before and after captures side by side** at the same size. If the regions, their proportions and the main visual are the same, it is polish. Rework the composition before showing it. Fixed defects, new icons, radii and colors don't count.
4. Share the **live preview** URL and one task to try. Keep revisions on that route. Get **explicit approval** of the rendered direction before extending shared styles or implementing remaining routes. Honor prior rollout approval or explicit delegation. If the user finds the pilot too small a change or asks for every screen, build all of them in the next round. Liking a preview alone does not authorize app edits.

### Revision loop

Long sessions lose earlier instructions. Reread this loop and the brief after a context summary or resume. For each round of feedback:

1. **Fix what was named and keep what was liked.** "Too plain" asks for stronger content, scale or color. "Too busy" asks for clearer priority. Deleting elements alone answers neither.
2. **Give every metric, label and icon a job.** Name the decision it helps with or replace it. Use one icon library. Skip tinted icon boxes and the same icon on every row. Show people with [avatars](./references/senior-craft-recipes.md), not initials.
3. **Try real volume.** Check 1, 10 and 80 items plus the longest real name in every view the user can switch to.
4. **After a color or theme change**, open the menus, dialogs and drawers in each theme and visit every changed route. Look for leftovers of the old palette.
5. **Read all of `kept_check.summary`** from `slop-scan.mjs --kept`. Resolve its findings or say why one stays.
6. **Treat a new endpoint or access rule as backend work.** Build it with a test for a user who must not see the data (use `forge` when installed). Get an independent review (`verdict` when installed) before commit.

**When the user names a library, link or asset**, even in passing, save it under Picks in `.recast/brief.md` with when to use it. Check Picks before choosing icons, avatars, fonts or images.

**Save approved references (opt-in only).** Ask permission before saving an approved design as a reusable example. Keep a clean capture and a short note about its role in the Git-excluded project library. Leave the global library read-only.

**One screen per session.** Update `.recast/brief.md` after each approval. When a screen is approved and checked, recommend a new session for the next one and give its opening line, such as `/recast continue from .recast/brief.md`.

Keep the chosen anchor as the anti-drift reference. Carry only approved layouts, tokens, assets and motion into real state and components. Preserve unrelated design decisions. Never port placeholder metrics or prototype handlers.

- Use the fix ladder. 1. Delete clutter/duplication -> 2. Reuse accessible house controls -> 3. Native platform when it fits closed and open -> 4. Adjust the exact value -> 5. Add only what the task needs.
- Discover existing project Select components through shared UI exports and live callers. Prefer an accessible match, with a native fallback when appropriate (no blanket ban, no new dependency). Check the open menu too.
- At rollout update shared primitives first. Run lint and typecheck early. Cover selected routes, table action alignment, conditional pagination, sorting, races, real confirmations, focus and reduced motion. Run project lint, typecheck, tests and build where defined.

## Phase 4 — QA and verdict

Run [stateful QA](./references/stateful-qa-critic.md) on **every** `Operate`, `Read`, and existing-UI path (new standalone landing pages use `page-check.mjs --landing` per [landing pages](./references/persuade-pages.md), new standalone app previews use [app screens](./references/app-screens.md#4-compare-and-verify), and static assets use [brand assets](./references/brand-assets.md)). For existing UI, reuse the original source root and wiring snapshot.

```sh
node <skill-dir>/scripts/slop-scan.mjs <ui-root> --kept <snapshot> --json
node <skill-dir>/scripts/page-check.mjs <page.html | http://localhost:PORT/route> [--landing]
```

`page-check.mjs` probes both OS preferences, widths, words covered by art, touch and motion. `--landing` adds pacing, scroll response and press feedback for long pages. Inspect its reviews even on exit 0. Verify each supported theme in the app. On signed-in routes or when blocked, use `dom-audit.mjs --print` in the host browser and record any remaining coverage gaps.

Complete step 4, resolve DOM and open-state reviews, and run 4-Pillar Validation against the full plan. With no reference, check surface-specific criteria: for landing pages use [landing pages](./references/persuade-pages.md); for dashboards and app screens use [app screens](./references/app-screens.md) (primary task visible within 5 seconds, one distinctive trade shape doing a job, and clear empty, error, and loading states).

Run `node <skill-dir>/scripts/privacy-gate.mjs check-quality --plan <private-plan.json> --evidence <private-qa.json> --snapshot <snapshot> --json` before each commit. When a reference library is non-empty, pass `--manifest <manifest.json>` built and updated offline with `ref-triage.mjs manifest` / `record` (exhaustive by default; partial audits require `--partial --reason "<text>"` on each check, and audit-only runs use `privacy-gate.mjs check-coverage`). Partial checks are allowed only when the user accepts a sample, and "all" or "every" means an exhaustive check. Omit `--snapshot` when there is none. Later edits make the result stale, and `--kept` reports that. Fix in-scope failures and rerun affected checks and regressions. Report the target, latest verdict (PASS, FAIL, BLOCKED or UNVERIFIED), evidence and deferred scope. Work is never automatically uploaded or used to retrain models.

End with `Next:` naming remaining blockers to fix before re-running `recast` QA when FAIL/BLOCKED/UNVERIFIED; once QA reports PASS, `Next: verdict` (independent code-review skill) or `Next: /launch` when those skills are installed, or a plain next-step summary when running `recast` standalone; or `Next: Done` for audit/prototype-only requests.

*License, modifications & credits: Original code and prose authored for the Hanster Suite (including `recast`) are MIT-licensed under [`LICENSE`](../../LICENSE) — see [`NOTICE.md`](../../NOTICE.md). This file includes modified/adapted concepts from third-party works that retain their original licenses: [heydamir/unslop](https://github.com/heydamir/unslop) (`@heydamir`, [CC-BY-4.0](https://creativecommons.org/licenses/by/4.0/), not re-licensed as MIT); [pbakaus/impeccable](https://github.com/pbakaus/impeccable) (`Copyright 2025 Paul Bakaus`, [Apache-2.0](https://www.apache.org/licenses/LICENSE-2.0)); [google-labs-code/design.md](https://github.com/google-labs-code/design.md) ([Apache-2.0](https://www.apache.org/licenses/LICENSE-2.0)); and MIT-licensed works credited in [`NOTICE.md`](../../NOTICE.md) (including full license texts and modification summaries).*
