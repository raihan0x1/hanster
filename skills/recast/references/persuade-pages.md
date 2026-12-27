# Landing Pages

For landing pages, launches, and product stories. **This file is the whole brief. Start building from it.** Open another reference only where a line here points to it. Spend the effort on the experience and its motion, not on reading.

## 1. Lock the style first

If the user named a style, gave a reference, or delegated ("you pick / just build it"), start immediately. Otherwise use interactive multiple-choice (or short numbered options) to ask **one short question** offering the six styles below (recommend the best fit, plus primary visitor action if missing) before writing code. Read `~/.agents/recast/taste.md` when present for standing style picks.

| Style | Look & structure | Motion & scroll signature | Main task & bar |
|---|---|---|---|
| **`object`** | One drawn/3D trade object on bold flat colour bands with chunky display type | Scrolling works the object (combs, scrubs, stacks, pours); hands drag/press it | Task happens **on the object**; see [`examples/lapis.html`](../examples/lapis.html) and [`examples/tuk.html`](../examples/tuk.html) |
| **`poster`** | Viewport-scale poster headline, real photos, bold colour shifts, graphic bands | GSAP/ScrollTrigger trade verbs (shutter roll, ticket print & stamp, opposing bands, rolling numbers) | Trade ritual (printed ticket, live board) — no 3D needed |
| **`editorial`** | Hero photography, refined serif/grotesk type, calm warm or dark chapters | Photos open from a slit/frame (`clip-path`), sticky cards uncover, lookbook travel | Live filter, before/after, or menu/room spread that shifts the whole page |
| **`studio`** | Oversized architectural wordmark, stark dark/light contrast, generous negative space | Sticky stacked case-study decks, hover preview inside type, letter-by-letter close | Playable work/specimen switcher or live demo inside the showcase |
| **`utility`** | Real space, availability, or measurement is the hero on screen 1 — zero fluff | Lit rooms = free rooms, live slot/map scrub, tactile trade control (glass, tape, ruler) | Inspect real slots/specs and book immediately; see [`examples/four-shaft.html`](../examples/four-shaft.html) |
| **`product`** | Precision 1px hairlines, light or obsidian ground, authentic software specimen on screen 1 | Live sandbox, terminal, or workflow animates with scroll and answers direct clicks | Try the real product flow on the page before signing up or installing |

Use the user's reference if there is one; otherwise open the closest shipped example above in a browser, scroll it slowly, use it, and capture frames while it moves. Take the reasoning, never the look. In `lapis.html` (`lapis/scene.src.js`) and `tuk.html`, `grep -n "PATTERN [a-z]"` lists the techniques.

## 2. Five demands (adapted to the locked style)

1. **One living object or focal subject from this trade** stays from the first screen to the last. For `object`, list five candidates and pick one whose parts *be* the information (Three.js, canvas, or detailed SVG; never a sliding cut-out photo). For the other styles, anchor on one unmistakable trade space, ritual, craft story, or live product specimen.
2. **Scrolling works it.** Chapters advance the object, ritual, or scene forwards and backwards (scroll-scrubbed 3D/canvas, `clip-path` reveals, sticky decks, or GSAP trade verbs). Never fade every section in.
3. **Hands can play with it.** Drag, press, scrub, filter, or toggle directly, and it answers with weight.
4. **The main task happens on it.** Booking, choosing, ordering, or trying is woven into the focal subject, never a generic form dumped below a picture.
5. **The choice changes it.** Colour, shape, label, price, and ground follow one shared state. At the end the page carries the visitor's choice or order.

State the locked style and one-sentence idea before building (e.g. "`object` — the comb is the diary" or "`poster` — rolling shutter opens, ticket prints and stamps"). If the sentence fits another trade, rethink it. Install missing tools, bundle locally, and keep words and controls in the DOM. When real photos fit, see [finding photos](./photos.md).

## 3. Watch it and raise it

Record eight frames across the page at 1440 and 390 and put them on one sheet beside the reference's. Then:

- Would someone name the trade and locked style with the words covered? If not, sharpen silhouette, framing, type scale, material, or light.
- Does every frame differ from the last, with no frame half empty and no words under art?
- Is it as rich and alive as the bar? Write down the three largest gaps, fix them, and record again. **Do at least two such rounds.** The first version is never the one to show.

## 4. What visitors must be able to rely on

- The first screen says what this is, for whom, the price or cost, and the next step. At 390px the action is visible.
- **Every option shows its look, note, and price without a click.** Past, closed, or sold-out choices are left out or clearly marked.
- Pending, failure with input kept, retry, success, change, and cancel all work. A half-filled choice and a placed order survive a closed tab. The confirmation appears where the reader is looking.
- Every control works by keyboard and answers the press itself. For timing, GSAP patterns, and lists/search/dates/uploads, see [motion and feel](./motion-and-feel.md).
- A named person has a face beside the name: a real photo or an [Inkfolk](https://github.com/mdanassaif/Inkfolk) portrait.
- Reduced motion and missing WebGL leave a complete, usable page. Motion longer than 5 seconds has a pause button. Scenes stop when off screen and hold 60 fps.
- Invented names, prices, and numbers are labelled. A prototype says nothing was sent.

If the folder is empty, build `index.html` there, working from a double click. Say which part still needs a server and offer it as the next step.

## 5. Check last

```sh
node <skill-dir>/scripts/page-check.mjs index.html --landing
```

Fix every failure. Reviews (`empty-area`, `one-ground`, `still-page`, `dead-press`) point where to look; never let them kill a scene that works. Then place, fail, retry, reload, and cancel an order yourself at both widths.

*License: see [`../LICENSE`](../LICENSE) and [`../NOTICE.md`](../NOTICE.md).*
