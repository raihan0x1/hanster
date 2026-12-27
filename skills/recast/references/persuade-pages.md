# Persuade and Experience Pages

Load for landing pages, launches, product stories, and portfolios. [Craft recipes](./senior-craft-recipes.md) cover controls, tables, and forms. This file covers the page that has to earn attention and then take an order.

## See it working first

Two finished pages for fictional products. Render the one closer to your task, scroll it, order from it, then list its techniques:

- [`examples/tuk.html`](../examples/tuk.html), spring water. **A story:** one object falls through the page and changes with it.
- [`examples/lapis.html`](../examples/lapis.html), stacked crisps. **A product you configure:** the object itself is the control, and the choice repaints the page.

```sh
grep -n "PATTERN [a-z]" <skill-dir>/examples/{tuk,lapis}.html
```

Read the code under the few patterns you need. Take the reasoning, never the look: object, palette, fonts, and section order belong to those products. If your result could be mistaken for either, start the direction again. A service or a place needs a different page from a packaged product.

## 1. Find the one idea

Finish this sentence before layout: "Scrolling this page feels like ___, because the product ___." Tuk falls through a mountain because its water did. If the reason would suit a competitor, look further into the product: how it is made, what it weighs, how long it takes, what wears out.

- Choose **one object** that stays from the first screen to the order form. It should change when the reader learns or chooses something. A trade without one product can use its motif instead: a barber's pole, a boarding pass, a ledger line. Repeat it in photos, numbers, dividers, and the form.
- Change the **ground or the layout** with every chapter, taken from the subject. Give one colour a single meaning and keep it for that.
- Alternate loud and calm chapters. The order form is calm, and looks like something from the trade, such as a ticket or a label.

### Sketch three openings, then choose

The first idea is usually a headline on the left and an object on the right, and so is everyone else's. Before building, put three rough openings with real words and real shapes in one private HTML file. They must differ in **silhouette**, not in colour. Use at most one split. Others to try:

- One centred line over a strip of the product, or the name from edge to edge.
- A full picture with the first question of the form on it.
- A mosaic of unequal modules, or photos on a diagonal.
- An illustration along the bottom edge, with the words in its sky.
- The product at a scale nobody expects, cropped by the window.
- **Something usable:** the reader starts the task in the first screen, such as free chairs today or a tube to fill. At 390px the first available choice is visible without scrolling, so leave out hours that have passed.

Render all three at 1440 and 390 and look at them side by side. Choose the one that would be recognised with the logo hidden and that answers the reader's first question. Write one line on why in `.recast/brief.md`. The other two are private work. Show them only if the choice is close.

### Pictures

A page of type and boxes is a form. Show the thing being sold, whole and as people buy it, on the first screen: the tube as well as the crisp, the chair as well as the price list.

- **Places, food, and work being done need photos.** Use the project's own first, then an image generator if there is one, then openly licensed photos. Openverse needs no account. Search plain subject words, never the user's brand or details:

  ```sh
  curl -s "https://api.openverse.org/v1/images/?q=barber+haircut&license=cc0,pdm,by&page_size=20"
  ```

  It limits requests per day. When it refuses, use Wikimedia Commons with a generic client name:

  ```sh
  curl -s -A "photo-search/1.0" "https://commons.wikimedia.org/w/api.php?action=query&format=json&generator=search&gsrnamespace=6&gsrlimit=20&gsrsearch=barber+haircut+filetype:bitmap&prop=imageinfo&iiprop=url%7Cextmetadata&iiurlwidth=1600"
  ```

  Check `LicenseShortName` on each result. Prefer CC0, public domain, and CC BY. CC BY-SA also binds your edited version of the photo.

  Download several, look at each at full size, and keep the few that belong together. Save them locally with title, author, source, and licence in a credits file, and credit `by` photos on the page. Give the set one crop and one colour treatment. Say in the hand-off that they are stand-ins.
- **Every named person has a face beside the name**, such as each barber, teacher, or reviewer. Use the project's photos, or portraits from [Inkfolk](https://github.com/mdanassaif/Inkfolk) (`npm i inkfolk`, MIT, offline SVG; [how to use it](./senior-craft-recipes.md)). A name in bare type is unfinished, and a stranger's photo never carries an invented name.
- **A drawn or 3D product must pass the name test.** Capture it alone, without words. Would someone who hasn't read the page name it? If a crisp could be toast, fix its outline, thickness, and light, or use a photo.
- Offline or blocked, build the opening from type and the trade's motif, and say what is missing. Never leave a grey box or fake a photo with gradients.

## 2. UX before scenery

1. **Say what it is, for whom, and what to do next** on the first screen at 390px, with the main action visible.
2. **Ask for the need before the product.** Let people describe their situation, then hand over a filled-in choice they can change. Never open on an empty cart and a total of zero.
3. **Show every option without a click.** Flavours, services, and sizes each show a picture or colour, what it is like, and the price. A click chooses. It never reveals what the reader needed to choose.
4. **Show cost and limits early:** deposit, delivery fee, date, minimum, maximum. A limit explains itself when it is reached.
5. **Make mistakes cheap.** Keep input after an error, offer Undo instead of a question for reversible removal, and keep a half-filled form and the order after a closed tab. A placed order can be reopened and cancelled.
6. **Confirm where the reader is looking.** A form that closes shortens the page. Bring the confirmation and focus into the window.
7. **Tell the truth.** Label invented figures. A prototype says that nothing was sent.

Each async step is one tagged value, such as `idle | checking | ok | outside | invalid | failed`. Give reviewers a way to reach the rare ones, for example `?net=slow` and `?net=fail`.

## 3. Motion with a job

Plan it with the scene table in [motion and feel](./motion-and-feel.md). A landing page where scrolling only moves the text up is not finished.

Write one line per animation: "It shows ___." Cut it if the line is empty. Useful jobs: where something went, how much there is, what changed, what a control is attached to.

- **Scroll drives a value the reader can name** (depth, year, amount). Write that value on the page too. Never take over the scroll itself.
- **A pinned scene fills the window at every step.** Put the text that belongs to the step in the empty half, or shorten the scene. Half a blank screen reads as broken.
- **Change state first, then animate.** Closing the tab mid-animation must lose nothing.
- **Give motion that runs over 5 seconds by itself a visible pause button** and remember the choice.
- **Reduced motion** removes travel, loops, and spin. It keeps every fact and every control.

## 4. Canvas and WebGL

Use a scene only when the product gains from being seen that way. Words, prices, and controls stay in the DOM.

- Run one animation loop. Cancel the pending frame before drawing directly, or each resize adds another loop.
- Stop drawing when the scene is off screen, paused, or settled.
- Cap pixel ratio, and lower resolution before dropping frames.
- Provide a finished page without the scene, for missing WebGL, a lost context, and forced colours.
- Measure on a real GPU. Headless browsers often draw on the CPU and report false slowness.

## 5. Check before showing it

```sh
node <skill-dir>/scripts/page-check.mjs index.html --landing
```

Fix what it reports and run it again until it passes. It audits both themes, eight widths, words covered by art, touch sizes, reduced motion, pause controls, and resizing. `--landing` adds five reviews: `empty-area`, `one-ground`, `no-picture`, `still-page`, and `dead-press`. Resolve them too, or say why one stays. A pass means nothing is broken. It does not mean the page is good. Put your desktop captures beside the example's and write down where yours is emptier, flatter, or less specific to its subject. Fix the three largest gaps before showing it.

The check cannot use the page for you, so also try these by hand or in a script:

- Type a full postcode or code, then delete one digit at once. No answer may appear for the old value.
- Fail the request, retry, reload with a half-filled form, then place, reopen, and cancel an order.
- Swipe a sheet away, and use the skip link. The dialog really closes, and focus lands in the target.
- With a scene: take WebGL away while the page runs. The page stays complete.

Then run the full [QA](./stateful-qa-critic.md).

*License: see [`../LICENSE`](../LICENSE) and [`../NOTICE.md`](../NOTICE.md).*
