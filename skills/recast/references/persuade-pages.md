# Landing Pages

Use the four Recast steps here for launches and landing pages.

## 1. Check the library

Check `.recast/references/` and `~/.recast/references/` via `INDEX.md`. If the library folder exists and is non-empty without a shortlist, use `INDEX.md` and triage [locally or with approved Jev](./audit-and-direction.md#6-reference-selection-and-comparison) (`ref-triage.mjs`).

## 2. Study the references

Only when the private reference library folder is absent or empty, use the product's own domain material and note in `.recast/brief.md` that no local reference library was present. Honor supplied choices and delegation. For an open style ask **one short question** offering the six styles, recommended first; include the visitor action and 3–5 sites if missing, then run `ref-capture.mjs`.

Open 2–3 shortlisted matches live in a browser at desktop (1440) and mobile (390), or all available. Complete the [live study](./motion-and-feel.md#study-references-live) for each. Record in `.recast/brief.md` before building how each works (reasoning, structure, and detail) and how to beat it, not copy it. Never clone look, branding, copy or code.

## 3. Build from evidence

Adapt structure, scale, typography and motion. Replace 100% of reference content, and **lock color polarity to the user's request or `DESIGN.md`** (never copy a reference's ground polarity).

| Style & [skeletons](./patterns-skeletons.md) | Composition | Motion | Task |
|---|---|---|---|
| **`object`** LP-02/05/07/09 | Drawn/3D trade object on color bands, chunky type | Scroll works the object; drag answers | Task **on the object** |
| **`poster`** LP-01/05/09 | Viewport-scale headline, photos, color shifts | GSAP/ScrollTrigger trade verbs | Trade ritual (ticket, board) |
| **`editorial`** LP-03/10 | Hero photo, refined type, contrasting chapters | `clip-path` reveals, sticky decks | Live filter or spread |
| **`studio`** LP-01/08/10 | Oversized wordmark, stark contrast, open space | Sticky case decks, letter close | Playable specimen or demo |
| **`utility`** LP-04 | Real space, availability, or measurement first | Live slot/map scrub, tactile control | Inspect slots and book |
| **`product`** LP-06/07 | 1px hairlines, light/obsidian ground, live UI | Workflow animates with scroll | Try real flow before signup |

Without references, use a skeleton above, [type and spacing](./patterns-type-space.md) (1440 H1 ≥72px, `clamp()`, 0.90–1.05 leading) and [motion](./patterns-motion.md). Ban system fonts and title-left/card-right heroes.

### Product narrative & craft

- **5W1H narrative arc:** Open with a sharp hook and brand mark (zero repeated slogans or overlapping scroll-stage marks at load); give each chapter one distinct beat without cross-section duplication.
- **Scroll-first discovery:** Scrolling alone reveals the full product via pinned tours and sticky dossiers; clicks stay optional shortcuts, never tab walls.
- **Crisp 1:1 captures & buyer copy:** Never blur product screenshots decoratively; frame cleanly (`object-fit: contain`), verify zero legacy-brand leaks in images, cap chips at `<= 4–5` per card, keep eyebrows in proportional sans, and keep landing nav minimal (brand + 2–4 links + 1 CTA; keep `⌘K` search in Docs/App).

### Six demands

1. **One living object or focal subject** stays from first screen to last (Three.js, canvas, detailed SVG, trade ritual, or live specimen; never a cut-out photo).
2. **Scrolling works it.** Chapters advance forwards and backwards (scroll-scrubbed scenes, `clip-path`, sticky decks, GSAP verbs). Never fade every section in.
3. **Hands can play with it.** Drag, press, scrub, filter, or toggle directly with weight.
4. **The main task happens on it.** Booking, choosing, ordering, or trying lives on the focal subject.
5. **The choice changes it.** Color, shape, label, price, and ground share one state.
6. **One shape runs through it.** Cut buttons, photos, meters, edges, and footer from one [signature shape](./creative-synthesis.md#signature-shape). Skip default cream, serif, and rust unless asked.

Bundle tools and [photos](./photos.md) locally; keep controls and text in the DOM.

### What visitors must rely on

- Screen 1 states what it is, for whom, cost, and next step (action visible at 390px).
- **Every option shows its look, note, and price without a click.** Mark closed/sold-out choices.
- Pending, failure keeping input, retry, success, change, cancel, and reload persistence work; confirmation appears in view.
- Keyboard and press feedback work everywhere ([motion and feel](./motion-and-feel.md)); a named person has a face beside the name (real photo or [Inkfolk](https://github.com/mdanassaif/Inkfolk)).
- Reduced motion and missing WebGL stay usable; motion over 5s has a pause control; off-screen scenes pause at 60 fps.
- Label invented data; prototypes note nothing was sent. In an empty folder, build offline `index.html` and offer a server next.

## 4. Compare and verify

[Verify it in motion](./motion-and-feel.md#6-verify-it-in-motion) with `motion-capture.mjs` including reduced motion. Capture a recording or frame sequence across scroll and key interactions on desktop and mobile.

- Cover the words: can you name the trade and style? Check for repeated frames, blank space, or covered text.
- Before saying done, compare the build against references with `compare-sheet.mjs` at 1440 and 390. Match or beat layout boldness, scale, typography and motion feel. Check [slop traits](./slop-traits.md) and write down in `.recast/brief.md` where it still looks like AI slop and where motion or UX still feels unconsidered or generic. With no reference, count in your frames: the shape in five jobs, a trade-made focal scene, six distinct compositions, and a strong closing screen. Fix gaps and recapture for **at least two such rounds**, then explicitly flag any remaining gaps before presenting.

### Final checks

```sh
node <skill-dir>/scripts/page-check.mjs index.html --landing
```

Fix every failure (`mono-ui-chrome`, `html-pill-cloud`, etc.). Reviews (`empty-area`, `one-ground`, `still-page`, `dead-press`, `landing-navbar-search`, `duplicate-hero-copy`, `overlapping-hero-visuals`, `cropped-media-aspect`) need a fix or stated reason. Then test primary flows at both widths.

*License: see [`LICENSE`](../../../LICENSE) and [`NOTICE.md`](../../../NOTICE.md).*
