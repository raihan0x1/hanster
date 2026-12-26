---
name: recast
description: "Audit and improve an existing UI, originate a bespoke visual direction from first principles, redesign a product, polish UX and motion, or build an interactive HTML prototype before coding. Use for frontend design, art direction, accessibility, design systems, bespoke data visualization, app flows, and live browser QA."
---

# Recast

Audit the actual task, choose the shortest path to a working preview, refine it with the user, then prove the result in a browser.

Work in the user's language. Honor explicit scope and format first. Audit-only and QA-only requests stop at findings. A prototype-only request stops at the tested prototype. Never claim app QA from a prototype. For static logos, banners and repo assets use [brand assets](./references/brand-assets.md) directly.

**Choose the path from the brief and repo before proposing visuals.** State the default and why. Skip the path interview when the evidence settles it.

- **Polish only** keeps the layout and identity. Fix the affected frontend controls or states directly.
- **Existing UI** or **approved design** (even for a new app) → **Direct Code**. Try unsettled details in real components. An approved HTML preview is a visual reference for implementation.
- **No UI and no settled design** → **Design First (Design Before Code)** with interactive offline HTML. Also use it on explicit request. For a radical alternative that cannot be tried cheaply in place, explain the translation cost and get agreement before switching paths. A reference file alone is not a request for another mockup.

## Phase 1 — Audit the existing experience

Read [audit and direction](./references/audit-and-direction.md). Recover the task, prior decisions and supplied references from the conversation. Inspect product docs, `DESIGN.md`, routes, live callers and shared controls. Open real project assets, fonts and rendered references. Keep sibling repos opt-in. Test responsive layout, keyboard, loading, empty, failure, success and interruption. Capture the starting screen privately at comparable sizes. Leave app files untouched and label source-only observations.

For a new surface, establish the task, content, states and constraints. Skip checks for nonexistent source or routes. For existing UI, record wiring before edits.

From the project root, substitute the installed skill path, UI source root and a fresh private temporary file. Keep the snapshot through QA.

```sh
node <skill-dir>/scripts/slop-scan.mjs <ui-root> --before <snapshot> --json
```

This records wiring, never a visual baseline. Preserve handlers, routes, IDs, test hooks, form names, API behavior, permissions, required confirmations, and real product content.

**Show the audit before asking for a direction.** Give prioritized findings, including what's still broken. Connect location and evidence -> user impact -> applicable standard or heuristic -> proposed fix -> observable acceptance check. Keep a checklist with stable IDs, including deferred items and evidence gaps. Separate defects from aesthetic choices. Don't bury a broken core flow under polish.

## Phase 2 — Recommend a direction and agree on scope

1. Reuse the user's choices. For an open design, use [creative synthesis](./references/creative-synthesis.md) to recommend one original composition grounded in the product. Name what stays, what changes and the task it improves. For polish or a settled design, preserve the agreed composition.
2. Ask only about a material unresolved trade-off, one decision at a time. Explain the alternatives on the user's screen and recommend one. Skip answered or delegated questions. Get approval of nontrivial scope before edits. Never infer approval from silence.
3. Map agreed changes to owners and acceptance checks using [craft recipes](./references/senior-craft-recipes.md). For landing pages, launches and product stories read [persuade pages](./references/persuade-pages.md) and render its worked example first.

**Every preview** (including inline visuals and revisions) must pass the [render and visual review](./references/creative-synthesis.md#5-choreography--mandatory-render-and-look-gate). Run `slop-scan.mjs` and `page-check.mjs` on the relevant source and page. Inspect desktop and mobile captures. Try the primary task by pointer and keyboard, including changed selects and dialogs. Resolve defects before presenting.

## Phase 3 — Build and revise in place

**Design First only.** Follow [design-before-code](./references/design-before-code.md) and its **Full `r01` Ready Gate**. Open the interactive revision under `.recast/mockups/` or the requested single file via `scripts/preview.mjs`. For prototype-only work stop at the tested preview. Otherwise revise and reopen until explicitly approved for implementation. Keep app code, dependencies and `DESIGN.md` untouched during review.

**Before frontend edits**, inspect Git status and the intended base. For a redesign use a new feature branch or isolated worktree by default. Respect a designated task branch, preserve unrelated work and never reset or stash it. If Git is unavailable, disclose that and isolate edits. No production writes, real sends or deploys.

**Direct Code and polish skip HTML.** Targeted polish needs no rollout checkpoint. Use this sequence for a redesign.

1. Build a **One-Screen Pilot** on the highest-impact real route with its shell and interactions. Reuse shared primitives and keep visual changes local to the pilot.
2. For data-dependent screens verify a **populated state** and the **empty state**. Trace the visible content to the actual response. If local data is missing, use an existing local sample or a reversible, clearly labeled fixture matching the contract. Verify the user can see it at the shared URL after reload. Never import production data just to fill a preview. If unavailable, identify what remains unverified.
3. Open and share a **live preview** with one task to try. If blocked, give the blocker and runnable path. Revise in place. Get **explicit approval** of the rendered direction before extending shared styles or implementing remaining routes. Honor prior approval for that rollout or explicit delegation. Liking a preview alone does not authorize app edits.

Keep the chosen anchor as the anti-drift reference. Carry only approved layouts, tokens, assets and motion into real state and components. Preserve unrelated design decisions. Never port placeholder metrics or prototype handlers.

- Use the fix ladder. 1. Delete clutter/duplication -> 2. Reuse accessible house controls -> 3. Native platform when it fits closed and open -> 4. Adjust the exact value -> 5. Add only what the task needs.
- Discover existing project Select components through shared UI exports and live callers. Prefer an accessible match, with a native fallback when appropriate (no blanket ban, no new dependency). Check the open menu too.
- At rollout update shared primitives first. Run lint and typecheck early. Then cover selected routes, table action alignment, conditional pagination, sorting, race handling, real confirmations, focus, and reduced motion as applicable. Run project lint, typecheck, tests, and build where defined.

## Phase 4 — QA and verdict

Go directly to [stateful QA](./references/stateful-qa-critic.md) after implementation on **every** path. If there was a baseline, run the wiring check against the same source root and original snapshot.

```sh
node <skill-dir>/scripts/slop-scan.mjs <ui-root> --kept <snapshot> --json
node <skill-dir>/scripts/page-check.mjs <page.html | http://localhost:PORT/route>
```

`page-check.mjs` probes both OS preferences, widths, touch and motion. Inspect its reviews even on exit 0. Verify each supported theme in the app. On signed-in routes or when blocked, use `dom-audit.mjs --print` in the host browser and record any remaining coverage gaps.

Review the final rendered UI visually, resolve DOM and open-state reviews, and perform 4-Pillar Validation on live flows, accessibility, responsiveness, and performance. Retest the audit checklist on the running result. A build or clean DOM alone cannot prove that a button works.

Run `node <skill-dir>/scripts/privacy-gate.mjs check-quality --evidence <private-qa.json> --json` with real observations. Report PASS, FAIL, BLOCKED, or UNVERIFIED with evidence, remaining problems, and deferred scope. Fix failures within scope, rerun affected checks and regressions, then report the latest verdict. Only PASS counts as passing. Work is never automatically uploaded or used to retrain models.

End with `Next:` naming remaining blockers to fix before re-running `recast` QA when FAIL/BLOCKED/UNVERIFIED; once QA reports PASS, `Next: verdict` (independent code-review skill) or `Next: /launch` when those skills are installed, or a plain next-step summary when running `recast` standalone; or `Next: Done` for audit/prototype-only requests.

*License, modifications & credits: Original code and prose authored for `recast` are MIT-licensed under [`LICENSE`](./LICENSE) (scoped strictly to Recast -- see [`NOTICE.md`](./NOTICE.md); other skills in this repository are not covered by `skills/recast/LICENSE`). This file includes modified/adapted concepts and phrasing from third-party works that retain their original licenses: [heydamir/unslop](https://github.com/heydamir/unslop) by Damir Sokolovsky (`@heydamir`, [CC-BY-4.0](https://creativecommons.org/licenses/by/4.0/), not re-licensed as MIT); [pbakaus/impeccable](https://github.com/pbakaus/impeccable) (`Copyright 2025 Paul Bakaus`, Apache-2.0 -- full text in [`LICENSES/Apache-2.0.txt`](./LICENSES/Apache-2.0.txt)); [google-labs-code/design.md](https://github.com/google-labs-code/design.md) (Apache-2.0); and MIT-licensed repositories [emilkowalski/skills](https://github.com/emilkowalski/skills), [Dammyjay93/interface-design](https://github.com/Dammyjay93/interface-design), [jakubkrehel/skills](https://github.com/jakubkrehel/skills), [Trystan-SA/product-engineer-skills](https://github.com/Trystan-SA/product-engineer-skills), and [Leonxlnx/taste-skill](https://github.com/Leonxlnx/taste-skill). Full copyright notices, modification summaries, and license texts are in [`NOTICE.md`](./NOTICE.md).*
