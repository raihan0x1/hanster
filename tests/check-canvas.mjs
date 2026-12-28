import { spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright';

const script = resolve('skills/canvas/scripts/board.mjs');
const root = mkdtempSync(join(tmpdir(), 'canvas-check-'));
const git = (cwd, ...args) => spawnSync('git', args, { cwd, encoding: 'utf8' });

const screensHead = '| ID | Screen | Reached by | Route | Source | Status |\n|---|---|---|---|---|---|\n';
const actionsHead = '| Screen | Control | Handler | Request | Backend | Data | After | Proof |\n|---|---|---|---|---|---|---|---|\n';
const findingsHead = '| ID | Screens | Problem | Proposal |\n|---|---|---|---|\n';
const base = {
  title: 'Toko Contoh',
  screens: [
    '| S01 | Orders | open the app; S03 > Finish; S01.b > Retry | /orders | orders.html | built |',
    '| S01.a | No orders yet | S01 > no data | /orders | orders.js:40 | built |',
    '| S01.b | List failed to load | S01 > server error; S01.a > Refresh | /orders | orders.js:52 | built |',
    '| S02 | Order detail | S01 > Open | /orders/{id} | detail.html | built |',
    '| S03 | Refund | S02 > Refund | /refund | - | planned |',
    '| S03.a | Nobody links here | unknown | /refund | - | planned |',
  ],
  actions: [
    '| S01 | Open | openOrder (orders.js:12) | - | - | - | S02 | clicked |',
    '| S01 | (every 3 seconds) | poll (orders.js:70) | GET /orders | listOrders (orders.go:20) | reads orders | list redraws | read |',
    '| S02 | Cancel order | onCancel (detail.js:12) | POST /orders/{id}/cancel | cancelOrder (orders.go:88) | writes orders, S3 bucket | S01, list reloads | clicked |',
    '| S02 | Print a \\| b | onPrint (detail.js:30) | GET /print | unknown | unknown | unknown | read |',
  ],
  findings: ['| F1 | S01.b, S01 | A server error looks like an empty list | Show the error and a retry button |'],
};
const render = (m) => `# Flow map: ${m.title}\n\nStack: example.\n\n## Screens\n${screensHead}${m.screens.join('\n')}\n\n## Actions\n${actionsHead}${m.actions.join('\n')}\n\n## Findings\n${findingsHead}${m.findings.join('\n')}\n`;


// A planned flow that is complete: every screen has a way in, a way out, and its empty and error states.
const flowsHead = '| ID | Flow | Screens | Empty | Error | Approved |\n|---|---|---|---|---|---|\n';
const plan = {
  title: 'Refunds',
  screens: [
    '| S01 | Orders | open the app; S01.b > Retry; S02 > Send refund | / | orders.html | built |',
    '| S01.a | No orders yet | S01 > no data | / | orders.js:40 | built |',
    '| S01.b | List failed to load | S01 > server error | / | orders.js:52 | planned |',
    '| S02 | Refund | S01 > Refund; S02.a > Try again | /refund | - | planned |',
    '| S02.a | Refund failed | S02 > server error | /refund | - | planned |',
  ],
  actions: ['| S02 | Send refund | sendRefund | POST /refund | unknown | writes refunds | S01 | planned |'],
  findings: ['| F1 | S01.b | An error looks like an empty list | Show the error and a retry button |'],
};
const flow = { id: 'A1', name: 'Refund an order', screens: 'S01, S01.a, S01.b, S02, S02.a', empty: 'S01.a; S02 not needed: always opened from an order', error: 'S01.b; S02.a', approved: '-' };
const withFlow = (change = {}, map = plan) => {
  const row = { ...flow, ...change };
  return `${render(map)}\n## Flows\n${flowsHead}| ${row.id} | ${row.name} | ${row.screens} | ${row.empty} | ${row.error} | ${row.approved} |\n`;
};
const swap = (from, to) => ({ ...plan, screens: plan.screens.map((row) => row.replace(from, to)) });
const agree = (map) => ({ ...map, screens: map.screens.map((row) => row.replace('| planned |', '| ready |')) });

let count = 0;
function project(change = {}, { repo = false } = {}) {
  const dir = join(root, `p${count++}`);
  mkdirSync(join(dir, 'docs'), { recursive: true });
  if (repo) assert.equal(git(dir, 'init', '-q').status, 0);
  writeFileSync(join(dir, 'docs/flow.md'), typeof change === 'string' ? change : render({ ...base, ...change }));
  return dir;
}
const build = (dir, ...args) => spawnSync(process.execPath, [script, dir, ...args], { encoding: 'utf8' });
const board = (dir) => join(dir, '.canvas/board.html');

async function openBoard(browser, dir, viewport = { width: 1440, height: 900 }, more = {}) {
  const context = await browser.newContext({ viewport, ...more });
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  const page = await context.newPage();
  page.setDefaultTimeout(4000);
  page.problems = [];
  page.on('pageerror', (error) => page.problems.push(String(error)));
  page.on('console', (message) => message.type() === 'error' && page.problems.push(message.text()));
  page.on('request', (request) => /^(file|data|blob):/.test(request.url()) || page.problems.push(`network: ${request.url()}`));
  await page.goto(pathToFileURL(board(dir)).href);
  await page.locator('.card').first().waitFor();
  return page;
}
const heading = (page) => page.locator('dialog h2').innerText();
const isOpen = (page) => page.locator('dialog').evaluate((dialog) => dialog.open);
const camera = (page) => page.locator('#world').evaluate((world) => world.style.transform);
const card = (page, id) => page.locator(`[data-id="${id}"]`);
// The smallest map text on the board, as the eye sees it at the current zoom.
const smallestText = (page) => page.evaluate(() => Math.min(...[...document.querySelectorAll('.title b, .title .st, .way b, .way span:not(.sr), .pill span, .more, .pin')].filter((node) => node.checkVisibility() && node.offsetHeight).map((node) => parseFloat(getComputedStyle(node).fontSize) * node.getBoundingClientRect().height / node.offsetHeight)));
const copied = async (page) => {
  await page.getByRole('button', { name: /^Copy notes/ }).click();
  return page.evaluate(() => navigator.clipboard.readText());
};

async function withImages(browser, change) {
  const dir = project(change);
  const shots = join(dir, '.canvas/shots');
  assert.equal(build(dir, '--init').status, 0);
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  await page.setContent('<body style="margin:0;background:#fff;font:32px sans-serif"><h1>Orders</h1><button style="position:absolute;left:128px;top:160px;width:256px;height:80px">Open</button>');
  await page.screenshot({ path: join(shots, 'S01.png') });
  await page.close();
  writeFileSync(join(shots, 'S01.a.png'), 'not an image');
  writeFileSync(join(shots, 'S02.png'), '');
  writeFileSync(join(shots, 'S50.png'), 'x');
  writeFileSync(join(shots, 'S01.json'), JSON.stringify({ Open: [10, 20, 20, 10], '(every 3 seconds)': [50, 20, 20, 10], 'Copy link': [75, 20, 15, 10], Ghost: [1, 1, 1, 1], 'server error': [10, 90, 5, 50], Refund: [1, 1, 1, 1], 'no data': [90, 90, 50, 5], 'Off edge': [10, 100, 20, 0.1] }));
  writeFileSync(join(shots, 'S02.json'), '{');
  const result = build(dir);
  assert.equal(result.status, 0, result.stderr);
  for (const note of [/S50\.png/, /"Ghost"/, /"server error" needs four numbers/, /"no data" needs four numbers/, /"Off edge" needs four numbers/, /S02\.json is not valid/]) assert.match(result.stderr, note);
  return dir;
}

const hostile = '<img src=x onerror=window.pwned=1></script><script>window.pwned=1</script>';
const risky = {
  title: `Toko $& ${hostile}`,
  screens: [...base.screens, `| S04 | ${hostile} | S02 > ${hostile} | ${hostile} | ${hostile} | built |`],
  actions: [...base.actions, '| S01 | Copy link | copyLink (orders.js:44) | - | - | writes clipboard | S01, link copied | clicked |', `| S04 | ${hostile} | ${hostile} | ${hostile} | ${hostile} | ${hostile} | ${hostile} | read |`],
  findings: [...base.findings, `| F2 | S04 | ${hostile} | ${hostile} |`],
};

async function checkBoard(browser) {
  const dir = await withImages(browser, risky);
  const page = await openBoard(browser, dir);
  assert.equal(await page.locator('.card').count(), 7);
  assert.equal(await page.title(), `${risky.title} · Canvas`);

  // Screens, status, arrows and findings come from the map.
  assert.equal(await card(page, 'S01').locator('img').count(), 1);
  for (const [id, name] of [['S01.a', 'No orders yet'], ['S02', 'Order detail'], ['S03', 'Refund']]) {
    assert.equal(await card(page, id).locator('img').count(), 0, `${id} shows a broken image`);
    assert.match(await card(page, id).locator('.blank').innerText(), new RegExp(`${id}[^]*${name}`));
  }
  assert.match(await card(page, 'S03').innerText(), /Planned/);
  assert.match(await card(page, 'S03.a').innerText(), /Planned/);
  assert.match(await card(page, 'S01').innerText(), /Built/);
  assert.equal(await page.getByRole('button', { name: /^S01 Orders/ }).count(), 1, 'a card does not say its screen name');
  assert.match(await page.locator('.exit[data-from="S01.b"][data-to="S01"]').innerText(), /Retry/);
  const arrows = await page.locator('path[data-from], .exit[data-from]').evaluateAll((paths) => paths.map((path) => `${path.dataset.from}>${path.dataset.to}`).sort());
  assert.deepEqual(arrows, ['S01.a>S01.b', 'S01.b>S01', 'S01>S01.a', 'S01>S01.b', 'S01>S02', 'S02>S03', 'S02>S04', 'S03>S01']);
  assert.deepEqual((await page.locator('.pill').allInnerTexts()).filter((text) => !text.includes('<')).sort(), ['Finish', 'Open', 'Refund']);
  assert.ok(await smallestText(page) >= 12, `text on the whole board is ${await smallestText(page)} px`);
  assert.match(await page.locator('.way[data-to="S01.b"]').innerText(), /server error[^]*No orders yet: Refresh/);
  assert.match(await page.locator('.way[data-to="S03.a"]').innerText(), /No way in yet/);
  assert.match(await card(page, 'S01.b').innerText(), /F1/);

  // A click on the picture moves on or opens the trace.
  await card(page, 'S01').click();
  assert.equal(await heading(page), 'Orders');
  assert.match(await page.locator('.sides.in').innerText(), /open the app[^]*Finish[^]*Refund[^]*Retry[^]*List failed to load/);
  assert.match(await page.locator('.sides.out').innerText(), /Open[^]*Order detail/);
  assert.equal(await page.locator('.strip .thumb').count(), 3, 'a screen does not list its states');
  assert.ok(await page.locator('.frame img').evaluate((image) => { const box = image.getBoundingClientRect(), room = document.querySelector('.shot').getBoundingClientRect(); return box.width > 400 && box.left >= room.left && box.right <= room.right && box.top >= room.top && box.bottom <= room.bottom; }), 'the opened screen is tiny or cut off');
  await page.getByRole('button', { name: /^\(every 3 seconds\), show/ }).click();
  assert.match(await page.locator('dialog details[open]').innerText(), /Not checked[^]*GET \/orders[^]*listOrders[^]*orders\.go:20[^]*reads orders/);
  await page.getByRole('button', { name: /^Copy link, show/ }).click();
  assert.match(await page.locator('dialog details[open]', { hasText: 'Copy link' }).innerText(), /copyLink[^]*writes clipboard[^]*S01, link copied/);
  await page.getByRole('button', { name: /^Open, go to S02/ }).click();
  assert.equal(await heading(page), 'Order detail');
  assert.equal(await page.evaluate(() => document.activeElement.textContent), 'Order detail', 'focus follows the new screen');
  await page.locator('summary', { hasText: 'Cancel order' }).click();
  const trace = await page.locator('dialog details[open]').innerText();
  assert.match(trace, /Clicked/);
  for (const part of ['onCancel', 'detail.js:12', 'POST /orders/{id}/cancel', 'cancelOrder', 'orders.go:88', 'writes orders, S3 bucket', 'S01, list reloads']) assert.ok(trace.includes(part), `trace lacks ${part}`);
  await page.locator('summary', { hasText: 'Print a | b' }).click();
  assert.match(await page.locator('dialog details[open]', { hasText: 'Print' }).innerText(), /Not checked[^]*Not known yet/);
  await page.locator('dialog .go', { hasText: 'S03' }).click();
  assert.equal(await heading(page), 'Refund');

  // Notes survive a reload, a rebuilt map, and damaged storage.
  await page.locator('dialog textarea').fill('Move the button up\nand make it red +-0');
  const still = await camera(page);
  for (const pressed of ['ArrowLeft', '+', '0']) {
    await page.locator('dialog textarea').press(pressed);
    assert.equal(await camera(page), still, `typing ${pressed} in a note moved the board`);
  }
  assert.match(await page.locator('dialog textarea').inputValue(), /\+0/, 'a note loses the board shortcut characters');
  await page.keyboard.press('Escape');
  assert.equal(await isOpen(page), false);
  const text = await copied(page);
  assert.match(text, /S03 Refund/);
  assert.match(text, /Move the button up\n\s+and make it red/);
  await page.reload();
  assert.match(await page.getByRole('button', { name: /^Copy notes/ }).innerText(), /1/);
  assert.match(await card(page, 'S03').innerText(), /Note/);
  writeFileSync(join(dir, 'docs/flow.md'), render({ ...base, screens: base.screens.filter((row) => !row.startsWith('| S03')).map((row) => row.replace('; S03 > Finish', '')) }));
  const rebuilt = build(dir);
  assert.equal(rebuilt.status, 0, rebuilt.stderr);
  await page.reload();
  assert.match(await copied(page), /S03[^]*Move the button up/, 'a note on a removed screen is lost');
  for (const junk of ['[1]', 'null', '{"S01":5}', '{']) {
    await page.evaluate((value) => Object.keys(localStorage).forEach((name) => localStorage.setItem(name, value)), junk);
    await page.reload();
    await card(page, 'S01').waitFor();
    assert.equal(await page.getByRole('button', { name: /^Copy notes/ }).isDisabled(), true);
  }

  // Mouse: dragging moves the board without opening a screen. Keyboard still opens one afterwards.
  const before = await camera(page);
  const spot = await card(page, 'S01').boundingBox();
  await page.mouse.move(spot.x + 20, spot.y + 20);
  await page.mouse.down();
  await page.mouse.move(spot.x + 120, spot.y + 80, { steps: 4 });
  await page.mouse.up();
  assert.notEqual(await camera(page), before);
  assert.equal(await isOpen(page), false);
  await card(page, 'S01').focus();
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  assert.equal(await page.evaluate(() => document.activeElement.dataset.id), 'S01.a');
  await page.keyboard.press('Enter');
  assert.equal(await isOpen(page), true, 'Enter does nothing after a drag');
  await page.keyboard.press('Escape');
  for (const key of ['ArrowRight', 'ArrowUp', '+', '-', '0']) {
    const from = await camera(page);
    await page.keyboard.press(key);
    assert.notEqual(await camera(page), from, `${key} does not move the board`);
  }
  await page.keyboard.press('0');
  const overview = await camera(page);
  await card(page, 'S01').click();
  await page.keyboard.press('Escape');
  assert.equal(await isOpen(page), false);
  await page.waitForFunction(() => document.activeElement?.dataset.id === 'S01');
  assert.equal(await camera(page), overview, 'closing a screen moves the board');
  // A card that ended up out of view is brought back, at the same zoom.
  await card(page, 'S01').focus();
  await page.keyboard.press('Shift+Tab');
  await page.keyboard.press('Tab');
  await page.keyboard.press('Enter');
  const close = (await camera(page)).match(/scale.*/)[0];
  await page.locator('.sides.out .go', { hasText: 'S02' }).click();
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => {
    const box = document.querySelector('[data-id="S02"]').getBoundingClientRect();
    return box.right > 0 && box.bottom > 0 && box.left < innerWidth && box.top < innerHeight;
  });
  assert.equal((await camera(page)).match(/scale.*/)[0], close);

  // A refused copy says so and offers the text.
  await card(page, 'S02').focus();
  await page.keyboard.press('Enter');
  await page.locator('dialog textarea').first().fill('copy me');
  await page.keyboard.press('Escape');
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true });
    document.execCommand = () => false;
  });
  await page.getByRole('button', { name: /^Copy notes/ }).click();
  assert.equal(await page.locator('#toast').isVisible(), false, 'claims a refused copy worked');
  assert.match(await page.locator('#manual textarea').inputValue(), /S02[^]*copy me/);
  const parked = await camera(page);
  await page.keyboard.press('ArrowLeft');
  assert.equal(await camera(page), parked);
  await page.locator('#manual button').click();
  assert.equal(await page.locator('#manual').isVisible(), false);
  await page.keyboard.press('0');
  const wheel = await camera(page);
  await page.mouse.wheel(0, 120);
  await page.waitForFunction((from) => document.querySelector('#world').style.transform !== from, wheel);
  assert.equal(await page.evaluate(() => window.pwned), undefined, 'map text ran as code');
  assert.deepEqual(page.problems, []);
  await page.context().close();
}

// States lie in a deck. A deck that holds a problem starts open.
async function checkDecks(browser) {
  const dir = project({ screens: [...base.screens, '| S02.a | Detail failed | S02 > server error | /orders/{id} | detail.js:9 | built |', '| S02.b | Order is gone | S02 > not found | /orders/{id} | detail.js:20 | built |'] });
  assert.equal(build(dir).status, 0);
  const page = await openBoard(browser, dir);
  const deck = page.locator('[data-deck="S02"]');
  for (const id of ['S01.b', 'S03.a']) assert.equal(await card(page, id).count(), 1, `${id} has a problem but is hidden`);
  assert.equal(await card(page, 'S02.a').count(), 0);
  assert.match(await deck.innerText(), /2 more states/);
  const where = async (id) => { const { x, y } = await card(page, id).boundingBox(); return [Math.round(x), Math.round(y)]; };
  const before = await where('S02');
  await deck.focus();
  await page.keyboard.press('Enter');
  assert.equal(await card(page, 'S02.a').count(), 1, 'Enter does not open a deck');
  assert.equal(await deck.getAttribute('aria-expanded'), 'true');
  assert.equal(await page.evaluate(() => document.activeElement.dataset.deck), 'S02', 'opening a deck loses the keyboard');
  assert.deepEqual(await where('S02'), before, 'the screen jumps away when its deck opens');

  // A note on a hidden state shows on its screen, and closing a hidden state opens its deck.
  await card(page, 'S02.b').focus();
  await page.keyboard.press('Enter');
  await page.locator('dialog textarea').fill('say what happened');
  await page.keyboard.press('Escape');
  assert.match(await card(page, 'S02.b').innerText(), /Note/);
  await deck.click();
  assert.equal(await card(page, 'S02.b').count(), 0);
  assert.match(await card(page, 'S02').innerText(), /Note/, 'a note vanishes with its closed deck');
  await card(page, 'S02').click();
  await page.locator('.strip .thumb', { hasText: 'Detail failed' }).click();
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => document.activeElement?.dataset.id === 'S02.a');
  assert.deepEqual(page.problems, []);
  await page.context().close();
}

async function checkPhone(browser) {
  const dir = await withImages(browser, risky);
  assert.equal(build(dir, '--lang', 'id').status, 0);
  const page = await openBoard(browser, dir, { width: 390, height: 844 }, { hasTouch: true, isMobile: true });
  assert.equal(await page.locator('html').getAttribute('lang'), 'id');
  const inView = async (where) => {
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390, `${where} scrolls sideways`);
    const outside = await page.locator('header button, #tools button, dialog[open] button:not(.area), dialog[open] summary').evaluateAll((all) => all.filter((node) => {
      const box = node.getBoundingClientRect();
      return node.checkVisibility() && (box.left < 0 || box.right > innerWidth || box.height < 40);
    }).map((node) => node.textContent));
    assert.deepEqual(outside, [], `${where}: controls cut off or too small`);
  };
  await inView('board');
  const first = await card(page, 'S01').boundingBox();
  assert.ok(first.width > 280 && first.x >= 0 && first.x + first.width <= 390, `a phone starts on a readable first screen, got ${JSON.stringify(first)}`);

  // Fingers: one drags, two zoom, and neither opens a screen.
  const touch = await page.context().newCDPSession(page);
  const fingers = async (...steps) => {
    for (const [index, points] of steps.entries()) await touch.send('Input.dispatchTouchEvent', { type: index ? 'touchMove' : 'touchStart', touchPoints: points.map(([x, y], id) => ({ x, y, id })) });
    await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  };
  const scale = async () => Number((await camera(page)).match(/scale\(([\d.]+)\)/)[1]);
  const start = await camera(page), size = await scale();
  await fingers([[200, 300]], [[200, 340]], [[200, 380]]);
  assert.notEqual(await camera(page), start, 'one finger does not drag');
  assert.equal(await scale(), size);
  await fingers([[180, 400], [220, 400]], [[150, 400], [250, 400]], [[100, 400], [300, 400]]);
  assert.ok(await scale() > size * 1.5, 'two fingers do not zoom');
  assert.equal(await isOpen(page), false);
  await page.getByRole('button', { name: 'Lihat semua' }).tap();
  const zoomed = await camera(page);
  await page.getByRole('button', { name: 'Perbesar' }).tap();
  assert.notEqual(await camera(page), zoomed);
  await page.getByRole('button', { name: /^Temuan/ }).tap();
  await page.locator('#list button').first().tap();
  assert.equal(await heading(page), 'List failed to load');
  assert.match(await page.locator('dialog').innerText(), /A server error looks like an empty list[^]*Show the error and a retry button/);
  await page.locator('dialog .go', { hasText: /S01$/ }).first().tap();
  await page.locator('summary', { hasText: 'every 3 seconds' }).tap();
  assert.match(await page.locator('dialog details[open]').innerText(), /Belum dicek[^]*membaca orders/);
  await inView('screen');
  await page.locator('dialog textarea').fill('catatan dari HP');
  await page.getByRole('button', { name: 'Kembali ke papan' }).tap();
  await page.getByRole('button', { name: /^Salin catatan/ }).tap();
  assert.match(await page.evaluate(() => navigator.clipboard.readText()), /S01 Orders[^]*catatan dari HP/);
  assert.equal(await page.evaluate(() => window.pwned), undefined);
  assert.deepEqual(page.problems, []);
  await page.context().close();
}

// A plan is shown as a picture next to what exists today, and approval is a sentence the user sends.
async function checkPlans(browser) {
  const dir = project(withFlow());
  assert.equal(build(dir, '--init').status, 0);
  const shoot = await browser.newPage({ viewport: { width: 640, height: 400 } });
  for (const [path, color] of [['shots/S01.b', '#c00'], ['plans/S01.b', '#0a0'], ['plans/S02', '#00c'], ['plans/S01', '#ccc']]) {
    await shoot.setContent(`<body style="background:${color}">`);
    await shoot.screenshot({ path: join(dir, `.canvas/${path}.png`) });
  }
  await shoot.close();
  writeFileSync(join(dir, '.canvas/plans/S01.b.html'), '<p>source of the drawing</p>');
  writeFileSync(join(dir, '.canvas/plans/S02.json'), JSON.stringify({ 'Send refund': [10, 10, 30, 20] }));
  const made = build(dir);
  assert.equal(made.status, 0, made.stderr);
  assert.match(made.stderr, /plans\/S01\.png.*built/, 'a plan for a finished screen goes unnoticed');
  assert.doesNotMatch(made.stderr, /html/);
  assert.match(made.stdout, /3 without an image: S01, S01\.a, S02\.a/);

  const page = await openBoard(browser, dir);
  const color = (where) => page.locator(where).evaluate((image) => {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 1;
    const context = canvas.getContext('2d');
    context.drawImage(image, 0, 0, 1, 1);
    return [...context.getImageData(0, 0, 1, 1).data].slice(0, 3).join();
  });
  assert.equal(await color('[data-id="S01.b"] img'), '0,170,0', 'the board shows the plan');
  await card(page, 'S01.b').click();
  assert.equal(await color('.frame img'), '0,170,0');
  assert.match(await page.locator('dialog').innerText(), /Show the error and a retry button/);
  await page.getByRole('button', { name: 'Now', exact: true }).click();
  assert.equal(await color('.frame img'), '204,0,0', 'the current look is gone');
  assert.equal(await page.getByRole('button', { name: 'Now', exact: true }).getAttribute('aria-pressed'), 'true');
  await page.getByRole('button', { name: 'Plan', exact: true }).click();
  assert.equal(await color('.frame img'), '0,170,0');
  await page.keyboard.press('Escape');
  await card(page, 'S02').click();
  assert.equal(await page.getByRole('button', { name: 'Now', exact: true }).count(), 0, 'a new screen has no current look');
  await page.getByRole('button', { name: /^Send refund, show/ }).click();
  assert.match(await page.locator('dialog details[open]').innerText(), /Planned/);
  await page.keyboard.press('Escape');

  await page.getByRole('button', { name: /^Plans/ }).click();
  assert.match(await page.locator('#plans').innerText(), /Refund an order[^]*waiting for your approval/i);
  await page.getByRole('button', { name: 'Copy approval' }).click();
  assert.match(await page.evaluate(() => navigator.clipboard.readText()), /approve.*A1.*Refund an order/i);
  assert.deepEqual(page.problems, []);

  writeFileSync(join(dir, 'docs/flow.md'), withFlow({ empty: 'S01.a' }));
  assert.equal(build(dir, '--lang', 'id').status, 0);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.reload();
  await page.getByRole('button', { name: /^Rencana/ }).click();
  assert.match(await page.locator('#plans').innerText(), /S02[^\n]*keadaan kosong/);
  assert.equal(await page.getByRole('button', { name: 'Salin persetujuan' }).count(), 0, 'an unfinished flow can be approved');
  const cut = await page.locator('header button').evaluateAll((all) => all.filter((node) => node.checkVisibility() && node.getBoundingClientRect().right > innerWidth).length);
  assert.equal(cut, 0);

  writeFileSync(join(dir, 'docs/flow.md'), withFlow({ approved: '2026-12-28 "go ahead with A1"' }, agree(plan)));
  assert.equal(build(dir).status, 0);
  await page.reload();
  assert.match(await card(page, 'S02').innerText(), /Ready to build/);
  await page.getByRole('button', { name: /^Plans/ }).click();
  assert.match(await page.locator('#plans').innerText(), /Approved[^]*go ahead with A1/);
  assert.equal(await page.getByRole('button', { name: 'Copy approval' }).count(), 0);
  assert.deepEqual(page.problems, []);
  await page.context().close();
}

// After the code changed, each screen that looks different gets one question. The rest stays quiet.
async function checkDifferences(browser) {
  const dir = project();
  assert.equal(build(dir, '--init').status, 0);
  const shoot = await browser.newPage({ viewport: { width: 320, height: 200 } });
  const photo = async (path, color) => {
    await shoot.setContent(`<body style="background:${color}">`);
    await shoot.screenshot({ path: join(dir, `.canvas/${path}.png`) });
  };
  for (const id of ['S01', 'S01.a', 'S02']) await photo(`shots/${id}`, '#ddd');
  writeFileSync(join(dir, '.canvas/shots/S01.json'), JSON.stringify({ Open: [1, 1, 10, 10] }));
  await photo('new/S01', '#0a0');
  await photo('new/S01.a', '#00c');
  await photo('new/S02', '#ddd');
  await photo('new/S01.b', '#ddd');
  await photo('new/S03', '#ddd');
  const first = build(dir);
  assert.equal(first.status, 0, first.stderr);
  assert.match(first.stdout, /Different from the agreed look: S01, S01\.a\./);
  assert.match(first.stdout, /Same as the agreed look: S02$/m);
  assert.match(first.stderr, /S01\.b has no agreed photo/);
  assert.match(first.stderr, /new\/S03\.png is not compared.*planned/);

  const page = await openBoard(browser, dir);
  await page.getByRole('button', { name: 'Findings (3)' }).click();
  assert.match(await page.locator('#list').innerText(), /Different: Orders[^]*Different: No orders yet/);
  assert.match(await card(page, 'S01').innerText(), /Different/);
  assert.doesNotMatch(await card(page, 'S02').innerText(), /Different/, 'an unchanged screen is reported');
  await page.locator('#list button', { hasText: 'Different: Orders' }).click();
  const look = () => page.locator('.frame img').getAttribute('src');
  const now = await look();
  await page.getByRole('button', { name: 'Before', exact: true }).click();
  assert.notEqual(await look(), now, 'before and after look the same');
  await page.getByRole('button', { name: 'Go back to the design' }).click();
  await page.getByRole('button', { name: 'The code is right' }).click();
  assert.equal(await page.getByRole('button', { name: 'Go back to the design' }).getAttribute('aria-pressed'), 'false');
  await page.keyboard.press('Escape');
  const text = await copied(page);
  assert.match(text, /S01 Orders.*The code is right/);
  assert.doesNotMatch(text, /S01\.a|design/, 'an unanswered screen got an answer');
  await page.reload();
  assert.match(await copied(page), /S01 Orders.*The code is right/, 'an answer is lost on reload');

  // A newer difference on the same screen asks again.
  await photo('new/S01', '#c00');
  assert.equal(build(dir).status, 0);
  await page.reload();
  assert.equal(await page.getByRole('button', { name: /^Copy notes/ }).isDisabled(), true, 'an old answer is reused for a new difference');
  assert.deepEqual(page.problems, []);
  await page.context().close();
  await shoot.close();

  // Accepting checks everything first, then replaces the photo and leaves no stale areas or plan behind.
  const files = (folder) => readdirSync(join(dir, '.canvas', folder)).sort();
  const before = [files('shots'), files('new')];
  for (const [ids, message] of [['S01,S99', /S99 is not in the map/], ['S01,S03', /S03 is planned/], ['S01,S03.a', /S03\.a is planned/]]) {
    const refused = build(dir, '--accept', ids);
    assert.equal(refused.status, 1);
    assert.match(refused.stderr, message);
    assert.deepEqual([files('shots'), files('new')], before, 'a refused accept moved files');
  }
  assert.equal(build(dir, '--accept').status, 2);
  assert.equal(build(dir, '--accept', '../x').status, 2);
  writeFileSync(join(dir, '.canvas/plans/S01.png'), 'plan');
  writeFileSync(join(dir, '.canvas/plans/S01.html'), 'source');
  const wanted = readFileSync(join(dir, '.canvas/new/S01.png'));
  const accepted = build(dir, '--accept', 'S01');
  assert.equal(accepted.status, 0, accepted.stderr);
  assert.match(accepted.stdout, /Different from the agreed look: S01\.a\./);
  assert.deepEqual(readFileSync(join(dir, '.canvas/shots/S01.png')), wanted);
  assert.deepEqual(files('plans'), ['S01.html']);
  assert.ok(!files('shots').includes('S01.json'), 'areas of the old photo stay on the new one');
  assert.ok(!files('new').includes('S01.png'));
  assert.equal(build(dir, '--accept', 'S01').status, 1, 'accepts without a photo');
}

// A big app lists every page and shows one module at a time.
async function checkModules(browser) {
  const modules = (rows) => `${render(base)}\n## Modules\n| ID | Module | Screens |\n|---|---|---|\n${rows}\n`;
  for (const [name, rows, message] of [
    ['unknown screen', '| M1 | Shop | S01, S88 |', /M1.*S88/],
    ['screen in two modules', '| M1 | Shop | S01 |\n| M2 | Money | S01, S03 |', /S01 is in both M1 and M2/],
    ['a state', '| M1 | Shop | S01.a |', /S01\.a.*whole screens/],
    ['empty module', '| M1 | Shop | - |', /M1 does not name a screen/],
    ['repeated ID', '| S01 | Shop | S02 |', /S01 is already used/],
  ]) {
    const refused = build(project(modules(rows)));
    assert.equal(refused.status, 1, `${name} was accepted`);
    assert.match(refused.stderr, message, name);
  }
  assert.match(build(project(modules('| M1 | Shop | S01 |'))).stderr, /not in any module: S02, S03$/m);

  const dir = project(modules('| M1 | Shop | S01, S02 |\n| M2 | Money | S03 |'));
  assert.equal(build(dir).status, 0);
  const page = await openBoard(browser, dir, { width: 390, height: 844 });
  const cards = () => page.locator('.card').evaluateAll((all) => all.map((node) => node.dataset.id).sort());
  assert.equal((await cards()).length, 6);
  const parts = await page.locator('.part').evaluateAll((all) => all.map((node) => [node.textContent, Math.round(node.getBoundingClientRect().top)]));
  assert.deepEqual(parts.map(([name]) => name), ['Shop', 'Money']);
  const top = async (id) => Math.round((await page.locator(`[data-id="${id}"] .title`).boundingBox()).y);
  assert.ok(parts[0][1] < await top('S01') && await top('S02') < parts[1][1] && parts[1][1] < await top('S03'), 'screens stand under the wrong module');
  assert.deepEqual(await page.locator('path[data-a]').evaluateAll((all) => all.map((path) => path.dataset.to)), ['S02'], 'arrows run between modules');
  await page.getByRole('button', { name: 'Modules: All screens' }).click();
  await page.locator('#parts button', { hasText: 'Shop' }).click();
  assert.equal(await page.locator('#parts').isVisible(), false);
  assert.deepEqual(await cards(), ['S01', 'S01.a', 'S01.b', 'S02']);
  assert.deepEqual(await page.locator('path[data-a]').evaluateAll((all) => all.map((path) => path.dataset.to)), ['S02'], 'an arrow points outside the module');
  const cut = await page.locator('header button, #tools button, #modules').evaluateAll((all) => all.filter((node) => node.checkVisibility()).map((node) => node.getBoundingClientRect()).filter((box) => box.right > innerWidth || box.left < 0 || box.height < 40).length);
  assert.equal(cut, 0);
  // The opened screen still leads to other modules, and the board follows.
  await card(page, 'S02').focus();
  await page.keyboard.press('Enter');
  await page.locator('.sides.out .go', { hasText: 'S03' }).click();
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => document.activeElement?.dataset.id === 'S03');
  assert.deepEqual(await cards(), ['S03', 'S03.a']);
  assert.match(await page.locator('#modules').innerText(), /Money/);
  assert.deepEqual(page.problems, []);
  await page.context().close();
}

// A larger app: nothing overlaps, and every way in has an arrow or a label.
async function checkLayout(browser, tall = false) {
  const two = (n) => String(n).padStart(2, '0');
  const screens = [];
  for (let n = 1; n <= 24; n++) {
    screens.push(`| S${two(n)} | Screen ${n} ${'with a long name '.repeat(n % 5)} | ${n === 1 ? 'open the app' : `S${two(Math.ceil(n / 3))} > step ${n}; S24 > back to ${n}`}${n % 8 > 1 ? `; S${two(n)}.a > try again; S${two(n)}.b > a rather long label for going back` : ''} | /${n} | a.js | built |`);
    for (let k = 0; k < n % 8; k++) screens.push(`| S${two(n)}.${'abcdefgh'[k]} | State ${k} | S${two(n)} > something quite long happens here, number ${k}${k > 1 ? `; S${two(n)}.a > next ${k}` : ''} | /${n} | a.js | built |`);
  }
  const dir = project({ screens, actions: [], findings: [] });
  if (tall) {
    // Phone screens keep their states beside them instead of underneath.
    assert.equal(build(dir, '--init').status, 0);
    const shoot = await browser.newPage({ viewport: { width: 390, height: 844 } });
    await shoot.screenshot({ path: join(dir, '.canvas/shots/S01.png') });
    await shoot.close();
  }
  assert.equal(build(dir).status, 0);
  const page = await openBoard(browser, dir);
  assert.ok(await smallestText(page) >= 12, `a large board starts at ${await smallestText(page)} px`);
  assert.ok((await card(page, 'S01').boundingBox()).x > 0);
  await page.locator('#fit').click();
  const check = () => page.evaluate(async () => {
    await Promise.all(document.getAnimations().map((animation) => animation.finished));
    const boxes = [...document.querySelectorAll('.card, .title, .way, .more, .pill')].filter((node) => node.checkVisibility()).map((node) => ({ name: `${node.className} ${node.closest('[data-id]')?.dataset.id ?? node.dataset.deck ?? node.textContent}`, box: node.getBoundingClientRect() }));
    const wrong = [];
    boxes.forEach((a, i) => boxes.slice(i + 1).forEach((b) => {
      const wide = Math.min(a.box.right, b.box.right) - Math.max(a.box.left, b.box.left);
      const tall = Math.min(a.box.bottom, b.box.bottom) - Math.max(a.box.top, b.box.top);
      if (wide > 0.5 && tall > 0.5) wrong.push(`${a.name} x ${b.name}`);
    }));
    const stage = document.querySelector('#stage').getBoundingClientRect();
    for (const { name, box } of boxes) if (box.left < stage.left || box.right > stage.right || box.top < stage.top || box.bottom > stage.bottom) wrong.push(`${name} is outside`);
    // Every line ends at its target and never runs across a picture.
    const scale = Number(document.querySelector('#world').style.transform.match(/scale\(([\d.]+)/)[1]);
    const pics = new Map([...document.querySelectorAll('.card')].map((node) => [node.dataset.id, node.getBoundingClientRect()]));
    const titles = [...document.querySelectorAll('.title')].filter((node) => node.checkVisibility()).map((node) => [node.closest('[data-id]')?.dataset.id, node.getBoundingClientRect()]);
    const count = { tree: 0, link: 0 };
    for (const path of document.querySelectorAll('path[data-from]')) {
      const { from, to, a, b } = path.dataset, kind = a ? 'link' : 'tree';
      count[kind]++;
      const length = path.getTotalLength(), matrix = path.getScreenCTM();
      const at = (n) => path.getPointAtLength(n).matrixTransform(matrix);
      const near = (id, point) => { const box = pics.get(id); return Math.hypot(Math.max(box.left - point.x, 0, point.x - box.right), Math.max(box.top - point.y, 0, point.y - box.bottom)) < (a ? 56 : 14) * scale; };
      if (!near(a ?? from, at(0)) || !near(b ?? to, at(length))) wrong.push(`${from}>${to} is not attached`);
      for (let n = 0; n <= length; n += 8) {
        const point = at(n);
        const hit = [...pics].find(([, box]) => point.x > box.left + 0.5 && point.x < box.right - 0.5 && point.y > box.top + 0.5 && point.y < box.bottom - 0.5);
        if (hit) { wrong.push(`${from}>${to} crosses ${hit[0]}`); break; }
        const hitTitle = a && titles.find(([, box]) => point.x > box.left + 0.5 && point.x < box.right - 0.5 && point.y > box.top + 0.5 && point.y < box.bottom - 0.5);
        if (hitTitle) { wrong.push(`${from}>${to} crosses title ${hitTitle[0]}`); break; }
      }
    }
    return { wrong, count };
  });
  const closed = await check();
  assert.deepEqual(closed.wrong, []);
  assert.ok(closed.count.link > 40, `only ${closed.count.link} arrows`);
  for (const id of await page.locator('[data-deck]').evaluateAll((all) => all.map((node) => node.dataset.deck))) {
    const spot = async () => { const { x, y } = await card(page, id).boundingBox(); return [Math.round(x), Math.round(y)]; };
    const before = await spot();
    await page.locator(`[data-deck="${id}"]`).press('Enter');
    assert.deepEqual(await spot(), before, `${id} jumps away when its deck opens`);
  }
  await page.locator('#fit').click();
  const open = await check();
  assert.deepEqual(open.wrong, []);
  assert.equal(open.count.tree, 84);
  // Many arrows stay quiet until you point at a screen.
  assert.equal(await page.locator('.pill').filter({ visible: true }).count() < 24, true, 'labels of a large board all shout at once');
  await card(page, 'S24').hover();
  assert.ok(await page.locator('.pill.hot').count() >= 23, 'pointing at a screen does not show its arrows');
  if (tall) {
    await card(page, 'S01').focus();
    await page.keyboard.press('Enter');
    assert.ok(await page.locator('.frame img').evaluate((image) => { const box = image.getBoundingClientRect(), room = document.querySelector('.shot').getBoundingClientRect(); return box.height > 300 && box.top >= room.top && box.bottom <= room.bottom; }), 'a tall screen is tiny or cut off');
  }
  assert.deepEqual(page.problems, []);
  await page.context().close();
}

try {
  // One self-contained file.
  const good = project();
  const made = build(good);
  assert.equal(made.status, 0, made.stderr);
  assert.deepEqual(readdirSync(join(good, '.canvas')), ['board.html']);
  assert.match(made.stdout, /6 screens/);
  assert.match(made.stdout, /6 without an image: S01, S01\.a/);
  assert.match(made.stdout, /2 of 4 controls not checked/);

  // A broken map stops the build, names the ID, and leaves no board behind.
  const plus = (key, row) => ({ [key]: [...base[key], row] });
  const broken = [
    ['duplicate screen', plus('screens', '| S02 | Again | S01 > x | / | a | built |'), /flow\.md:\d+: S02 .*already.*line \d+/],
    ['arrow from a missing screen', plus('screens', '| S04 | Lost | S99 > click | / | a | built |'), /S99/],
    ['malformed source ID', plus('screens', '| S04 | Lost | S9 > click | / | a | built |'), /S9\b/],
    ['malformed screen ID', plus('screens', '| S4 | Lost | open | / | a | built |'), /S4\b/],
    ['state without its screen', plus('screens', '| S07.a | Lost | open | / | a | built |'), /S07\.a.*S07/],
    ['unknown status', plus('screens', '| S04 | Lost | open | / | a | done |'), /S04.*done/],
    ['missing column', plus('screens', '| S04 | Lost | open | / | built |'), /S04.*5.*6/],
    ['action on a missing screen', plus('actions', '| S98 | Go | a | - | - | - | S01 | read |'), /S98/],
    ['action leading to a missing screen', plus('actions', '| S01 | Go | a | - | - | - | S97 | read |'), /S97/],
    ['unknown proof', plus('actions', '| S01 | Go | a | - | - | - | S01 | maybe |'), /maybe/],
    ['finding on a missing screen', plus('findings', '| F2 | S96 | x | y |'), /S96/],
    ['finding without a screen', plus('findings', '| F2 | everywhere | x | y |'), /F2/],
    ['duplicate finding', plus('findings', '| F1 | S01 | x | y |'), /F1 .*already/],
    ['no screens', { screens: [], actions: [], findings: [] }, /no screens/i],
    ['missing section', render(base).replace('## Actions', '## Action'), /## Actions/],
    ['no line under the columns', render(base).replace(findingsHead, findingsHead.split('\n')[0] + '\n'), /\|---\|/],
    ['renamed column', render(base).replace('| Proof |', '| Checked |'), /Proof/],
  ];
  for (const [name, change, message] of broken) {
    const dir = project(change);
    const result = build(dir);
    assert.equal(result.status, 1, `${name}: exit ${result.status} ${result.stderr}`);
    assert.match(result.stderr, message, name);
    assert.ok(!existsSync(join(dir, '.canvas')), `${name}: wrote a board anyway`);
  }
  const phones = project({
    screens: [...base.screens, '| S04 | Product | S01 > choose Samsung S24 | /p | p.js | built |'],
    actions: [...base.actions, '| S04 | Buy | buy | POST /cart | add | writes cart | S01, cart holds a Galaxy S24 | read |'],
  });
  assert.equal(build(phones).status, 0, 'a product name is not a screen ID');
  const many = build(project({ screens: [...base.screens, '| S02 | Again | S99 > x | / | a | built |'] }));
  assert.match(many.stderr, /S02/);
  assert.match(many.stderr, /S99/, 'every problem is reported in one run');
  const empty = join(root, 'empty');
  mkdirSync(empty);
  assert.match(build(empty).stderr, /docs\/flow\.md/);
  // Ready means one whole flow that the user approved in so many words. Anything less names what is missing.
  const yes = '2026-12-28 "go ahead with A1"';
  const waiting = build(project(withFlow()));
  assert.equal(waiting.status, 0, waiting.stderr);
  assert.match(waiting.stdout, /A1.*complete.*waiting for approval/);
  const agreed = build(project(withFlow({ approved: yes }, agree(plan))));
  assert.equal(agreed.status, 0);
  assert.match(agreed.stdout, /Ready to build: S01\.b, S02, S02\.a/, 'an interrupted build cannot tell what is left');
  const gaps = [
    ['no empty state', { empty: 'S01.a' }, plan, /A1.*S02.*empty state/],
    ['no error state', { error: 'S02.a' }, plan, /A1.*S01.*error state/],
    ['error is a dead end', {}, swap('; S01.b > Retry', ''), /A1.*S01\.b.*way out/],
    ['no way in', {}, swap('S01 > Refund; S02.a > Try again', 'unknown'), /A1.*S02.*way in/],
    ['only reachable from itself', {}, swap('S01 > Refund; S02.a > Try again', 'S02.a > Try again'), /A1.*S02.*way in/],
    ['last screen is a dead end', {}, { ...swap('; S02 > Send refund', ''), actions: [] }, /A1.*S02 .*way out/],
  ];
  for (const [name, change, map, message] of gaps) {
    const draft = build(project(withFlow(change, map)));
    assert.equal(draft.status, 0, `${name}: a plan may be unfinished. ${draft.stderr}`);
    assert.match(draft.stdout, message, name);
    const forced = build(project(withFlow({ ...change, approved: yes }, agree(map))));
    assert.equal(forced.status, 1, `${name}: became ready anyway`);
    assert.match(forced.stderr, message, name);
  }
  const single = { ...plan, actions: [], screens: ['| S01 | Notes | open the app; S01.b > Retry | / | - | planned |', '| S01.a | No notes | S01 > no data | / | - | planned |', '| S01.b | Load failed | S01 > error | / | - | planned |'] };
  assert.match(build(project(withFlow({ screens: 'S01, S01.a, S01.b', empty: 'S01.a', error: 'S01.b' }, single))).stdout, /A1.*waiting for approval/, 'an app with one screen can be complete');
  const refusedReady = [
    ['no approval', withFlow({}, agree(plan)), /S02 is ready.*A1.*not approved/],
    ['no flow at all', render(agree(plan)), /S02 is ready.*no approved flow/],
    ['approval without a date and words', withFlow({ approved: 'yes' }, agree(plan)), /A1.*"yes"/],
    ['approval with only a date', withFlow({ approved: '2026-12-28' }, agree(plan)), /A1.*2026-12-28/],
    ['old approval, new plan', `${withFlow({ approved: yes }, agree(plan))}| A2 | Second change | S02, S02.a, S01 | S02 not needed: x; S01 not needed: x | S02.a; S01 not needed: x | - |\n`, /S02 is ready.*A2.*not approved/],
    ['missing screen', withFlow({ screens: 'S01, S88' }), /A1.*S88/],
    ['state outside the flow', withFlow({ screens: 'S01, S01.a, S01.b, S02' }), /A1.*S02\.a.*Screens/],
    ['planned control on a built screen', withFlow().replaceAll('| S02 | Refund | S01 > Refund; S02.a > Try again | /refund | - | planned |', '| S02 | Refund | S01 > Refund; S02.a > Try again | /refund | - | built |'), /S02 is built.*Send refund.*still planned/],
    ['unreadable state cell', withFlow({ empty: 'later' }), /A1.*later/],
    ['reason left out', withFlow({ empty: 'S01.a; S02 not needed:' }), /A1.*S02 not needed:/],
  ];
  for (const [name, text, message] of refusedReady) {
    const result = build(project(text));
    assert.equal(result.status, 1, `${name} was accepted`);
    assert.match(result.stderr, message, name);
  }

  const typo = join(root, 'typo/shop');
  for (const args of [['--init'], []]) assert.equal(build(typo, ...args).status, 1);
  assert.ok(!existsSync(join(root, 'typo')), 'a mistyped folder is created');
  assert.equal(build(good, '--lang', 'xx').status, 2);
  assert.equal(build(good, '--nope').status, 2);

  // .canvas stays out of Git before the first image is written.
  const repo = project({}, { repo: true });
  const exclude = join(repo, '.git/info/exclude');
  mkdirSync(join(repo, '.git/info'), { recursive: true });
  writeFileSync(exclude, '# mine\n*.log');
  assert.equal(build(repo, '--init').status, 0);
  assert.ok(existsSync(join(repo, '.canvas/shots')));
  assert.equal(git(repo, 'check-ignore', '-q', '.canvas/shots/S01.png').status, 0);
  assert.equal(build(repo).status, 0);
  assert.equal(readFileSync(exclude, 'utf8'), '# mine\n*.log\n/.canvas/\n', 'keeps existing rules and adds one line once');
  assert.ok(!git(repo, 'status', '--porcelain', '-uall').stdout.includes('.canvas'));

  const mono = join(root, 'mono');
  mkdirSync(join(mono, 'apps/we[b] 1/docs'), { recursive: true });
  git(mono, 'init', '-q');
  writeFileSync(join(mono, 'apps/we[b] 1/docs/flow.md'), render(base));
  assert.equal(build(join(mono, 'apps/we[b] 1')).status, 0);
  assert.equal(git(mono, 'status', '--porcelain', '-uall').stdout.includes('.canvas'), false, 'project in a subfolder');

  const own = project({}, { repo: true });
  writeFileSync(join(own, '.gitignore'), '.canvas/\n');
  assert.equal(build(own).status, 0);
  assert.ok(!(existsSync(join(own, '.git/info/exclude')) && readFileSync(join(own, '.git/info/exclude'), 'utf8').includes('.canvas')), 'an existing rule is enough');

  const forced = project({}, { repo: true });
  writeFileSync(join(forced, '.gitignore'), '!.canvas/\n');
  const refused = build(forced, '--init');
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /\.gitignore/);
  assert.ok(!existsSync(join(forced, '.canvas')));

  const linked = project();
  const elsewhere = join(root, 'elsewhere');
  mkdirSync(elsewhere);
  symlinkSync(elsewhere, join(linked, '.canvas'), 'junction');
  assert.equal(build(linked).status, 1);
  assert.deepEqual(readdirSync(elsewhere), [], 'does not write through a link');
  const shotsLinked = project();
  mkdirSync(join(shotsLinked, '.canvas'));
  symlinkSync(elsewhere, join(shotsLinked, '.canvas/shots'), 'junction');
  assert.equal(build(shotsLinked, '--init').status, 1, 'images would land outside .canvas');
  if (process.platform !== 'win32') {
    const precious = join(root, 'precious.txt');
    writeFileSync(precious, 'keep');
    const fileLinked = project();
    mkdirSync(join(fileLinked, '.canvas'));
    symlinkSync(precious, board(fileLinked));
    assert.equal(build(fileLinked).status, 0);
    assert.equal(readFileSync(precious, 'utf8'), 'keep', 'overwrites a file outside the project');
    assert.deepEqual(readdirSync(join(fileLinked, '.canvas')), ['board.html']);
  }

  // Git refusing to answer is not the same as having no repository. Ignore global safe.directory=* (e.g. GitHub Actions).
  const foreign = project({}, { repo: true });
  const unsure = spawnSync(process.execPath, [script, foreign, '--init'], {
    encoding: 'utf8',
    env: { ...process.env, GIT_TEST_ASSUME_DIFFERENT_OWNER: '1', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null' },
  });
  assert.equal(unsure.status, 1);
  assert.match(unsure.stderr, /ownership/);
  assert.ok(!existsSync(join(foreign, '.canvas')));
  console.log('Canvas board build: OK');

  const browser = await chromium.launch();
  try {
    // Pages share one clipboard, so the checks that copy run one after another.
    const copying = async () => {
      for (const check of [checkBoard, checkPhone, checkPlans, checkDifferences]) await check(browser);
    };
    await Promise.all([copying(), checkLayout(browser), checkLayout(browser, true), checkDecks(browser), checkModules(browser)]);
  } finally {
    await browser.close();
  }
  console.log('Canvas board in the browser: OK');
} finally {
  rmSync(root, { recursive: true, force: true });
}
