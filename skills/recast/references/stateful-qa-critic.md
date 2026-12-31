# Phase 4 -- Live QA and verdict

Test the running implementation against the audit and agreed direction. Check anti-drift fidelity by comparing the same route, state, theme and viewport with the last approved or liked render. Preserve the intended hierarchy, product details, copy, actions and motion. Keep captures private. Record any regression in a part the user wanted to keep.

## 1. All-route DOM and open-state checks

Probe every reachable route and tab on desktop (`1440x900`) and mobile (`390x844`) in each supported theme. Pass the printed expression directly to `page.evaluate(probe)` or equivalent and await the returned promise (raw CDP needs `awaitPromise: true`). Repeat on open controls.

`page-check` emulates OS preferences. Exit 0 means no detected defects. Read `verdict`, `problems` and `reviews`. The DOM probe’s `surface` estimates light or dark from the visible main background or body. A mismatch or `unknown` needs review. Use the app's theme control, verify the resulting state and colors, and rerun the probe. For an ambiguous background, inspect a representative opaque content surface. Record unsupported modes as out of scope and untested supported modes as unverified. Resolve native OS reviews separately.

```bash
# One command for a static page or a route that needs no login:
node <skill-dir>/scripts/page-check.mjs <page.html | http://localhost:PORT/route>

# Signed-in routes and open controls: print the browser IIFE (Playwright page.evaluate() or CDP):
node <skill-dir>/scripts/dom-audit.mjs --print
```

The probe checks these failure classes:
1. `overflow` (`scrollWidth > innerWidth + 1`)
2. `table-action-drift` (identical row actions drifting `> 1px` on X-axis) + `unpaginated-table` (`> 20` rows with no pagination) + **`mini-table-pagination`** (`1 / 1` pagination bar noise on `<= 10`-row tables)
3. `undersized-hit-targets` (`< 24px` desktop / `< 40px` mobile on `button`, `a[href]`, `[role="tab"]`, `[role="switch"]`, `[role="checkbox"]`, `[role="radio"]`, `summary`, and checkbox/radio inputs, accounting for `::after`/`::before` hit-slop and wrapping `<label>`)
4. **`low-contrast-control`** (WCAG 2.1 ratio `< 3.0:1` on enabled buttons, links, and tabs with alpha/opacity compositing over effective background)
5. **`low-contrast-text`** (WCAG 2.1 AA `< 4.5:1` normal / `< 3.0:1` large on visible body, subtitle, label, table cell, tab, and muted text, plus a `reviews` warning for thin `<= 14px` dark-mode text using `-webkit-font-smoothing: antialiased`)
6. **`truncated-topbar-control`** (`scrollWidth > clientWidth + 2` inside `<header>`/`<nav>` controls)
7. `native-title-tooltips` (`button[title]` / `a[title]` without `aria-describedby` / `data-tooltip`)
8. `inconsistent-tab-counts` (`>= 3` tabs mixing counted and uncounted labels)
9. `broken-images` (`naturalWidth === 0`)
10. **`unloaded-webfonts`** (declared `@font-face` rules that errored or left an actively used primary webfont family with zero loaded faces)
11. **`stuck-hidden-reveal`** (visible in-viewport headings, sections, or reveal containers stuck at `opacity: 0`)
12. **`svg-system-font-hero`** (large rendered `<svg>` hero/banner cards using generic OS system fonts for headline typography)
13. `page-size-spacing` checks the visible value-to-icon gap (`8px` minimum) or estimates native clearance using the widest option and a `16px` arrow allowance. `page-size-popup-theme` flags a large luminance reversal between trigger and open `aria-controls` popup. `page-size-option-contrast` flags enabled option text below `4.5:1` on measurable surfaces. Inspect deliberate inversions and native estimates on the target platform.
14. **`unloaded-css-image`** (a mask, background, or border image URL that fails to load; a failed mask hides the whole element, text included)
15. **`portal-theme-mismatch`** (an open menu, listbox or dialog mounted outside the app shell resolves theme colors differently). With no popup open it adds a review instead, so open them and rerun.
16. Marked art (`reviews` only): put `data-must-see="<name>"` on art that has to stay visible. The probe reports it when it is hidden or when less than half of it is visible because of a shift, clipping, or opaque content on top. Unmarked art is never checked.
17. **`indistinguishable-active-control`** (an active tab, radio, or pressed toggle in a group that lacks clear visual separation from its inactive siblings via fill contrast, border/underline, accent color, indicator bar, or inner checked mark).
18. **`mono-ui-chrome`** (`>= 3` distinct visible non-code UI prose labels rendered in uppercase wide-tracked monospace — use proportional sans for eyebrows, kickers, and UI chrome).
19. **`html-pill-cloud`** (`>= 6` static bordered or tinted pill chips packed into one non-nav container — trim to `<= 4–5` concise highlights or move specs to Docs).

*(On `--landing` runs, `page-check.mjs` also flags `landing-navbar-search`, `duplicate-hero-copy`, and `overlapping-hero-visuals` in `reviews`; across scroll stops and desktop→mobile live resize, `page-check.mjs` also checks `translucent-overlap`, `offscreen-clipped-element`, `cropped-media-aspect`, `bottom-clipped-reveal`, and `responsive-reflow-break`.)*

**Open-state gate:** `pass` covers detected issues only. Resolve `reviews` before sign-off. Check every distinct footer and other changed menu in the same theme/viewport matrix on each affected route. Tab to a visible focus ring, open by pointer and keyboard, inspect hover, active, selected, and disabled states, contrast, portal theme, clipping, and stacking. Rerun the probe while open. Arrow to another option, Escape without changing the value, reopen, and commit with Enter. Check focus return, Tab onward, outside dismissal, actual row count, page reset, and URL. Restore state after testing. Record route, theme, viewport, and outcome. Native OS menus can be absent from DOM and page captures. Test light and dark app themes against both OS appearances, especially a light app on a dark OS. Check option text against its actual background in each state. Inspect locally or report that check as pending.

---

## 2. 4-Pillar Validation (Flows, Accessibility, Responsiveness & Performance)

Run on the primary routes (Desktop `1440x900` + Mobile `390x844`, Light & Dark):
1. **Flows & Wiring:** `console.error === 0`, zero uncaught exceptions. After each action check that its result is inside the window, since closing a form or panel moves the page. Click filter/tab/sort/pagination/search controls and signature artifact interactions; confirm real DOM + URL param changes (persisting across reload and Back/Forward), 3-way empty/zero-match/error states, preserved confirmation flows (payments/approvals/irreversible actions stay protected), and zero undeclared CSS custom properties. Spot-check `js_palette_css_vars`: these have no CSS declaration and were excused only because a script builds variable names from an object with matching keys.
2. **Accessibility (A11y):** WCAG contrast (`>= 4.5:1` text, `>= 3.0:1` interactive controls/focus rings in Light+Dark and inverted dark panels); `Tab`/`Shift+Tab`/`Arrow`/`Enter`/`Escape` keyboard support with visible `:focus-visible`; modal focus trap & exact trigger focus return; semantic landmarks/labels; open-state picker parity across OS appearances; `prefers-reduced-motion` safety.
3. **Responsiveness, 30% Interruption & Break-It Stress Probes:**
   - **Mid-Flight Interruption (`30%` Reversal Check):** Open primary dropdown/popover/dialog, then close/Escape `~70-100ms` later (~30% into transition). Confirm smooth reversal without jumping to full open, never ignoring clicks, and `pointer-events: none` while closing so background clicks succeed immediately.
   - **Ephemeral Break-It Stress Probes (Reload Clean Immediately After):**
     - **Worst-case strings:** inject `"Aleksandra Wisniewska-Kowalczyk"` and `"bartholomew.fitzgerald@northwind-industries-holdings.example.com/workspaces/01a28f36"` into 1 heading, 1 table cell, and 1 badge/nav item. Assert `scrollWidth <= innerWidth`, child right edge contained, and trailing actions un-squished.
     - **Short-viewport 4x tall overlay:** open primary modal/drawer at `390x667` and `1280x600`, duplicate body 4x temporarily, assert all 4 edges stay inside viewport (catching Tailwind v4 double-translate centering bugs), close/submit stays reachable, and inner scroll container scrolls (`scrollTop` advances).
     - **Reload clean** before checking the final UI.
4. **Performance & Stability:** Verify zero layout shift (CLS) on button state changes (`inline-grid`), tab weight switches, skeleton-to-content reveals, and media (`aspect-ratio`); zero `transition: all` or `will-change: all`; Canvas 2D loops paused off-screen; stable domain ID keys + memoized derived table transforms; conditional pagination or virtualization on large datasets; lazy-loaded heavy below-the-fold libraries; perceived responsiveness `< 400ms`.

---

## 3. Prove outcomes

Before edits (or before QA for a review), save a private plan outside the repo. Carry the agreed flow IDs through revisions, including routes beyond the pilot. Give each check a unique ID, action, final browser URL and exact expected string from a known test state. Use safe fixture values and URLs free of credentials or tokens.

```json
{
  "target": "app",
  "flows": [
    {"id": "F1", "url": "http://localhost:3000/settings", "action": "Save display name and reload", "expected": "Updated"}
  ]
}
```

For a redesign add `"depth": "redesign"` to the plan. Then the evidence needs `"redesign": {"idea": "...", "before": "<capture>", "after": "<capture>", "layout_changed": true}` with two saved captures of the same route and size. Judge `layout_changed` from the images side by side, never from the diff.

When examples guided the design, add up to three to the plan as `"references": [{"id": "R1", "source": "Example name", "job": "Filter motion"}]`. Report each in the evidence as `{"id": "R1", "observed": "...", "motion": "...", "applied": "..."}`. Write `none` for `motion` only after trying the interaction.

Use `app` for the running HTTP(S) routes on the working branch. Use `prototype` only for an offline HTML revision with its `file:` URL. Keep prototype results separate. Start an app plan before implementation. Change scope only by agreement and never rebuild the plan from the report.

- Choose a non-default item and verify the opened record's ID. For project-scoped changes, edit A, switch to B, exercise the action there (including Undo when available), then return to A. Check each project's resulting IDs or values. For sorting, check the ordered row IDs.
- Exercise real input, reload, failure and retry. Verify saved values and visible records after reload, including their scope and source (fixtures or test service). Never perform a real payment, destructive operation, or external send for QA.
- With a Phase 1 snapshot, run `slop-scan.mjs <ui-root> --kept <snapshot>` and require `kept_check.dropped_count` = 0. Check for zero Wave-2 pile-up files and zero conditional row action drift. Review the final rendered screen for clipping, hierarchy, readable content, loaded webfonts, and state feedback. Run applicable build and project checks. Keep unrelated pre-existing failures visible.
- Record every required check. For untested items include the reason and the affected task. Count unresolved native menu reviews even if the probe returned `pass`. Treat an actual defect as a failure and an unavailable environment, missing permission, or tool as a blocker.

## 4. Report a verdict

Write a separate private evidence file outside the repo. Record each planned ID once. At the assertion, read `url` from the browser and `observed` from the actual result in the same format as `expected`. Use `null` for unknowns, `blocked` for concrete blockers and `unverified` for other gaps. Include only applicable project checks in `project_checks_pass`.

- In `theme_surfaces` map each supported mode to the verified surface. Use `unknown` for any unconfirmed result. A wrong theme after a requested switch also fails that flow.
- Record every changed select and modal tested in `keyboard`, in flow order. Use an empty array only when no such controls apply. Record stable values before and after keyboard selection of a different option. Check the associated result (such as row order) in `flows`.
- For each modal open from its trigger, Tab and Shift+Tab across both boundaries, close with Escape and check that focus returns to the exact trigger. Record a failed check even if the pointer flow worked.

```json
{
  "dom_audit_pass": true, "dom_issues_count": 0, "unresolved_reviews_count": 0,
  "wiring_dropped": 0, "wave2_pileup_files": 0,
  "project_checks_pass": true, "rendered_ui_pass": true,
  "theme_surfaces": {"light": "light", "dark": "dark"},
  "keyboard": {
    "selects": [{"before": "Recent", "expected": "Name", "observed": "Name"}],
    "dialogs": [{"tab_contained": true, "escape_closed": true, "focus_returned": true}]
  },
  "flows": [
    {"id": "F1", "url": "http://localhost:3000/settings", "observed": "Original", "pass": false}
  ],
  "accessibility_pass": true, "responsive_pass": true, "performance_pass": true,
  "blocked": [], "unverified": []
}
```

Run `node <skill-dir>/scripts/privacy-gate.mjs check-quality --plan <private-plan.json> --evidence <private-qa.json> --snapshot <snapshot> --json`. It checks coverage, URLs and measured outcomes locally. It cannot verify who collected the evidence or detect tasks omitted from the plan. Repeat missing checks in the browser.

- **FAIL** means a check exposed a defect. Fix within scope, repeat affected flows and regression checks, and evaluate updated evidence.
- **BLOCKED** means a concrete obstacle prevented verification. Name it and the checks it affects.
- **UNVERIFIED** means evidence is missing, invalid, or still needs review.
- **PASS** requires all checks to pass, zero open reviews, and no blockers or untested requirements.

When several apply, surface all remaining issues even if the overall verdict is FAIL. Report what changed, evidence for resolved findings, what still needs work, and deferred scope.

---

*License & modifications: Original prose is MIT-licensed ([`LICENSE`](../../../LICENSE)). Modified/adapted elements from `pbakaus/impeccable` (`Copyright 2025 Paul Bakaus`, Apache-2.0), `emilkowalski/skills` (MIT), and `Leonxlnx/taste-skill` (MIT) retain their original licenses — see [`NOTICE.md`](../../../NOTICE.md).*
