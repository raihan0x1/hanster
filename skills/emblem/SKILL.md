---
name: emblem
description: Create static brand and repository visual assets — logos, emblems, Light/Dark README banners (1600x400), Open Graph cards (1280x640), avatars, and mascots — with die-cut extraction, local .woff2 typography, and 4-gate visual QA.
disable-model-invocation: true
---

# Emblem

Answer in the user's language. Use `/emblem` for **static visual assets** — logos, repository emblems, README banners (`1600x400`), Open Graph social preview cards (`1280x640`), avatars, and mascots. For interactive web UI, dashboards, landing pages, or HTML prototypes, use **`recast`** instead.

Skip interactive web-UI tooling (`dom-audit.mjs`, `page-check.mjs`, `slop-scan.mjs`, `.recast/mockups/`), while keeping strict anti-slop restraint: no corner neon glows, pill + ALL-CAPS eyebrows, chip strips, or duplicated host metadata.

**Standard deliverables:**
- **Emblems, logos, avatars & mascots:** transparent die-cut PNG/WebP sharp at favicon (`40–48px`) and high-DPI display scales.
- **README banners (`1600x400`):** matching Light and Dark variants rendered at 2x Retina and paired via `<picture>` / `prefers-color-scheme`.
- **Open Graph social preview cards (`1280x640`):** high-contrast single frame legible at thumbnail scale inside link cards.

## 1. Product-Truth Concept Check First

Read the project's actual `README.md`, CLI commands, public API, or architecture before generating art or composing layouts.
- Never reduce a multi-capability product to one narrow example or generic mascot.
- Anchor the mark in the product's real job and physical metaphor — or commit to a pure typographic wordmark when an illustration adds noise instead of meaning.

## 2. Authentic Artwork Over Hand-Coded `<svg>` Slop

- Reserve hand-coded `<svg>` strictly for small geometric icons, path wordmarks, 1px hairlines, and data-driven charts (or vector-only hosts).
- Never fake painterly or photographic depth with hand-coded `<svg>` gradients, and never paste flat dark rounded app-icon boxes over painted or photographic grounds.
- **Generate die-cuttable source art:** render emblems, illustrations, and mascots with a real image generator isolated on a **flat solid `#FFFFFF` background**, with **~15% padding** on all sides and **zero background drop shadow** (no vignette, floor shadow, or gradient backdrop) so extraction is clean.

## 3. Sibling Cohesion (Multi-Repo & Multi-Product Suites)

Only unify across sibling projects when the user asks for a shared brand family — never silently borrow from unrelated repos. When delivering a sibling suite, lock one studio spec across every asset:
- Ink outline weight and corner/stroke treatment,
- Shading finish (e.g., matte print, cel-shaded gouache, soft studio lighting),
- Color temperature and restrained accent palette,
- Single lighting direction across every object.

Keep craft unified while giving each sibling product its own unmistakable concept and silhouette.

## 4. Clean Die-Cut Compositing & `.woff2` Typography

1. **Die-cut extraction:** remove the solid `#FFFFFF` background using **border flood-fill** (preserving interior white highlights), then run **edge color decontamination** (un-premultiplying white from semi-transparent border pixels) so zero white fringe appears on dark canvases.
2. **Grounding on canvas:** blend the extracted mark into Light and Dark grounds with subtle directional shading (`source-atop` tint matching canvas temperature) and a soft contact shadow rather than floating a raw cutout.
3. **Crisp bundled typography:** compose README banners (`1600x400`, Light & Dark) and OG cards (`1280x640`) in HTML/CSS with bundled local `.woff2` fonts, wait for `document.fonts.ready`, and render at 2x Retina to PNG/WebP in Chromium. Never rely on image generators for headings, subtitles, or body text.

## 5. Mandatory 4-Gate Visual QA

Never approve an asset from markup, generator previews, or file size alone. Open **every** rendered Light, Dark, and OG PNG/WebP with your vision tool and verify all four gates before presenting:

1. **Silhouette at small size (`40px–48px`):** sharp, balanced, and instantly readable at favicon/avatar scale.
2. **Zero halos, boxy borders, or seams:** inspect edges closely on both Light and Dark grounds for white fringe, flood-fill leaks, pasted-box edges, or seam lines.
3. **Safe breathing margins:** generous outer clearance with no handles, tips, strokes, or shadows clipped or touching canvas edges (including OG safe zones).
4. **Distinct concept per sibling asset:** compare sibling assets side by side to confirm cohesive craft without duplicate concepts.

Fix any failure and re-render before handing off. End with `Next: recast` (if web UI work follows), `Next: /launch` (to ship committed assets), or `Next: Done`.
