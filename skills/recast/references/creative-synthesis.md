# First-Principles Creative Synthesis

Load in **Phase 2 and Phase 3** whenever originating a visual direction, redesigning a product without external references, or creating any visual preview, mockup, or banner. Everything here stands alone from product truth -- no external template library or borrowed sibling repo required.

---

## 0. Compose around the task, then remove clutter

1. **Originality First (No Silent Sibling-Repo Borrowing).** For an open direction, design one composition using the target product's own material. Use sibling artwork or brand tokens only on request. Respect a settled design and the parts the user already likes.
2. **Give the eye a useful starting point.** Name the decision a user makes first. Give the information that answers it more weight through scale, placement, density or contrast. Make the next action easy to find. Choose a detail specific to this product. In a workflow library, a small preview of actual connected steps helps users identify a workflow before opening it. In a text-heavy tool, a well-set comparison row may do the job.
3. **Check the source.** Trace each metric, status or visualization to a field or calculation. When data is missing, show an honest empty state or choose a supported signal. Label simulations in prototypes. Preserve the visual idea without inventing live numbers.
4. **Medium Honesty.** Fit the work to the surface.
   - **Web App (`Operate`):** task hierarchy, spatial workbenches, real data visualization, fast keyboard/mouse ergonomics.
   - **Editorial, Docs & Profile README (`Read` / static Markdown):** restraint, sharp typographic scale, generous whitespace, real assets, zero redundant tables or cards repeating native host UI (e.g. GitHub Pinned Repos).
   - **Static Raster Banners & OG Images:** compose HTML with bundled `.woff2` fonts + authentic or generated imagery, render at 2x Retina to WebP/PNG in a headless browser, and visually inspect the output. Reserve inline `<svg>` strictly for geometric icons, path wordmarks, hairlines, and data-driven charts -- never hand-code `<svg>` hero cards with generic OS system fonts. Hosts that accept only vector scenes follow [Vector-Only Hosts](#vector-only-hosts).
5. **5-Second "Generic AI Template" Kill List.** Rework every occurrence below before showing the preview. When removing something useful, keep its function and restore hierarchy through real content, spacing, scale or color.
   - Blurry corner radial-gradient orb or neon glow behind a dark rounded box.
   - Floating handle/status pill paired with a tracked ALL-CAPS eyebrow (`CITY, ID . UTC+7`, `PUBLISHED ECOSYSTEM`).
   - Horizontal strip of 4+ tiny bordered tech/feature chip pills.
   - Nested card-in-card status/ecosystem/metrics box with colored dots or a pulsing static dot.
   - Hand-coded `<svg>` hero illustration (except on [vector-only hosts](#vector-only-hosts)), squiggle underline, fake static hub-and-spoke Bezier diagram, or `<svg>` headline using generic system fonts (`-apple-system`, `Segoe UI`, `Helvetica`, `Menlo`).
   - Saying the same inventory twice (e.g. inside a hero card AND a table below AND native host cards).

### Vector-Only Hosts

A hand-coded `<svg>` scene is allowed when the host accepts nothing else, such as an app theme limited to pure vector markup. Record the host rule that forces it. The rest of the Kill List still applies, and headlines stay out of the SVG.

**Character illustration**
- Start with the silhouette. Fill the character with one flat color and check that a viewer can still name it at its real size.
- Pick one light direction and shade every shape from it.
- Draw each part that reacts (eyes, mouth, ears, limbs, props) as its own shape or group, so a state can change it without redrawing the body.

**Reactive states**
- Draw idle, working, done, asking, and error, or the subset the host reports. Each needs its own pose, expression, or prop.
- Turn motion off and screenshot every state. If two look alike, change the drawing. Motion and color only reinforce a state.
- Place the reacting part where messages, inputs, and panels never cover it, at the narrowest and widest window. Mark it `data-must-see="<name>"` in the mockup so `dom-audit.mjs` reports it when it is hidden, shifted, or covered. Mark the character, not the whole scene, and drop the attribute at hand-off if the host rejects it.

---

## 1. Find the working surface (new apps and redesigns)

A dashboard looks generic when every fact gets a card. Build the screen around one thing from the user's work instead. For example, a harbour pilot must choose when a ship can cross, so the ship floats on the real water depth, the tide curve is the time control, and every ship's row shares that time axis. Dragging one line updates everything. Learn how that thinks — anchor on the real object of the current product instead of reusing generic cards.

1. **Name the decision.** Write one sentence: who decides what, how often, and what they compare.
2. **List what exists in that work.** Physical objects, places, documents, limits and units, such as bays, tanks, tickets, price levels or shifts. Pick the one that holds the decision.
3. **Make it the main surface.** It shows live state, it is where the user acts, and position or size on it means something true. A chart in a card next to KPI cards isn't a working surface. Put each remaining fact on that surface, in the row it belongs to, or in the detail of the selected item. Drop facts that help no decision.
4. **Sketch two or three first screens** with real content, each built on a different object or axis (time, place, quantity, sequence). Different colors on one layout count as one sketch. Capture each at 1440x900 and compare them next to the current screen. Choose the one a stranger could match to the product with the name hidden.
5. **Let the work choose the look.** Take color and type from the chosen object. Keep large areas neutral and spend the strong color on the live or selected item. A saturated color across most of the screen tires people who look at it all day. The styles in section 3 are starting points for when nothing stronger exists. If the current UI already looks like one of them, choose something else.
6. **Keep the basics easy to find.** Put search where it covers everything it searches, usually the top bar or directly above its list. Show the newest items without scrolling. Labels on the main surface stay at least 13px and are never cut off.
7. **Carry the idea to every screen in scope.** Each gets its own working surface with the same type, color and controls.

Navigation follows the number of places. Up to five destinations fit in a top bar and leave the full width for work. Use a side rail for six or more, nested sections, or a user who prefers it.

---

## 2. Three Legitimate Visual Paths (Standalone, Zero Borrowing)

Break the LLM default slop attractor by committing cleanly to one of three authentic visual paths:

| Path | Best Fit | How to Execute Without Slop |
|---|---|---|
| **1. Typographic & Hairline Architecture** | Docs, READMEs, developer tools, editorial landings, clean consoles | Zero fake illustrations, zero glow, zero chip strips. Carry the entire screen with poster-scale bundled `.woff2` typography, generous negative space, crisp 1px structural rules/ledgers, and 1 disciplined accent. |
| **2. Live Product / Real-Data Specimen** | Dashboards, developer tools, portfolios showcasing software, SaaS | Foreground authentic product UI screenshots, real terminal/CLI output, or interactive CSS `cqw` / SVG / Canvas 2D visuals computed from real product data -- never hardcoded 4-box fake diagrams. |
| **3. Original Art-Directed Visual Asset** | Expressive landings, portfolios, editorial banners needing atmosphere | When no authentic in-repo artwork exists and the concept earns imagery, generate original art-directed visuals with an image generator or real photography and composite crisp `.woff2` typography over them (2x Retina WebP/PNG for static hosts; responsive `<picture>` + scrim for web apps). Never fake painterly or photographic depth with hand-coded `<svg>` gradients. For logos, emblems, banners, and OG cards, follow [brand-assets.md](./brand-assets.md). |

---

## 3. Domain Material & Atmospheric Color Synthesis

Derive color systems from the physical world of the product rather than default neutral-slate + blue:

| Domain Character | Material Metaphor | Ground & Surface | Inverted Chapter (`--panel`) | Accent Discipline |
|---|---|---|---|---|
| Hospitality, culture, schools, editorial, portfolio | Something you can photograph there: a floor tile, uniform, sign, package, ingredient or tool | A flat color sampled from it, or clean white with that color used in large blocks | A second color from the same object, not a darkened copy of the first | The color that object already uses to get attention |
| Developer tools, infra, knowledge engines | Mineral steel or architectural hairline | Crisp light stone or slate-steel ground with 1px structural hairlines | Deep graphite/obsidian rim (`L 12-16%`) with crisp light ink | 1 surgical instrument hue (emerald, cobalt, lime) for active state & focal signals |
| Real-time ops in dark rooms (`telemetry`) | The instrument the operator actually reads | Dark ground tinted by that instrument (`L 12-20%`) with +3-4% L surface ladder (no dark drop shadows) | The working surface itself carries the strongest contrast | 1 accent for the live or selected item + semantic gain/loss colors. Near-black with one neon card is the default everyone ships, so avoid it |
| Consumer SaaS, commerce, studio (`daylight-cards`) | Daylight editorial canvas | Soft off-white canvas + pure white framed elevation cards | Deep ink band (`L 14-18%`) for proof/footer anchor | 1 brand hue on primary action & active markers |

*(Operate style presets: `daylight-cards` = Daylight editorial canvas + calm framed cards/focal split; `workbench` = Mineral steel/hairline + Master-Detail Split Workbench; `telemetry` = Tinted dark ground + one full-width live surface.)*

**The default editorial look.** Cream paper, a high-contrast serif, one italic word in the headline and a rust or forest accent turns up on any subject, so it says nothing about this one. Use it only when the user or an existing brand asks. `slop-scan.mjs` reports it as `default-editorial-look`.

### Signature shape

Pages people remember repeat one shape taken from their subject. A camera page slices every button, photo, meter and section edge at the angle of its logo. A designer's portfolio wraps its buttons and words in selection handles. A phone named after a chilli builds its light, charts and backgrounds from the same dots.

1. **Take it from the subject.** List five shapes the trade already owns, such as a cut, notch, stitch, fold, tab, grid, tread or hinge. Pick one that still reads at 24px and at full width. Rounded cards, arches and blobs fit any product, so they don't count.
2. **Define it once.** Put the angle, notch or radius in one token and build every use from it. Slanted edges stay parallel only when the horizontal offset grows with height. For controls and meters, skew a background pseudo-element with one shared `skewX(var(--angle))`. For photos, use `clip-path` with an offset of the known height times `tan()` of that angle. Never pick a new offset per element.
3. **Use it for at least five jobs** across controls, image frames, data marks (meter, progress, chart bar), section edges, the active navigation state and the closing screen. Let it carry information in at least one of them.
4. **Vary the size, keep the shape.** Go from a 6px meter tick to a full-width section edge. Leave reading text and form fields plain so the shape keeps its force.
5. **Protect use.** `clip-path` also cuts focus rings, shadows and hit areas. Put the ring on an unclipped wrapper or draw it inside, and keep targets at least 44px on touch.
6. **Test it.** Crop one button, one image and one data mark, and remove the logo and words. If they could belong to another product, sharpen the shape or choose another.

On `Operate` screens use the same idea quietly: the active marker, status mark and chart shape share one form, and tables and fields stay plain.

**Mathematical Token Harmony (`color-mix`):**
Derive muted inks, hairlines, and soft wells directly from `--ink` and `--bg` (and `--on-panel` / `--panel` inside inverted chapters) so every neutral shares the canvas temperature:

```css
:root {
  --muted: color-mix(in oklab, var(--ink) 68%, var(--bg));
  --line: color-mix(in oklab, var(--ink) 14%, transparent);
  --soft: color-mix(in oklab, var(--ink) 5%, var(--bg));
  --panel-muted: color-mix(in oklab, var(--on-panel) 72%, var(--panel));
  --panel-line: color-mix(in oklab, var(--on-panel) 16%, transparent);
}
```

**Typography & Dark-Mode Optical Weight Law:**
- Pair **at most 2 primary families** (plus monospace only for numbers, code, timestamps, and IDs -- keep navigation tabs, section titles, and prose in proportional sans/display).
- Scale display typography fluidly with `clamp()`: dramatic ratios (`1.5+`, e.g. `clamp(3rem, 1.5rem + 5vw, 6.25rem)`) for `Persuade`/`Experience`; crisp structured ratios (`1.125-1.333`) for `Operate`.
- **Dark-mode optical legibility:** Choose generous x-height body sans (`Manrope`, `Switzer`, `IBM Plex Sans`, `Plus Jakarta Sans`, `Geist`, `Host Grotesk`). Avoid thin geometric weights (`<= 400`) paired with `-webkit-font-smoothing: antialiased` on small (`<= 14px`) dark copy. Keep dark subtitles `>= 14px`, labels/badges `>= 13px`, and every readable muted string `>= 4.5:1` WCAG AA.
- **High-contrast inverted active pills:** On segmented toggles, timeframe switchers, and topbar nav pills, invert the active pill cleanly (bright light fill + deep ink text in dark mode; deep ink fill + light text in light mode).

---

## 4. Six Asymmetric Structural Archetypes & Surface Cadence

Use only when the surface supports multi-column or multi-band layout (keep single-column `Read`/README docs linear and unboxed):

1. **Asymmetric Focal Split (`minmax(0, 7fr) minmax(0, 4fr)` or `1.5fr / 1fr`):** Give the primary artifact or workspace dominant width beside concise narrative or utility controls.
2. **Sticky Left Rail + Scrolling Index (`minmax(0, 4fr) minmax(0, 8fr)`):** Anchor metadata, filters, or section jumps in a sticky left rail while detailed content or catalogs scroll beside it.
3. **Sticky Stacked Deck (`Experience` / `Persuade`):** Pin sequential flagship cards or tabbed plates with subtle top offsets and scroll sink-and-dim choreography.
4. **Alternating Surface Cadence:** Pace vertical pages across contrasting surfaces -- ground canvas -> deep inverted `--panel` chapter -> tinted `--soft` band -> carved dark footer -- instead of repeated identical white bands.
5. **12-Column Asymmetric Telemetry Bento (`Operate`):** Anchor 1 solid inverted focal KPI card (`4 cols`) beside the primary chart/workspace (`8 cols`), followed by asymmetric detail panes (`5 cols / 7 cols`).
6. **Master-Detail Split Workbench (`Operate`):** Keep the scannable list/table visible while selecting a row opens a live reader/inspector right beside it without losing filter or scroll context.

---

## 5. Data-Bound Interactive Artifacts (When Real Data Exists)

Apply **only** when the product owns live datasets, real state, or interactive workflows (never invent decorative widgets on static editorial/README surfaces):

| Core Product Model | Native Artifact Primitives |
|---|---|
| Relationships, memories, dependencies | Bundled Bezier network graph computed from live nodes/edges (proportional anchors, size-scaled hubs, collision-culled haloed labels, hover dimming) |
| Time, traces, schedules, durations | Scrubbable waterfall trace timeline, pointer-draggable tick ruler with inertia and rolling tabular digits, or multi-state stage crossfade |
| Real-time metrics, telemetry, health | `devicePixelRatio` Canvas 2D peak/sparkline chart with hover crosshair, 5x7 dot-matrix LED numerals, rounded calendar heatmap, or 24-segment health strip |
| Case studies, portfolios, collections | Sticky stacked tabbed folder deck with live per-item specimens |
| Schema, imports, routing, pipelines | Interactive Bezier patchbay mapping real columns with auto-match |

**Lightest Native Rendering Primitives:**
- **Proportional CSS Micro-Widgets (`container-type: inline-size` + `cqw`):** Scale internal spacing, radii, and ticks relative to the card container without breakpoint sprawl.
- **Inline SVG:** Crisp self-drawing paths (`stroke-dasharray`/`stroke-dashoffset`), data-driven Bezier ribbons, radial tick gauges, and geometric diagrams.
- **Canvas 2D (`devicePixelRatio`-scaled):** Dense interactive visuals (100+ node networks, hover-scrub charts, dot-matrix numerals, halftone wordmarks). Cap DPR at `Math.min(window.devicePixelRatio || 1, 2)` and pause off-screen loops via `IntersectionObserver` + `document.visibilityState`.
- **Direct-Manipulation Pointer Physics:** Wire `pointerdown`/`pointermove`/`pointerup` with `setPointerCapture` and damped inertia, paired with `Arrow`/`Home`/`End`/`Escape` keyboard parity and reduced-motion fallbacks.

---

## 6. Choreography & Mandatory Render-and-Look Gate

- **Page Choreography:** Use `document.startViewTransition` (feature-detected) for filter morphs and theme switches; keep `100+/day` `Operate` hotkeys and lateral tab switches at `0ms`. Use fail-open CSS scroll-driven animations (`animation-timeline: view()`) or `IntersectionObserver` reveals so in-viewport content never stalls at `opacity: 0`. Drop transforms, parallax, particle loops, and staggers under `prefers-reduced-motion: reduce`.
- **Mandatory Render -> Vision Self-Critique Gate (ALL Visual Outputs):** Never present an HTML preview, inline visual, static banner, or `r01` mockup based on source code or file size alone. Always:
  1. Render it in a real browser/Chromium across target themes (Light & Dark) and viewports.
  2. Run `slop-scan.mjs` and `dom-audit.mjs` against the rendered preview to verify `0` Wave-2 pile-ups, `0` `svg-system-font-hero`, `0` `unloaded-webfonts`, `0` `low-contrast-text`, `0` `unloaded-css-image`, and `0` `stuck-hidden-reveal`.
  3. **Open the rendered PNG/WebP screenshot** and check Section 0. In five seconds, identify the primary task, the strongest visual element and the detail specific to this product. Compare with the last liked render. On a first run without one, check that the main surface comes from this product's work, that one shape or mark repeats with a job, and that no other product could use the screen by swapping the words. If the result feels bare or interchangeable, strengthen what carries meaning. If it feels crowded, simplify competing elements. Re-render and check again.

---

*License: MIT-licensed ([`LICENSE`](../../../LICENSE); see [`NOTICE.md`](../../../NOTICE.md)).*
