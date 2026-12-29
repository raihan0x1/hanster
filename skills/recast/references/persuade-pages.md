# Landing Pages

Use the four Recast steps here for launches and landing pages.

## 1. Check the library

Check `.recast/references/` and `~/.recast/references/` via `INDEX.md`. If the library folder exists and is non-empty without a shortlist, use `INDEX.md` and triage [locally or with approved Jev](./audit-and-direction.md#6-reference-selection-and-comparison) (`ref-triage.mjs`).

## 2. Study the references

Only when the private reference library folder is absent or empty, use the product's own domain material and note in `.recast/brief.md` that no local reference library was present. Honor supplied choices and delegation. For an open style ask **one short question** offering the six styles, recommended first. Include the visitor action and 3–5 sites if missing. Run `ref-capture.mjs` on named pages.

Open 2–3 shortlisted matches live in a browser at desktop (1440) and mobile (390), or all available if fewer. Complete the [live study](./motion-and-feel.md#study-references-live) for each. Record in `.recast/brief.md` before building how each example works (reasoning, structure, and detail) and how to beat it, not copy it. Never clone look, branding, copy or code.

## 3. Build from evidence

Adapt structure, scale, typography and motion. Replace 100% of reference content.

| Style and [skeletons](./patterns-skeletons.md) | Composition | Motion | Task |
|---|---|---|---|
| **`object`** LP-02/05/07/09 | One drawn/3D trade object on bold flat colour bands, chunky display type | Scroll works the object (combs, scrubs, stacks, pours); drag/press answers | Task happens **on the object** |
| **`poster`** LP-01/05/09 | Viewport-scale headline, real photos, bold colour shifts, graphic bands | GSAP/ScrollTrigger trade verbs (shutter, ticket print & stamp, opposing bands) | Trade ritual (printed ticket, live board) |
| **`editorial`** LP-03/10 | Hero photography, refined serif/grotesk type, warm or dark chapters | Photos open via `clip-path`, sticky cards uncover, lookbook travel | Live filter, before/after, or spread that shifts the page |
| **`studio`** LP-01/08/10 | Oversized wordmark, stark dark/light contrast, generous negative space | Sticky stacked case decks, hover preview inside type, letter close | Playable specimen switcher or live demo |
| **`utility`** LP-04 | Real space, availability, or measurement is hero on screen 1 | Lit rooms = free, live slot/map scrub, tactile trade control | Inspect real slots/specs and book immediately |
| **`product`** LP-06/07 | 1px hairlines, light or obsidian ground, live software specimen on screen 1 | Sandbox, terminal, or workflow animates with scroll and answers clicks | Try the real flow before signup or install |

Without references, use a skeleton above, [type and spacing](./patterns-type-space.md) (1440 H1 ≥72px, `clamp()`, 0.90–1.05 leading) and [motion](./patterns-motion.md). Ban system fonts and the default title-left/card-right hero.

### Six demands

1. **One living object or focal subject from this trade** stays from first screen to last. For `object`, list five candidates and pick one whose parts *be* the information (Three.js, canvas, or detailed SVG; never a cut-out photo). For other styles, anchor on one trade space, ritual, craft story, or live product specimen.
2. **Scrolling works it.** Chapters advance the subject forwards and backwards (scroll-scrubbed 3D/canvas, `clip-path` reveals, sticky decks, or GSAP trade verbs). Never fade every section in.
3. **Hands can play with it.** Drag, press, scrub, filter, or toggle directly, and it answers with weight.
4. **The main task happens on it.** Booking, choosing, ordering, or trying is woven into the focal subject, never a generic form below a picture.
5. **The choice changes it.** Colour, shape, label, price, and ground follow one shared state through the end.
6. **One shape runs through it.** Cut buttons, photos, meters, edges, and footer from one trade shape ([signature shape](./creative-synthesis.md#signature-shape)). Skip default cream, serif, and rust unless asked.

State the style and trade-specific idea. Bundle tools and [photos](./photos.md) locally. Keep controls and text in the DOM.

### What visitors must be able to rely on

- Screen 1 says what this is, for whom, the price or cost, and the next step; at 390px the action is visible.
- **Every option shows its look, note, and price without a click.** Past, closed, or sold-out choices are omitted or marked.
- Pending, failure keeping input, retry, success, change, and cancel work. Drafts and placed orders survive reload; confirmation appears where the reader looks.
- Every control works by keyboard and answers the press. See [motion and feel](./motion-and-feel.md) for timing, GSAP, lists, search, dates, and uploads.
- A named person has a face beside the name: a real photo or [Inkfolk](https://github.com/mdanassaif/Inkfolk) portrait.
- Reduced motion and missing WebGL stay usable. Motion over 5s has a pause control; off-screen scenes pause and hold 60 fps.
- Invented names, prices, and numbers are labelled; prototypes state nothing was sent.

If the folder is empty, build `index.html` working offline from a double click. Say what still needs a server and offer it next.

## 4. Compare and verify

[Verify it in motion](./motion-and-feel.md#6-verify-it-in-motion) with `motion-capture.mjs` including reduced motion. Capture a recording or frame sequence across scroll and key interactions on desktop and mobile.

- Cover the words. Can you name the trade and style?
- Check for repeated frames, blank space or covered text.
- Before saying done, compare the build against references with `compare-sheet.mjs` at 1440 and 390. Match or beat layout boldness, scale, typography and motion feel. Check [slop traits](./slop-traits.md) and write down in `.recast/brief.md` where it still looks like AI slop and where motion or UX still feels unconsidered or generic. With no reference, count in your frames: the shape in five jobs, a trade-made focal scene, six distinct compositions, and a strong closing screen. Fix gaps and recapture for **at least two such rounds**, then explicitly flag any remaining gaps before presenting.

### Final checks

```sh
node <skill-dir>/scripts/page-check.mjs index.html --landing
```

Fix every failure. Reviews (`empty-area`, `one-ground`, `still-page`, `dead-press`) need a fix or a stated reason. Then place, fail, retry, reload, and cancel an order at both widths.

*License: see [`LICENSE`](../../../LICENSE) and [`NOTICE.md`](../../../NOTICE.md).*
