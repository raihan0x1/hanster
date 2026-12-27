import { execFileSync, spawn } from 'node:child_process';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { runWorkflowTests } from './test-recast-flow.mjs';
import { runRecastCoreTests } from './test-recast-core.mjs';

const run = (...args) => execFileSync(process.execPath, args, { encoding: 'utf8' });
const dir = 'skills/recast/scripts';
await runRecastCoreTests();

// page-check: one page that breaks every check it adds, and one that moves but does it properly.
const pageDir = mkdtempSync(join(tmpdir(), 'recast-page-check-'));
const pageCheck = (name, html, ...flags) => new Promise((done) => {
  const file = join(pageDir, name);
  writeFileSync(file, `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Fixture</title>${html}</html>`);
  let out = '';
  const child = spawn(process.execPath, [dir + '/page-check.mjs', file, '--json', ...flags]);
  child.stdout.on('data', (chunk) => (out += chunk));
  child.on('close', (code) => {
    const result = JSON.parse(out);
    done({ ...result, code, ids: new Set(result.problems.map((p) => p.id)) });
  });
});
const spin = '@keyframes spin { to { rotate: 1turn } } i { display: block; width: 40px; height: 40px; background: #06c }';
const [broken, sound, fixedLight] = await Promise.all([
  pageCheck('broken.html', `<style>${spin} i { animation: spin 2s linear infinite } h1 { width: 100px; font-size: 60px }</style>
    <h1>Unbreakable</h1><div style="width:2200px">wide</div><i></i><button style="height:20px">Go</button>
    <script>const loop = () => requestAnimationFrame(loop); loop(); addEventListener('resize', loop); missing()</script>`),
  pageCheck('sound.html', `<style>${spin} @media (prefers-reduced-motion: no-preference) { i { animation: spin 2s linear infinite } }
    body {color-scheme:light dark; background:Canvas; color:CanvasText}
    button { min-width: 88px; height: 48px; background: #fff; color: #111; border: 2px solid #111 }</style>
    <h1>Steady</h1><i></i><button>Pause</button>`),
  pageCheck('manual.html', `<style>body { background:white; color:black } select {width:100px; height:48px}</style>
    <select aria-label="Rows per page"><option>20</option></select>`),
]);
// Art can sit behind words without any CSS background to measure, so these need real pixels.
const scene = (over, tail = '') => `<style>* { margin: 0 } body { background: #123; color: #fff; font: 20px sans-serif }
  section { position: relative; height: 900px; padding: 200px 24px } h2, p { position: relative; max-width: 320px }
  canvas { position: absolute; left: 0; top: 150px }</style><main><section>${over ? '<canvas width="380" height="300"></canvas>' : ''}<h2>Tip it over</h2><p>The last few slide out on their own.</p></section>${tail}</main>
  <script>const c = document.querySelector('canvas')?.getContext('2d'); if (c) { c.fillStyle = '#ffe9b0'; c.fillRect(0, 0, 380, 300) }</script>`;
const chapters = (colors) => colors.map((c) => `<section style="background:${c}"><h2>Chapter</h2></section>`).join('');
const [covered, clear, flat, paced] = await Promise.all([
  pageCheck('covered.html', scene(true)),
  pageCheck('clear.html', scene(false)),
  pageCheck('flat.html', scene(false, chapters(['#123', '#123', '#123', '#123'])), '--landing'),
  pageCheck('paced.html', scene(false, '<svg width="300" height="300"><circle cx="150" cy="150" r="140" fill="#fc0"/></svg>' + chapters(['#a31', '#123', '#264', '#a31']).replaceAll('<h2>', '<h2 style="font-size:150px;max-width:none">')), '--landing'),
]);
assert(covered.ids.has('text-over-art'), 'pale words over pale art passed');
assert(!clear.ids.has('text-over-art'), 'words on their own ground must stay quiet');
const reviewed = (result, id) => result.reviews.some((r) => r.id === id);
assert(reviewed(flat, 'one-ground') && reviewed(flat, 'empty-area'), 'five bare chapters on one ground passed');
assert(!reviewed(paced, 'one-ground'), 'changing grounds must stay quiet');
assert(reviewed(flat, 'no-picture'), 'a landing page of type and boxes passed');
assert(!reviewed(paced, 'no-picture'), 'a drawn picture must count as one');
// Feel: a page that only fades in is still a still page, and a button must answer the press itself.
const long = (move, press = '') => `<style>* { margin: 0 } body { font: 20px sans-serif } section { height: 1000px; padding: 200px 24px } button { width: 200px; height: 48px } ${press}</style>
  <main>${'<section><h2>Chapter</h2><div class="art" style="width:300px;height:300px;background:#a31"></div><button>Choose</button></section>'.repeat(5)}</main>
  <script>addEventListener('scroll', () => { for (const el of document.querySelectorAll('.art')) { const t = Math.min(1, Math.max(0, 1 - el.getBoundingClientRect().top / innerHeight)); ${move} } }, { passive: true })</script>`;
const looping = `<canvas width="900" height="700" style="position:fixed;inset:0;z-index:-1"></canvas><script>(function f(){requestAnimationFrame(f)})()</script>`;
const [stillPage, fadingPage, livingPage, loopPage] = await Promise.all([
  pageCheck('still.html', long(''), '--landing'),
  pageCheck('fading.html', long('el.style.opacity = .3 + t * .7;'), '--landing'),
  pageCheck('living.html', long("el.style.clipPath = `inset(0 ${50 - t * 50}% 0 0)`;", 'button:active { transform: scale(.96) }'), '--landing'),
  pageCheck('loop.html', long('') + looping, '--landing'),
]);
assert(!reviewed(loopPage, 'still-page'), 'a scene that always draws cannot be called still');
assert(reviewed(stillPage, 'still-page') && reviewed(fadingPage, 'still-page'), 'a page that does not respond to scrolling passed');
assert(!reviewed(livingPage, 'still-page'), 'a scene driven by scroll must count');
assert(reviewed(stillPage, 'dead-press') && !reviewed(livingPage, 'dead-press'), 'press feedback judged wrongly');
assert(!reviewed(clear, 'one-ground') && !reviewed(clear, 'empty-area'), 'pacing is judged on landing pages only');
rmSync(pageDir, { recursive: true });
for (const id of ['sideways-scroll', 'text-outside-its-box', 'small-touch-target', 'moves-with-reduced-motion', 'no-pause-control', 'resize-adds-loops', 'page-error']) {
  assert(broken.ids.has(id), `page-check missed ${id}`);
}
assert.equal(broken.code, 1);
assert.equal(broken.verdict, 'FAIL');
assert.deepEqual([...sound.ids], [], 'page-check must stay silent on a sound page');
assert.equal(sound.code, 0);
assert.equal(sound.verdict, 'PASS');
assert.deepEqual(sound.reviews, []);
assert.equal(fixedLight.code, 0);
assert.equal(fixedLight.verdict, 'UNVERIFIED');
assert.equal(fixedLight.pass, false);
assert.deepEqual(fixedLight.problems, []);
assert.equal(fixedLight.reviews.filter(r => r.id === 'theme-unverified' && /OS dark.*light/.test(r.detail)).length, 2);
assert(fixedLight.reviews.some(r => /native.*target OS/i.test(r.detail)));
console.log('page-check (widths, text, art behind text, pacing, scroll and press feedback, touch, motion, resize, errors) passed');

const probe = run(dir + '/dom-audit.mjs', '--print');
const browser = await chromium.launch();
try {
  await runWorkflowTests(browser, probe);
  // A theme class on the app shell never reaches menus portalled to <body>.
  {
    const page = await browser.newPage({ viewport: { width: 1440, height: 844 } });
    const theme = async ({ on = 'shell', open = true, inside = false }) => {
      const menu = open ? '<div role="menu" style="background:var(--popover);color:var(--ink);padding:16px"><div role="menuitem" tabindex="0">Appearance</div></div>' : '';
      await page.setContent(`<style>
        :root{--popover:#0f1b33;--ink:#e6ecff;--gap:8px} .brand{--popover:#191815;--ink:#f4f2ec;--gap:12px}
        body{margin:0;background:#0c0c0a} button{height:44px;width:120px}
      </style><div id="shell" class="${on === 'shell' ? 'brand' : ''}" style="color:var(--ink)"><main><h1>Projects</h1><button>Profile</button>${inside ? menu : ''}</main></div>${inside ? '' : menu}`);
      if (on === 'root') await page.evaluate(() => document.documentElement.classList.add('brand'));
      const { issues, reviews } = await page.evaluate(probe);
      return [issues.find(i => i.id === 'portal-theme-mismatch')?.detail ?? '', reviews.filter(r => /portal/i.test(r)).length];
    };
    const [leak] = await theme({});
    assert.match(leak, /--popover/);
    assert.doesNotMatch(leak, /--gap/, 'compare colors only');
    assert.deepEqual(await theme({ open: false }), ['', 1], 'a closed menu needs a look, not a failure');
    assert.deepEqual(await theme({ on: 'root' }), ['', 0]);
    assert.deepEqual(await theme({ inside: true }), ['', 1], 'a menu inside the shell inherits the theme');
    await page.close();
    console.log('portal theme scope passed');
  }
  for (const theme of ['light', 'dark']) {
    for (const width of [390, 1440]) {
      const page = await browser.newPage({ viewport: { width, height: 844 } });
      // Emulate opposing OS appearance (e.g. dark OS on light app) to test theme isolation in fixtures.
      await page.emulateMedia({ colorScheme: theme === 'light' ? 'dark' : 'light' });
      const audit = () => page.evaluate(probe);
      const has = async id => (await audit()).issues.some(issue => issue.id === id);
      await page.setContent(`<style>
        body {color-scheme:${theme}; background:Canvas; color:CanvasText}
        select,button {box-sizing:border-box; height:40px; background:Canvas; color:CanvasText}
        button {display:flex; align-items:center; gap:8px}
        [role=listbox] {background:Canvas; color:CanvasText}
      </style>
      <table><tbody>${'<tr><td>Item</td></tr>'.repeat(11)}</tbody></table>
      <div><label>Rows <select aria-label="Rows per page" style="width:44px;padding:0 6px;font:11px monospace">
        <option>10</option><option selected>20</option><option>50</option>
      </select></label> 1 / 1</div>`);
      assert(await has('page-size-spacing'), 'cramped native Rows 20 passed');
      const select = page.locator('select');
      // Fixture vs native distinction: widening to 80px clears spacing, but headless Chromium cannot
      // inspect real OS popup contrast/theme, so the native OS review must remain pending.
      await select.evaluate(el => el.style.width = '80px');
      const wideNative = await audit();
      assert.equal(wideNative.pass, true);
      assert.equal(wideNative.surface, theme);
      assert.equal(wideNative.reviews.length, 1);
      assert.match(wideNative.reviews[0], /native.*target OS.*contrast/i);
      await page.keyboard.press('Tab');
      await page.keyboard.press('Alt+ArrowDown');
      assert(await select.evaluate(el => el.matches(':open')));
      assert.equal((await audit()).reviews.length, 1);
      // Headless Chromium does not render or route Escape to the real OS popup; Escape/open-contrast are verified on the DOM Select fixture below.
      assert(await select.evaluate(el => el.matches(':focus-visible')));
      await page.keyboard.press('Tab');
      assert(await select.evaluate(el => !el.matches(':open')));
      await page.evaluate(() => document.querySelector('tr').remove());
      assert(await has('mini-table-pagination'));
      await select.evaluate(el => el.setAttribute('aria-label', 'Sort order'));
      assert.equal((await audit()).reviews.length, 0);
      await select.evaluate(el => el.parentElement.remove());
      await page.evaluate(() => {
        document.body.insertAdjacentHTML('beforeend', `
          <div data-pagination><button role="combobox" aria-label="Rows per page"
            aria-expanded="false" aria-controls="sizes"><span>20</span><svg aria-hidden="true" width="16" height="16"><path d="M3 5l5 5 5-5" stroke="currentColor" fill="none"/></svg></button></div>
          <div hidden id="sizes" role="listbox" aria-label="Rows per page">
            <div role="option" id="small" aria-selected="false">10</div>
            <div role="option" id="large" aria-selected="true">20</div>
          </div>`);
        const trigger = document.querySelector('button');
        const popup = document.getElementById('sizes');
        trigger.onkeydown = event => {
          if (event.key === 'ArrowDown') {
            popup.hidden = false;
            trigger.ariaExpanded = 'true';
            trigger.setAttribute('aria-activedescendant', 'small');
          } else if (event.key === 'Escape' || event.key === 'Enter') {
            event.preventDefault();
            if (event.key === 'Enter') {
              trigger.firstChild.textContent = '10';
              popup.firstElementChild.ariaSelected = 'true';
              popup.lastElementChild.ariaSelected = 'false';
            }
            popup.hidden = true;
            trigger.ariaExpanded = 'false';
            trigger.removeAttribute('aria-activedescendant');
          }
        };
      });
      const trigger = page.locator('button');
      await trigger.evaluate(el => el.style.gap = '2px');
      assert(await has('page-size-spacing'));
      await trigger.evaluate(el => el.style.gap = '');
      assert((await audit()).reviews.some(message => message.includes('rerun')));
      await page.keyboard.press('Tab');
      const focused = () => trigger.evaluate(el => el.matches(':focus-visible'));
      assert(await focused());
      await page.keyboard.press('ArrowDown');
      const popup = page.getByRole('listbox');
      assert(await popup.isVisible());
      await popup.evaluate(el => el.style.colorScheme = getComputedStyle(el).colorScheme === 'dark' ? 'light' : 'dark');
      assert(await has('page-size-popup-theme'));
      await popup.evaluate(el => el.style.colorScheme = '');
      const selected = popup.getByRole('option', { selected: true });
      await selected.evaluate(el => el.style.color = 'Canvas');
      assert(await has('page-size-option-contrast'));
      await selected.evaluate(el => el.style.color = '');
      await selected.evaluate(el => el.style.opacity = '0.5');
      assert((await audit()).reviews.some(message => message.includes('option contrast')));
      await selected.evaluate(el => el.style.opacity = '');
      // Unlike native <select>, an open themed project Select fixture clears both issues and reviews.
      assert.deepEqual((await audit()).issues, []);
      assert.deepEqual((await audit()).reviews, []);
      await page.keyboard.press('Escape');
      assert(await focused() && !await popup.isVisible());
      assert.equal(await trigger.innerText(), '20');
      await page.keyboard.press('ArrowDown');
      await page.keyboard.press('Enter');
      assert(await focused() && !await popup.isVisible());
      assert.equal(await trigger.innerText(), '10');
      assert.deepEqual((await audit()).issues, []);
      console.log(theme, width, 'pagination passed');
      await page.close();
    }
  }

  // Regression tests for Recast v9 DOM audit gates (AA text contrast, switch mobile hit-target, unloaded webfonts, stuck opacity:0 reveal)
  {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    const audit = () => page.evaluate(probe);
    const has = async (id) => (await audit()).issues.some((issue) => issue.id === id);

    // 1. Low-contrast dark-mode muted subtitle + undersized mobile switch + stuck reveal
    await page.setContent(`<style>
      body { margin: 0; background: #0f172a; color: #f8fafc; font: 14px/1.5 system-ui, sans-serif; }
      #sub { color: #475569; font-size: 13px; }
      #sw { position: relative; width: 22px; height: 20px; padding: 0; border: 0; background: #334155; color: #f8fafc; }
      #reveal { opacity: 0; min-height: 120px; padding: 16px; }
      dialog { opacity: 0; }
    </style>
    <main>
      <h1>Journal</h1>
      <p id="sub">Executed trades and 30-day PnL strip.</p>
      <button id="sw" role="switch" aria-checked="false" aria-label="Auto refresh"></button>
      <section id="reveal"><h2>Portfolio section</h2></section>
      <dialog><p>Closed dialog must not trigger stuck reveal</p></dialog>
    </main>`);
    assert(await has('low-contrast-text'), 'washed-out dark muted subtitle passed');
    assert(await has('undersized-hit-targets'), 'undersized mobile switch passed');
    assert(await has('stuck-hidden-reveal'), 'in-viewport opacity:0 section passed');

    // Fix all 3 defects and confirm clean pass (closed <dialog> must NOT false-positive)
    await page.addStyleTag({ content: `
      #sub { color: #cbd5e1; }
      #sw::after { content: ""; position: absolute; inset: -12px; width: 44px; height: 44px; }
      #reveal { opacity: 1; }
    ` });
    const fixed = await audit();
    assert.deepEqual(fixed.issues, [], `expected 0 issues after fixes, got ${JSON.stringify(fixed.issues)}`);

    // 2. Dark-mode thin antialiased moderate-contrast advisory review
    await page.addStyleTag({ content: `
      #sub { color: #7c8aa0; font-size: 13px; font-weight: 400; -webkit-font-smoothing: antialiased; }
    ` });
    const thinReview = await audit();
    assert.equal(thinReview.pass, true);
    assert(thinReview.reviews.some((m) => /antialiased/i.test(m)), 'expected dark antialiased advisory review');

    // A ground painted by a sibling layer counts as the background, but only when it sits under the words.
    const layered = (layer, text = 'z-index:2') => `<style>body { margin: 0; background: #fffdf8; color: #fffaf0; font: 16px sans-serif }
      section { position: relative; padding: 60px 20px } .ground { position: absolute; inset: 0; background: #241a13; ${layer} } .copy { position: relative; ${text} }</style>
      <main><section><div class="ground"></div><div class="copy"><p>Cream words on a dark panel</p></div></section></main>`;
    for (const [layer, text, low] of [['z-index:0', 'z-index:2', false], ['', '', false], ['z-index:0;background:#fff', 'z-index:2', true], ['z-index:0;height:20px', 'z-index:2', true], ['z-index:3', 'z-index:2', true]]) {
      await page.setContent(layered(layer, text));
      assert.equal(await has('low-contrast-text'), low, `sibling ground "${layer}" judged wrongly`);
    }

    // A fixed scene stays behind words that are still below the window, so its CSS colours prove nothing.
    await page.setContent('<style>body { margin:0; background:#fffdf8 } canvas { position:fixed; inset:0; width:100vw; height:100vh; z-index:-1 } p { margin-top:2000px; color:#fffaf0 }</style><canvas></canvas><p>Cream words over a drawn sea</p>');
    assert.equal(await has('low-contrast-text'), false, 'words over a fixed scene judged by the page colour');

    // 3. Unloaded / broken @font-face webfont detection
    await page.setContent(`<style>
      @font-face { font-family: 'BrokenPreviewFont'; src: url('data:font/woff2;base64,invalid'); }
      body { margin: 0; background: #0f172a; color: #f8fafc; font-family: 'BrokenPreviewFont', sans-serif; }
    </style><main><h1>Heading</h1></main>`);
    await page.evaluate(() => document.fonts.ready);
    assert(await has('unloaded-webfonts'), 'broken @font-face passed');

    // 4. Hand-coded large SVG hero using generic OS system fonts vs small icon / custom font chart
    await page.setViewportSize({ width: 1100, height: 600 });
    await page.setContent(`<style>body { margin: 0; background: #0d1117; }</style>
      <svg viewBox="0 0 980 254" width="980" height="254">
        <rect width="980" height="254" fill="#151412"/>
        <text x="38" y="100" font-family="-apple-system, BlinkMacSystemFont, sans-serif" font-size="30" fill="#f3efe6">Generic SVG Hero</text>
      </svg>`);
    assert(await has('svg-system-font-hero'), 'system-font SVG hero passed');
    await page.setContent(`<style>body { margin: 0; background: #0d1117; }</style>
      <svg viewBox="0 0 980 254" width="980" height="254">
        <rect width="980" height="254" fill="#151412"/>
        <text x="38" y="100" font-family="system-ui, sans-serif" font-size="12" fill="#f3efe6">Chart axis label</text>
      </svg>`);
    assert.equal(await has('svg-system-font-hero'), false, 'small chart axis label false-positived');

    console.log('v9+ DOM audit gates (text contrast, switch hit-target, stuck reveal, dark antialiased review, unloaded webfonts, svg-system-font-hero) passed');

    // 5. Content that is painted away: broken CSS images, and marked art that is hidden, shifted or covered
    await page.setViewportSize({ width: 1000, height: 700 });
    const svgUri = "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='9' height='9'%3E%3Cpath d='M0 0h9v9H0z'/%3E%3C/svg%3E";
    const scene = async (css = '', marker = 'data-must-see="lantern"') => {
      await page.setContent(`<style>
        body { margin: 0; background: #fff; color: #111; }
        .scene { position: absolute; inset: 0; overflow: hidden; pointer-events: none; }
        .scene svg { display: block; width: 100%; height: 100%; }
        main { position: relative; width: 360px; min-height: 700px; background: #fff; }
        .bubble { padding: 16px; background: #eee; -webkit-mask-box-image: url("${svgUri}") 3 fill; }
        .icon { width: 20px; height: 20px; background: linear-gradient(#111, #111); mask: url(#cut); }
        ${css}
      </style>
      <div class="scene" ${marker}><svg viewBox="0 0 1000 700"><mask id="cut"><rect width="20" height="20" fill="#fff"/></mask><rect width="1000" height="700" fill="#cde"/><circle cx="800" cy="350" r="90" fill="#d80"/></svg></div>
      <main><p class="bubble">Where did the lantern go?</p><div class="icon"></div></main>`);
      return audit();
    };
    const clean = await scene();
    assert.deepEqual([clean.issues, clean.reviews], [[], []], 'intact scene and valid masks must stay quiet');
    const brokenImage = (result) => result.issues.find((issue) => issue.id === 'unloaded-css-image')?.detail ?? '';
    assert.match(brokenImage(await scene('.bubble { -webkit-mask-box-image: url("%3Csvg") 3 fill; }')), /mask.*p\.bubble/, 'bubble hidden by a broken mask passed');
    assert.match(brokenImage(await scene('.icon::before { content: ""; background: url("data:image/png;base64,AAAA"); }')), /background.*div\.icon::before/, 'broken pseudo-element background passed');
    for (const [css, expected] of [
      ['.scene { visibility: hidden; }', /lantern.*hidden/],
      ['.scene svg { transform: translateX(60%); }', /lantern.*visible/],
      ['main { width: 940px; }', /lantern.*visible/],
    ]) {
      const { pass, reviews } = await scene(css);
      assert.equal(pass, true);
      assert(reviews.some((message) => expected.test(message)), `marked art passed silently with ${css}`);
      assert.deepEqual((await scene(css, '')).reviews, [], 'unmarked art must not be guessed at');
    }
    assert.deepEqual((await scene('main { width: 940px; background: none; } .bubble { width: 200px; }')).reviews, [], 'transparent column does not cover art');
    const ring = '<g data-must-see="ring"><circle cx="800" cy="350" r="90" fill="none" stroke="#d80" stroke-width="8"/></g>';
    for (const [css, count] of [['', 0], ['main { width: 940px; }', 1]]) {
      await scene(css, '');
      await page.evaluate((markup) => { document.querySelector('.scene svg').innerHTML += markup; }, ring);
      assert.equal((await audit()).reviews.length, count, 'an outlined shape is judged on its strokes, not its gaps');
    }
    await scene('.scene { position: relative; margin-top: 900px; height: 700px; }');
    assert((await audit()).reviews.some((message) => /scroll.*lantern/i.test(message)), 'off-screen art must ask for a scroll, not claim it is covered');
    console.log('painted-away content (broken CSS images, hidden, shifted and covered art) passed');
    await page.close();
  }
} finally {
  await browser.close();
}
