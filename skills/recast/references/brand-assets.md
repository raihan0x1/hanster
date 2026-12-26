# Static Brand & Repo Visual Assets

Load this branch directly for **static visual assets** — logos, repository emblems, README banners (`1600x400`), Open Graph social preview cards (`1280x640`), avatars, and mascots. Skip interactive web-UI phases and tooling (`dom-audit.mjs`, `page-check.mjs`, `slop-scan.mjs`, pagination/skeletons, and `.recast/mockups/`), while keeping [creative-synthesis.md](./creative-synthesis.md)'s **Subtractive Slop Kill Gate** active (no corner neon glows, pill + ALL-CAPS eyebrows, chip strips, or duplicated host metadata).

**Standard deliverables:**
- **Emblems, logos, avatars & mascots:** transparent die-cut PNG/WebP sized cleanly for small UI and high-DPI display.
- **README banners (`1600x400`):** matching Light and Dark variants (rendered at 2x Retina) paired via `<picture>` / `prefers-color-scheme`.
- **Open Graph social preview cards (`1280x640`):** high-contrast single frame legible at thumbnail scale inside link cards.

---

## 1. Product-Truth Concept Check First

Before generating art or composing a layout, read the project's actual README, CLI commands, public API, or architecture to verify what the product really does.

- Never reduce a multi-capability tool or platform to one narrow example, sub-feature, or generic mascot.
- Anchor the mark in the product's real job and physical metaphor — or commit to a pure typographic wordmark when an illustration adds noise instead of meaning.

---

## 2. Authentic Artwork Over Hand-Coded `<svg>` Hero Slop

- **Reserve hand-coded `<svg>`** strictly for small geometric UI icons, path wordmarks, 1px structural hairlines, and data-driven charts (except on [vector-only hosts](./creative-synthesis.md#vector-only-hosts)).
- **Never fake painterly or photographic depth** with hand-coded `<svg>` gradients, and never paste flat dark rounded app-icon boxes on top of painted or photographic grounds.
- **Generate die-cuttable source art:** render artistic emblems, illustrations, and mascots with a real image generator isolated on a **flat solid `#FFFFFF` background**, with **generous ~15% padding** on all sides and **zero background drop shadow** (no vignette, floor shadow, or gradient backdrop) so the subject extracts cleanly.

---

## 3. Sibling Cohesion (Multi-Repo & Multi-Product Suites)

Only unify across sibling projects when the user asks for a shared brand family (never borrow silently from an unrelated repo). When creating a suite of sibling marks or banners, lock one studio specification across every asset:

- **Ink outline weight** and corner/stroke treatment.
- **Shading finish** (e.g. matte print texture, cel-shaded gouache, soft studio lighting).
- **Color temperature** and restrained accent palette.
- **Single lighting direction** across every object.

Keep craft unified while giving each sibling product its own unmistakable concept and silhouette.

---

## 4. Clean Die-Cut Compositing & `.woff2` Typography

1. **Die-cut extraction:** remove the solid `#FFFFFF` background using **border flood-fill** (preserving intentional interior white highlights), followed by **edge color decontamination** (un-premultiplying white from semi-transparent border pixels) so zero white fringe appears on dark canvases.
2. **Grounding on canvas:** blend the extracted mark into the Light and Dark grounds with subtle directional shading (`source-atop` tint/light matching the canvas temperature) and a soft contact shadow underneath rather than floating a raw cutout.
3. **Crisp bundled typography:** compose README banners (`1600x400`, Light & Dark variants) and OG social cards (`1280x640`) in HTML/CSS using bundled local `.woff2` fonts, wait for `document.fonts.ready`, and render at 2x Retina to PNG/WebP in Chromium. Never rely on image generators for clean headings, subtitles, or body typography.

---

## 5. Mandatory Visual QA Checklist

Never approve or present an asset from source markup, generator previews, or file size alone. Open **every** rendered Light, Dark, and OG PNG/WebP with your vision tool and pass all four gates before showing the user:

1. **Silhouette & recognition at small size (`40px–48px`):** verify the emblem or mark stays sharp, balanced, and instantly readable at favicon and avatar scale.
2. **Zero halos, boxy borders, or seams:** inspect edges closely on both Light and Dark grounds for white fringe, color bleed, flood-fill leaks, pasted-box edges, or canvas seam lines.
3. **Safe breathing margins:** verify generous outer clearance with no protruding handles, tips, strokes, or shadows clipped or touching canvas edges (including OG card safe zones).
4. **Distinct concept per sibling asset:** when delivering a multi-project suite, compare all rendered assets side-by-side to confirm cohesive studio craft with zero accidental concept duplication.

Fix any failure and re-render before handing off final assets.

---

*License: Original Recast documentation is MIT-licensed ([`../LICENSE`](../LICENSE); see [`../NOTICE.md`](../NOTICE.md)).*
