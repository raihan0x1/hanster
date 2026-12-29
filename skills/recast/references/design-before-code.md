# Design Before Code

Use only for Design First. The user should try the actual proposed flow, typography, signature artifact, and motion in a browser, request changes in chat, and reopen revisions beside the conversation. Keep production code, dependencies, and project design docs untouched during review.

Before `r01`, follow [reference selection](./audit-and-direction.md#6-reference-selection-and-comparison) for library triage or user-named captures. Open chosen references live in a browser at desktop (1440) and mobile (390). Record the [live study](./motion-and-feel.md#study-references-live) and how to beat them, not copy them. Adapt structure and timing with 100% new content. In `.recast/brief.md` lock **Skeleton ID** and **Scale & Motion Tokens**. Without references use a [skeleton](./patterns-skeletons.md), [type and spacing](./patterns-type-space.md) and [motion](./patterns-motion.md). Ban the default title-left/card-right hero and system fonts.

## 1. Keep review files local

Work from the project root. Choose the review location once.

- By default use a fresh private `.recast/mockups/<run-id>/r01/` and sibling revisions (`r02/`, `r03/`). Preserve old revisions.
- If the user wants one file, use **`.recast/index.html`**. Open directly on the product with working in-page navigation. Inline the shared styles, classic scripts, assets and local fonts. Revise the same file and reload the same preview. Preserve user edits and check ownership before replacing an unrelated file.
- If the user asked for a page in a plain folder, that folder is the review location. `preview.mjs` opens any HTML file of the project.

Check for symlink escapes before writing. Use `git check-ignore` and `git rev-parse --git-path info/exclude` in Git. If needed append only the chosen local exclusion (`/.recast/mockups/`, `/.recast/index.html` or `/.recast/brief.md`) once and verify it. Never stage previews, expose actual records, use external hosting or edit tracked ignore rules.

Before choosing the file layout, check the host:

1. **Validator:** find the host's own validator (theme linter, schema, manifest check). Run it on a minimal sample now and on every revision. If there is none, say so.
2. **Limits:** look up its size and element limits (file bytes, node count, allowed tags and attributes). Record them with the current usage of each revision.
3. **Preview pane:** for a folder preview, try an HTML page plus a sibling script in the user's pane. If the sibling fails, inline all assets in the revision entry.

For the default folder layout, open a single screen directly. Share local assets across multiple routes.

```text
.recast/mockups/<run-id>/r01/
├── index.html      # Hub navigator linking every page + route status (or direct screen for 1 route)
├── fonts/          # Bundled local .woff2 font files (zero CDN, zero system-font fallback)
├── tokens.css      # @font-face + OKLCH/color-mix Light & Dark parity tokens, --panel tokens, scale, spacing
├── shared.css      # App shell, asymmetric grids, buttons, tables, forms, modals, --ease-out, @starting-style
├── motion.js       # Theme toggle (double-rAF flush), modals/drawers, sliding tabs, instant tooltips, toast, Cmd+K, signature artifact
└── <page>.html     # 1 file per in-scope page using realistic domain copy & data extracted in Phase 1
```

---

## 2. Full `r01` Ready Gate (Strict Mockup Rules)

Complete all five criteria on `r01` **before** presenting it. An explicit request for all pages takes precedence over batching.

1. **Zero CDN & Bundled Local `.woff2` Fonts:** Make zero network requests so double-clicking over `file://` works offline. Bundle real `.woff2` files from the project, installed packages or local caches. In a folder use `./fonts/`, `@font-face` in `tokens.css` and classic `<script src="./motion.js" defer></script>`. In one file embed font data and inline the same CSS and script. Avoid ES modules and `fetch()` over `file://`. Verify `document.fonts` reports loaded faces with zero `unloaded-webfonts` issues so `r01` never degrades silently to OS system or `Menlo` fallback fonts.
2. **Complete In-Scope Page Coverage:**
   - **Small and medium projects (`<= 6` routes):** Build **every** in-scope page on `r01` with complete navigation links and working subpage flows (never ship 1 fleshed-out route alongside empty stubs). For a single file use the proposed app navigation. For a folder with multiple routes add the hub navigator.
   - **Large apps (`> 6` routes/pages):** By default group routes by task and layout. Start with 4–6 representative working pages. List pending routes in the handoff, keeping dead links out of the preview. Agree on further batches or get explicit approval to implement remaining routes.
3. **Sanitized Realistic Product Truth.** Use authentic navigation labels, density, table columns and sanitized realistic placeholder values based on the brief or audit. Identify sample metrics and simulated actions in the preview. Exclude live user data, secrets, tokens and invented product claims.
4. **Working interactions on `r01`.** Implement the chosen visual direction and controls needed for the agreed task. Include responsive states, light and dark when supported, focus, motion and reduced motion. Match the app’s keyboard behavior. Test a different selection with Arrow and Enter, then test modal focus containment, Escape and focus return. Never pad static editorial screens with fake dashboard widgets or hand-coded `<svg>` heroes outside the [vector-only host exception](./creative-synthesis.md#vector-only-hosts). Preserve required confirmation flows (`ConfirmDialog`), table action slot alignment, and pagination geometry.
5. **Pre-presentation review.** Run `slop-scan.mjs` on the revision and `dom-audit.mjs --print` in a browser at 1440×900 and 390×844 in each supported theme. Inspect both widths against [creative synthesis](./creative-synthesis.md) and the [slop traits](./slop-traits.md). Resolve Wave-2 clusters, font, image, contrast, reveal, overflow and hit-target failures.
   - Compare `r01` against the shortlisted references recorded in `.recast/brief.md` using `compare-sheet.mjs` at both widths and note where it still looks like AI slop. With no reference, apply the surface-specific criteria in [landing pages](./persuade-pages.md) for landing pages or [app screens](./app-screens.md) for app screens. Exercise core paths, links, keyboard, interrupted motion, and empty/error states.
   - [Verify it in motion](./motion-and-feel.md#6-verify-it-in-motion) with `motion-capture.mjs` including reduced motion. Compare the recording or frame sequence across scroll and key interactions on desktop and mobile with the reference notes. Record where motion or UX still feels unconsidered or generic. Fix and retest, or explicitly flag unresolved gaps. This verifies the prototype only.

---

## 3. Open the revision

Use the chosen entry path in the commands below, including `.recast/index.html` for a single file. Pick **one** surface, honoring the user's preference. Always provide a clickable absolute file link, revision number, suggested action to try, and known simulation limits. Keep chat and preview visible together where possible.

| Environment | How to open |
|---|---|
| Agent app with an embedded preview | Run `node "<skill-dir>/scripts/preview.mjs" ".recast/mockups/<run-id>/r01/index.html" --describe` to obtain the encoded file URL, then open it in the host's own side panel if it supports local HTML and relative assets. Use the actual available preview tool. Never upload files to get a preview. |
| Local terminal or unavailable embedded preview | Run the same command without flags to request the default browser via macOS `open`, Linux `xdg-open`, or the Windows URL handler. |
| Remote, headless or opener unavailable | Use `--describe` and give the local path plus a way to open the whole folder on the user's machine. A `link-only` result means no browser was launched. |

A launch request does not prove the user sees the page. On error give the path and reason. Avoid duplicate tabs and do not replace a user's unrelated browser page.

## 4. Revise and hand off

- Invite the user to try a concrete task. For a prototype-only request deliver the tested preview and stop. Otherwise ask what to revise or whether to implement this revision. Wait for explicit approval.
- Apply the [Keep / Change / Avoid note](./audit-and-direction.md) to each change. For folder previews copy only editable local assets (including `./fonts/`) to the next revision. For a single file update it in place. Check affected screens, interactions and screenshots again. State what changed and why. Reuse the same preview pane. Get the new URL with `--describe` and confirm that pane still shows this run before navigating it.
- After **explicit approval of this revision for implementation**, record scope, interactions and limitations in the revision's `_approved/` directory or the conversation for a single file. Revisions invalidate earlier approval.
- Return to Phase 3 for the frontend branch and translation to real components. Keep local review files unless the user requests cleanup.

---

*License: MIT-licensed ([`LICENSE`](../../../LICENSE); see [`NOTICE.md`](../../../NOTICE.md)).*
