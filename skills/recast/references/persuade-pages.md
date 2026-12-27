# Landing Pages

For landing pages, launches, and product stories. **This file is the whole brief. Start building from it.** Open another reference only where a line here points to it. Spend the effort on the object and its motion, not on reading.

## 1. See the bar

Use the user's reference if there is one. Otherwise open [`examples/lapis.html`](../examples/lapis.html) (a product you configure) or [`examples/tuk.html`](../examples/tuk.html) (a story you fall through). Open it in a browser, scroll it slowly, use it, and capture frames while it moves. That is the level to reach. Take the reasoning, never the look. `grep -n "PATTERN [a-z]"` lists the techniques.

## 2. Five demands

1. **One living object from this trade** stays from the first screen to the last. Choose something people in the trade hold or look at every day, that has parts to count or change: a comb, a tube of crisps, a washing drum, a key rack. List five candidates and take the one whose parts can *be* the information.
2. **Scrolling works it.** It does its real job through the page: combs, pours, spins, folds, dips. It ends somewhere different from where it began. Forwards and backwards both read well.
3. **Hands can play with it.** Drag it, press its parts, and it answers with weight.
4. **The main task happens on it.** Booking, choosing, or ordering is done on the object, never in a separate form below a picture of it. A tooth of the comb is fifteen minutes. A layer of the stack is a flavour.
5. **The choice changes it.** Colour, shape, label, price, and ground follow one shared state. At the end the object carries the customer's name or order.

Say the idea in one sentence before building: "The comb is the diary." If the sentence would suit another trade, choose another object.

Build the object as a drawn or 3D scene you control: Three.js, canvas, or detailed SVG. A cut-out photo that slides is a picture, not an object. Install tools when they are missing, bundle them locally, and keep words and controls in the DOM. Real photos can support the story. They never replace the object. When you need them, see [finding photos](./photos.md).

## 3. Watch it and raise it

Record eight frames of each scene at 1440 and 390 and put them on one sheet beside the reference's. Then:

- Would someone name the object with the words covered? If not, fix its outline, thickness, material, and light.
- Does every frame differ from the last, with no frame half empty and no words under the object?
- Is it as rich as the reference? Write down the three largest gaps, fix them, and record again. **Do at least two such rounds.** The first version is never the one to show.

## 4. What visitors must be able to rely on

- The first screen says what this is, for whom, the price or cost, and the next step. At 390px the action is visible.
- **Every option shows its look, note, and price without a click.** Past, closed, or sold-out choices are left out or clearly marked.
- Pending, failure with input kept, retry, success, change, and cancel all work. A half-filled choice and a placed order survive a closed tab. The confirmation appears where the reader is looking.
- Every control also works by keyboard and answers the press itself. For timing, and for lists, search, dates, and uploads, use the tables in [motion and feel](./motion-and-feel.md) (sections 4 and 5).
- A named person has a face beside the name: the project's photo or an [Inkfolk](https://github.com/mdanassaif/Inkfolk) portrait.
- Reduced motion and missing WebGL leave a complete, usable page. Motion longer than 5 seconds has a pause button. Scenes stop when off screen and hold 60 frames per second.
- Invented names, prices, and numbers are labelled. A prototype says that nothing was sent.

If the folder is empty, build the page there as `index.html`, working from a double click. It is both the preview and the deliverable. Say which choice still needs a server, and offer it as the next step.

## 5. Check last

```sh
node <skill-dir>/scripts/page-check.mjs index.html --landing
```

Fix every failure. Reviews such as `empty-area`, `one-ground`, `still-page`, and `dead-press` point at places to look. They never outrank a scene that works. Then place, fail, retry, reload, and cancel an order yourself, at both widths.

*License: see [`../LICENSE`](../LICENSE) and [`../NOTICE.md`](../NOTICE.md).*
