import { execFileSync, spawn } from 'node:child_process';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright';
import { runWorkflowTests } from './test-recast-flow.mjs';
import { runRecastCoreTests } from './test-recast-core.mjs';
import { runCoverageManifestTests } from './test-recast-coverage.mjs';

const run = (...args) => execFileSync(process.execPath, args, { encoding: 'utf8' });
const dir = 'skills/recast/scripts';
// CI runs the parts side by side: node tests/check-recast.mjs [core|page-check|flows]. No argument runs all of them.
const PARTS = ['core', 'page-check', 'flows'];
const part = process.argv[2];
assert(part === undefined || PARTS.includes(part), `unknown part "${part}", expected one of: ${PARTS.join(', ')}`);
const runs = (name) => part === undefined || part === name;

if (runs('core')) {
  await runRecastCoreTests();
  await runCoverageManifestTests();
}

// page-check: one page that breaks every check it adds, and one that moves but does it properly.
const pageDir = runs('page-check') && mkdtempSync(join(tmpdir(), 'recast-page-check-'));
const spawnPageCheck = (target, ...flags) => new Promise((done, fail) => {
  let out = '';
  let err = '';
  const child = spawn(process.execPath, [dir + '/page-check.mjs', target, '--json', ...flags]);
  child.stdout.on('data', (chunk) => (out += chunk));
  child.stderr.on('data', (chunk) => (err += chunk));
  child.on('close', (code) => {
    if (code === 2) return done({ code, stdout: out, stderr: err, ids: new Set(), problems: [], reviews: [] });
    let result;
    try {
      result = JSON.parse(out);
    } catch (parseErr) {
      return fail(new Error(`page-check.mjs failed to emit JSON (exit ${code}): ${err || out} (${parseErr.message})`));
    }
    done({ ...result, code, stderr: err, ids: new Set(result.problems.map((p) => p.id)) });
  });
});
const pageCheck = (name, html, ...flags) => {
  const file = join(pageDir, name);
  writeFileSync(file, `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Fixture</title>${html}</html>`);
  return spawnPageCheck(file, ...flags);
};
if (runs('page-check')) try {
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

// Regression tests: hidden .sr-only/overflow-clipped text must not fail text-over-art, >=72px scenery warns not fails,
// checkPress must never fire onclick on a fixed top-left button, file:// URLs work, and directories exit 2.
const [hiddenText, sceneryText, safeCorner, fileUrlCheck, dirBlocked] = await Promise.all([
  pageCheck('hidden-text.html', `<style>
    body { margin: 0; background: #fff; color: #111; font: 18px sans-serif; padding: 240px 24px }
    .sr-only { position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px; overflow: hidden; clip: rect(0, 0, 0, 0); white-space: nowrap; border: 0; color: #fff }
    .vh { position: absolute; clip-path: inset(50%); color: #fff }
    .masked { clip-path: inset(0 100% 0 0); color: #fff }
    .collapsed { max-height: 0; overflow: hidden; color: #fff }
  </style><main><h1>Visible copy</h1><span class="sr-only">Screen reader only white label</span><span class="vh">Clipped inset 50 white label</span><p class="masked">Masked reveal off-state white text</p><div class="collapsed"><p>Collapsed white accordion body</p></div></main>`),
  pageCheck('scenery.html', `<style>* { margin: 0 } body { background: #123; color: #fff; font: 20px sans-serif }
    section { position: relative; height: 900px; padding: 200px 24px } h1 { position: relative; font-size: 84px; max-width: 380px }
    canvas { position: absolute; left: 0; top: 150px }</style><main><section><canvas width="380" height="300"></canvas><h1>Big</h1></section></main>
    <script>const c = document.querySelector('canvas').getContext('2d'); c.fillStyle = '#ffe9b0'; c.fillRect(0, 0, 380, 300);</script>`),
  pageCheck('corner-btn.html', `<style>* { margin: 0 } body { background: #fff; color: #111; font: 18px sans-serif; padding: 120px 24px }
    #top-left { position: fixed; left: 0; top: 0; width: 180px; height: 64px; background: #111; color: #fff; border: 0 }
    #top-left:active { transform: scale(.96) } button { min-height: 48px; padding: 0 18px; background: #111; color: #fff; border: 0 } button:active { transform: scale(.96) }</style>
    <button id="top-left" onclick="console.error('TOP_LEFT_CLICKED')">Menu</button><main><h1>Safe corner</h1><button>One</button><button>Two</button></main>`, '--landing'),
  spawnPageCheck(pathToFileURL(join(pageDir, 'sound.html')).href),
  spawnPageCheck(pageDir),
]);
assert(!hiddenText.ids.has('text-over-art'), 'hidden .sr-only or collapsed overflow text false-positived text-over-art');
assert(!sceneryText.ids.has('text-over-art') && reviewed(sceneryText, 'text-over-art'), '>=72px scenery text over art must be a review, not a hard failure');
assert(!safeCorner.ids.has('page-error'), 'checkPress must not click a fixed top-left button');
assert.equal(fileUrlCheck.code, 0, 'page-check must accept file:// URLs');
assert.equal(fileUrlCheck.verdict, 'PASS');
assert.equal(dirBlocked.code, 2, 'page-check must reject directory paths with exit 2');

// Regression tests: landing hygiene + mid-scroll translucency, offscreen clip, cropped media advisory,
// bottom reveal (matrix3d/CSS translate vs rotated/centered/disabled), and desktop->mobile live resize reflow.
const wideSvgImg = `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="800" height="400"><rect width="800" height="400" fill="#1e293b"/><text x="40" y="210" fill="#fff" font-size="48">Dashboard UI</text></svg>')}`;
const heroSvgImg = `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="900"><rect width="1600" height="900" fill="#0f172a"/></svg>')}`;
const [dirtyLanding, cleanLanding, dirtyMidScroll, cleanMidScroll] = await Promise.all([
  pageCheck('dirty-landing.html', `<style>*{margin:0;box-sizing:border-box}body{background:#fff;color:#111;font:16px sans-serif}
    header{position:fixed;top:0;left:0;right:0;height:64px;display:flex;align-items:center;gap:12px;padding:0 24px;background:#fff}
    main{padding-top:90px} .hero{position:relative;height:600px;padding:24px}
    .mark{position:absolute;left:400px;top:120px;width:160px;height:160px}</style>
    <div id="root"><nav style="position:fixed;top:0;left:0;right:0;height:64px;display:flex;align-items:center;gap:12px;padding:0 24px;background:#fff"><a href="/">Brand</a><button aria-label="Search docs">Search ⌘K</button></nav></div>
    <main><section class="hero"><h1>Product</h1>
      <p>Every data workflow aligned in one place.</p>
      <p>Every data workflow aligned in one place.</p>
      <svg class="mark" viewBox="0 0 100 100"><circle cx="50" cy="50" r="45" fill="#b45309"/></svg>
      <svg class="mark" viewBox="0 0 100 100"><rect x="10" y="10" width="80" height="80" fill="#141517"/></svg>
    </section></main>`, '--landing'),
  pageCheck('clean-landing.html', `<style>*{margin:0;box-sizing:border-box}body{background:#fff;color:#111;font:16px sans-serif}
    header{position:fixed;top:0;left:0;right:0;height:64px;display:flex;align-items:center;gap:16px;padding:0 24px;background:#fff}
    main{padding-top:90px} .hero{position:relative;height:600px;padding:24px}
    .bg{position:absolute;inset:0;width:100%;height:100%;object-fit:cover}
    .mark{position:relative;width:120px;height:120px}</style>
    <header><a href="/">Brand</a><a href="/docs">Docs</a></header>
    <main><section class="hero">
      <img class="bg" src="${heroSvgImg}" alt="Roastery coffee counter">
      <h1 style="position:relative;color:#fff">Product</h1>
      <p style="position:relative;color:#fff">Every data workflow aligned in one place.</p>
      <svg class="mark" viewBox="0 0 100 100"><circle cx="50" cy="50" r="45" fill="#b45309"/></svg>
    </section></main>`, '--landing'),
  pageCheck('dirty-midscroll.html', `<style>
    *{margin:0;box-sizing:border-box}
    body{background:#fff;color:#111;font:16px sans-serif}
    .wrap{position:relative;overflow:hidden;padding:24px}
    .sliced{position:relative;left:-60px;width:200px;background:#111;color:#fff;padding:8px}
    .stack{position:relative;height:900px;margin-top:40px}
    .card{position:sticky;top:60px;width:320px;height:260px;padding:20px;background:#facc15;color:#111;border:1px solid #111}
    .card.front{margin-top:120px;background:#fb923c;opacity:0.88;z-index:2}
    .shot{width:220px;height:220px;object-fit:cover;display:block;margin:24px}
    footer{padding:40px 24px;background:#111;color:#fff}
    .wm{overflow:hidden;height:60px;font-size:48px}
    .wm span{display:inline-block;translate:0 -48px}
  </style>
  <main>
    <section class="wrap"><div class="sliced">FLOW ETL PIPELINE</div><img class="shot" src="${wideSvgImg}" alt="Product Flow Dashboard"><div class="pin-spacer" id="pin"></div></section>
    <section class="stack">
      <article class="card"><h2>First Folder Card</h2><p>Visible stacked content behind the front card.</p></article>
      <article class="card front"><h2>Second Folder Card</h2><p>Semi-transparent front card bleeding text underneath.</p></article>
    </section>
  </main>
  <footer><div class="wm"><span>BRAND</span></div></footer>
  <script>addEventListener('resize', () => { if (innerWidth < 500) { document.body.style.width = '760px'; document.getElementById('pin').style.width = '1440px'; } });</script>`, '--landing'),
  pageCheck('clean-midscroll.html', `<style>
    *{margin:0;box-sizing:border-box}
    body{background:#fff;color:#111;font:16px sans-serif}
    .wrap{overflow-x:hidden;padding:24px}
    .bleed{margin-inline:-40px;padding-inline:64px;background:oklch(0.95 0 0 / 0)}
    .scroller{overflow-x:auto;display:flex;gap:12px}
    .scroller div{min-width:280px;padding:12px;background:#f4f4f5}
    .stack{position:relative;height:900px;margin-top:40px}
    .card{position:sticky;top:60px;width:320px;height:260px;padding:20px;background:#facc15;color:#111;border:1px solid #111;opacity:0.86;z-index:1}
    .card.front{margin-top:120px;background:#fb923c;opacity:1;z-index:2}
    .shot{width:320px;height:160px;object-fit:contain;display:block;margin:24px}
    footer{position:relative;overflow:hidden;padding:56px 24px 40px;background:#111;color:#fff}
    .wm{overflow:hidden;height:60px;font-size:48px}
    .wm span{display:inline-block;transform:translateY(0)}
    .badge{display:inline-block;transform:rotate(-35deg);margin:12px}
    .centered{position:absolute;left:50%;top:12px;width:200px;text-align:center;transform:translateX(-50%)}
  </style>
  <main>
    <section class="wrap"><div class="bleed"><p>Full-bleed padded copy stays inside viewport</p></div><div class="scroller"><div>Card One Content</div><div>Card Two Content</div><div>Card Three Content</div></div><img class="shot" src="${wideSvgImg}" alt="Product Flow Dashboard"></section>
    <section class="stack">
      <article class="card"><h2>Back Dimmed Card</h2><p>Dimmed card sitting behind an opaque front card.</p></article>
      <article class="card front"><h2>Opaque Front Card</h2><p>Opaque front card covers back card cleanly.</p></article>
    </section>
  </main>
  <footer><p class="centered">Centered footer bar</p><span class="badge">EST 2024</span><div class="wm"><span>BRAND</span></div><button disabled style="opacity:0.4;height:44px">Subscribe</button></footer>`, '--landing'),
]);
assert(reviewed(dirtyLanding, 'landing-navbar-search'), 'SPA <div id="root"><nav> landing header search chrome passed');
assert(reviewed(dirtyLanding, 'duplicate-hero-copy'), 'duplicate hero slogan passed');
assert(reviewed(dirtyLanding, 'overlapping-hero-visuals'), 'overlapping hero SVGs at load passed');
assert(!reviewed(cleanLanding, 'landing-navbar-search'), 'clean landing header false-positived search');
assert(!reviewed(cleanLanding, 'duplicate-hero-copy'), 'unique hero slogan false-positived duplicate');
assert(!reviewed(cleanLanding, 'overlapping-hero-visuals'), 'full-bleed hero image behind mark false-positived overlap');
assert(!cleanLanding.ids.has('cropped-media-aspect') && !reviewed(cleanLanding, 'cropped-media-aspect'), 'full-bleed responsive hero photo must not fail cropped-media-aspect');
assert(dirtyMidScroll.ids.has('translucent-overlap'), 'semi-transparent overlapping front sticky card passed');
assert(dirtyMidScroll.ids.has('offscreen-clipped-element'), 'element sliced off viewport edge inside overflow:hidden passed');
assert(reviewed(dirtyMidScroll, 'cropped-media-aspect'), '2:1 UI screenshot cropped to 1:1 with object-fit:cover missed review');
assert(dirtyMidScroll.ids.has('bottom-clipped-reveal'), 'footer wordmark clipped via CSS translate inside overflow:hidden passed');
assert(dirtyMidScroll.ids.has('responsive-reflow-break'), '1440px -> 390px live resize horizontal overflow & wide pin-spacer passed');
assert(!cleanMidScroll.ids.has('translucent-overlap'), 'dimmed back card behind opaque front card false-positived translucent-overlap');
assert(!cleanMidScroll.ids.has('offscreen-clipped-element'), 'negative-margin padded band or overflow-x:auto scroller false-positived offscreen-clipped-element');
assert(!cleanMidScroll.ids.has('cropped-media-aspect') && !reviewed(cleanMidScroll, 'cropped-media-aspect'), 'object-fit:contain screenshot false-positived cropped-media-aspect');
assert(!cleanMidScroll.ids.has('bottom-clipped-reveal'), 'rotated/centered/disabled footer controls false-positived bottom-clipped-reveal');
assert(!cleanMidScroll.ids.has('responsive-reflow-break'), 'clean responsive reflow false-positived responsive-reflow-break');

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
console.log('page-check (widths, text, art behind text, hidden text, corner press, file URLs, pacing, scroll and press feedback, touch, motion, resize, errors) passed');
} finally {
  rmSync(pageDir, { recursive: true, force: true });
}

const probe = run(dir + '/dom-audit.mjs', '--print');
const browser = runs('flows') && await chromium.launch();
if (browser) try {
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
    // Native <dialog open> outside the app shell and @import-ed theme tokens must also be caught.
    await page.setContent(`<style>
      @import url("data:text/css,:root{--imp-pop:%230f1b33;--imp-ink:%23e6ecff}.brand{--imp-pop:%23191815;--imp-ink:%23f4f2ec}");
      body{margin:0;background:#0c0c0a}
    </style><div id="shell" class="brand" style="color:var(--imp-ink)"><main><h1>Projects</h1></main></div>
    <dialog open style="background:var(--imp-pop);color:var(--imp-ink);padding:16px">Settings</dialog>`);
    const importedLeak = (await page.evaluate(probe)).issues.find(i => i.id === 'portal-theme-mismatch')?.detail ?? '';
    assert.match(importedLeak, /--imp-pop/, 'portal-theme-mismatch must inspect @import stylesheets and native <dialog open>');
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

    // Slanted buttons paint their colour on ::before: measure that fill, and still catch washed-out or misplaced ones
    for (const [label, css, low] of [
      ['white on a slanted red fill', 'isolation:isolate}.cut::before{background:#c81e1e;inset:0 6px;transform:skewX(-12deg)', false],
      ['white on a slanted pale fill', 'isolation:isolate}.cut::before{background:#fde8e8;inset:0 6px;transform:skewX(-12deg)', true],
      ['fill that misses the words', 'isolation:isolate}.cut::before{background:#c81e1e;inset:0 auto 0 0;width:8px', true],
      ['fill hidden behind an opaque parent', '}.cut::before{background:#c81e1e;inset:0', true],
      ['transparent fill', 'isolation:isolate}.cut::before{background:#c81e1e;inset:0;opacity:0', true],
    ]) {
      await page.setContent(`<!doctype html><html><head><style>body{margin:0;background:#fff;font:16px sans-serif}main{padding:24px;background:#fff}
        .cut{position:relative;border:0;background:none;color:#fff;min-height:48px;padding:0 28px;${css};content:"";position:absolute;z-index:-1}</style></head><body><main><button class="cut">Daftar kunjungan</button></main></body></html>`);
      assert.equal(await has('low-contrast-control'), low, `${label} judged wrongly`);
    }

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

    // 6. Indistinguishable active control (gray-on-gray segmented toggles vs clear high-contrast/underline/indicator patterns)
    const activeCase = async (bodyHtml, css = '') => {
      await page.setContent(`<style>
        body { margin: 0; background: #ffffff; color: #17191c; font: 14px/1.4 system-ui, sans-serif; padding: 24px; }
        button { min-height: 36px; padding: 0 12px; border: 0; font: inherit; cursor: pointer; }
        ${css}
      </style><main>${bodyHtml}</main>`);
      return audit();
    };
    const washedToggle = await activeCase(
      `<div class="grp"><button aria-pressed="true">Board</button><button aria-pressed="false">List</button></div>`,
      `.grp { display: inline-flex; padding: 2px; background: #f4f4f5; }
       button[aria-pressed="true"] { background: #ffffff; color: #18181b; font-weight: 500; }
       button[aria-pressed="false"] { background: transparent; color: #52525b; font-weight: 500; }`
    );
    assert(washedToggle.issues.some((i) => i.id === 'indistinguishable-active-control'), 'washed-out Board|List toggle passed');

    const crispToggle = await activeCase(
      `<div class="grp"><button aria-pressed="true">Board</button><button aria-pressed="false">List</button></div>`,
      `.grp { display: inline-flex; padding: 2px; background: #f4f4f5; }
       button[aria-pressed="true"] { background: #17191c; color: #fcfcfa; font-weight: 600; }
       button[aria-pressed="false"] { background: transparent; color: #52525b; font-weight: 500; }`
    );
    assert.deepEqual(crispToggle.issues, [], `high-contrast toggle false-positived: ${JSON.stringify(crispToggle.issues)}`);

    const underlineTabs = await activeCase(
      `<div role="tablist" style="display:flex;gap:8px;position:relative">
         <button role="tab" aria-selected="true" style="background:transparent;color:#17191c;border-bottom:2px solid #b45309">Overview</button>
         <button role="tab" aria-selected="false" style="background:transparent;color:#52525b;border-bottom:2px solid transparent">History</button>
       </div>`
    );
    assert.deepEqual(underlineTabs.issues, [], `underline tablist false-positived: ${JSON.stringify(underlineTabs.issues)}`);

    const slidingIndicatorTabs = await activeCase(
      `<div role="tablist" style="display:inline-flex;gap:8px;position:relative">
         <button role="tab" aria-selected="true" style="width:90px;background:transparent;color:#17191c">Datasets</button>
         <button role="tab" aria-selected="false" style="width:90px;background:transparent;color:#52525b">Notebooks</button>
         <span aria-hidden="true" style="position:absolute;left:0;bottom:0;width:90px;height:2px;background:#b45309"></span>
       </div>`
    );
    assert.deepEqual(slidingIndicatorTabs.issues, [], `sliding indicator tablist false-positived: ${JSON.stringify(slidingIndicatorTabs.issues)}`);

    // Default browser canvas (no body background): solid active pill must pass
    await page.setContent(`<!doctype html><html><body style="margin:0;padding:24px;font:14px sans-serif"><main>
      <div role="tablist" style="display:inline-flex;gap:4px">
        <button role="tab" aria-selected="true" style="height:36px;padding:0 12px;border:0;background:#2563eb;color:#ffffff;font-weight:600">Board</button>
        <button role="tab" aria-selected="false" style="height:36px;padding:0 12px;border:0;background:transparent;color:#334155">List</button>
      </div>
    </main></body></html>`);
    assert.deepEqual((await audit()).issues, [], 'solid active tab on default browser canvas false-positived');

    // Tailwind ring/box-shadow, inset underline shadow, outline, text-decoration underline
    for (const [label, css] of [
      ['ring box-shadow', `button[aria-selected="true"]{background:#fff;color:#111;box-shadow:0 0 0 2px #2563eb} button[aria-selected="false"]{background:#fff;color:#111;box-shadow:0 0 0 1px #e4e4e7}`],
      ['inset shadow underline', `button[aria-selected="true"]{background:transparent;color:#111;box-shadow:inset 0 -2px 0 #b45309} button[aria-selected="false"]{background:transparent;color:#52525b;box-shadow:none}`],
      ['outline active', `button[aria-selected="true"]{background:#fff;color:#111;outline:2px solid #2563eb} button[aria-selected="false"]{background:#fff;color:#111;outline:none}`],
      ['text-decoration underline', `button[aria-selected="true"]{background:transparent;color:#111;text-decoration:underline;text-decoration-thickness:2px} button[aria-selected="false"]{background:transparent;color:#52525b;text-decoration:none}`],
    ]) {
      const res = await activeCase(
        `<div role="tablist" style="display:inline-flex;gap:8px"><button role="tab" aria-selected="true">Alpha</button><button role="tab" aria-selected="false">Beta</button></div>`,
        css
      );
      assert.deepEqual(res.issues, [], `${label} false-positived: ${JSON.stringify(res.issues)}`);
    }

    // SVG radio dot & stroke-only checkmark icon
    const svgRadio = await activeCase(
      `<div role="radiogroup" style="display:inline-flex;gap:8px">
         <button role="radio" aria-checked="true" aria-label="Option A" style="background:#fff;color:#111"><svg width="16" height="16" fill="none" stroke="currentColor"><circle cx="8" cy="8" r="4" fill="currentColor"/></svg></button>
         <button role="radio" aria-checked="false" aria-label="Option B" style="background:#fff;color:#111"><svg width="16" height="16" fill="none" stroke="currentColor"></svg></button>
       </div>`
    );
    assert.deepEqual(svgRadio.issues, [], `SVG radio circle false-positived: ${JSON.stringify(svgRadio.issues)}`);

    const strokeCheck = await activeCase(
      `<div role="radiogroup" style="display:inline-flex;gap:8px">
         <button role="radio" aria-checked="true" style="background:#fff;color:#111;display:inline-flex;align-items:center;gap:4px"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M5 13l4 4L19 7"/></svg>Yes</button>
         <button role="radio" aria-checked="false" style="background:#fff;color:#111">No</button>
       </div>`
    );
    assert.deepEqual(strokeCheck.issues, [], `stroke-only checkmark icon false-positived: ${JSON.stringify(strokeCheck.issues)}`);

    // Filled vs outline SVG radio where fill="none" sits on child <circle> rather than root <svg>
    const childFillNoneRadio = await activeCase(
      `<div role="radiogroup" style="display:inline-flex;gap:8px">
         <button role="radio" aria-checked="true" aria-label="On" style="background:#fff;color:#111"><svg width="16" height="16"><circle cx="8" cy="8" r="5" fill="currentColor"/></svg></button>
         <button role="radio" aria-checked="false" aria-label="Off" style="background:#fff;color:#111"><svg width="16" height="16"><circle cx="8" cy="8" r="5" fill="none" stroke="currentColor" stroke-width="1.5"/></svg></button>
       </div>`
    );
    assert.deepEqual(childFillNoneRadio.issues, [], `filled-vs-outline child-circle SVG radio false-positived: ${JSON.stringify(childFillNoneRadio.issues)}`);

    // Pseudo-element patterns on equal-width tabs (including CSS scale, partial opacity fade, and rotate(90deg))
    for (const [label, css] of [
      ['pseudo opacity 0->1', `[role=tab]{position:relative;width:90px;background:transparent;color:#111}[role=tab]::after{content:"";position:absolute;inset:auto 0 0;height:2px;background:#2563eb;opacity:0}[aria-selected=true]::after{opacity:1}`],
      ['pseudo opacity 0.15->1', `[role=tab]{position:relative;width:90px;background:transparent;color:#111}[role=tab]::after{content:"";position:absolute;inset:auto 0 0;height:2px;background:#2563eb;opacity:0.15}[aria-selected=true]::after{opacity:1}`],
      ['pseudo width 0->100%', `[role=tab]{position:relative;width:90px;background:transparent;color:#111}[role=tab]::after{content:"";position:absolute;left:0;bottom:0;width:0;height:2px;background:#2563eb}[aria-selected=true]::after{width:100%}`],
      ['pseudo height 0->2px', `[role=tab]{position:relative;width:90px;background:transparent;color:#111}[role=tab]::after{content:"";position:absolute;inset:auto 0 0;height:0;background:#2563eb}[aria-selected=true]::after{height:2px}`],
      ['pseudo scaleX', `[role=tab]{position:relative;width:90px;background:transparent;color:#111}[role=tab]::after{content:"";position:absolute;inset:auto 0 0;height:2px;background:#2563eb;transform:scaleX(0)}[aria-selected=true]::after{transform:scaleX(1)}`],
      ['pseudo css scale', `[role=tab]{position:relative;width:90px;background:transparent;color:#111}[role=tab]::after{content:"";position:absolute;inset:auto 0 0;height:2px;background:#2563eb;scale:0 1}[aria-selected=true]::after{scale:1 1}`],
      ['pseudo rotate(90deg)', `[role=tab]{position:relative;width:90px;background:transparent;color:#111}[aria-selected=true]::before{content:"";position:absolute;left:4px;top:14px;width:8px;height:8px;background:#2563eb;transform:rotate(90deg)}`],
      ['pseudo border-color', `[role=tab]{position:relative;width:90px;background:transparent;color:#111}[role=tab]::after{content:"";position:absolute;inset:auto 0 0;border-bottom:2px solid transparent}[aria-selected=true]::after{border-bottom-color:#2563eb}`],
      ['pseudo border-left', `[role=tab]{position:relative;width:90px;background:transparent;color:#111}[aria-selected=true]::before{content:"";position:absolute;inset:4px auto 4px 0;border-left:3px solid #2563eb}`],
      ['shared ::before + active ::after', `[role=tab]{position:relative;width:90px;background:transparent;color:#111}[role=tab]::before{content:"";display:inline-block;width:6px;height:6px;background:#10b981;margin-right:6px}[aria-selected=true]::after{content:"";position:absolute;inset:auto 0 0;height:2px;background:#2563eb}`],
    ]) {
      const res = await activeCase(
        `<div role="tablist" style="display:inline-flex;gap:8px"><button role="tab" aria-selected="true">One</button><button role="tab" aria-selected="false">Two</button></div>`,
        css
      );
      assert.deepEqual(res.issues, [], `${label} false-positived: ${JSON.stringify(res.issues)}`);
    }

    // Dark-mode rgba() text opacity, full-label inner-span pill, vertical tablist sliding bar, translucent default-canvas pill, alpha-varying shadow
    const darkRgbaTabs = await activeCase(
      `<div role="tablist" style="display:inline-flex;gap:8px"><button role="tab" aria-selected="true">Alpha</button><button role="tab" aria-selected="false">Beta</button></div>`,
      `body{background:#0f172a;color:#fff} [role=tab]{background:transparent} [aria-selected=true]{color:#fff;font-weight:600} [aria-selected=false]{color:rgba(255,255,255,0.5);font-weight:400}`
    );
    assert.deepEqual(darkRgbaTabs.issues, [], `dark rgba text tabs false-positived: ${JSON.stringify(darkRgbaTabs.issues)}`);

    const innerSpanPill = await activeCase(
      `<div role="tablist" style="display:inline-flex;gap:8px">
         <button role="tab" aria-selected="true" style="background:transparent;padding:0"><span style="display:inline-block;padding:6px 12px;border-radius:999px;background:#17191c;color:#fff">Overview</span></button>
         <button role="tab" aria-selected="false" style="background:transparent;color:#52525b">History</button>
       </div>`
    );
    assert.deepEqual(innerSpanPill.issues, [], `inner-span full-label pill false-positived: ${JSON.stringify(innerSpanPill.issues)}`);

    const verticalTabs = await activeCase(
      `<div role="tablist" style="display:inline-flex;flex-direction:column;gap:0;position:relative">
         <button role="tab" aria-selected="true" style="height:36px;padding-left:12px;background:transparent;color:#111">Overview</button>
         <button role="tab" aria-selected="false" style="height:36px;padding-left:12px;background:transparent;color:#52525b">Settings</button>
         <span aria-hidden="true" style="position:absolute;left:0;top:0;width:3px;height:36px;background:#2563eb"></span>
       </div>`
    );
    assert.deepEqual(verticalTabs.issues, [], `vertical tablist sliding bar false-positived: ${JSON.stringify(verticalTabs.issues)}`);

    await page.setContent(`<!doctype html><html><body style="margin:0;padding:24px;font:14px sans-serif"><main>
      <div role="tablist" style="display:inline-flex;gap:4px">
        <button role="tab" aria-selected="true" style="height:36px;padding:0 12px;border:0;background:rgba(37,99,235,0.45);color:#0f172a">Board</button>
        <button role="tab" aria-selected="false" style="height:36px;padding:0 12px;border:0;background:transparent;color:#334155">List</button>
      </div>
    </main></body></html>`);
    assert.deepEqual((await audit()).issues, [], 'translucent active pill on default canvas false-positived');

    const alphaShadow = await activeCase(
      `<div role="tablist" style="display:inline-flex;gap:8px"><button role="tab" aria-selected="true">Alpha</button><button role="tab" aria-selected="false">Beta</button></div>`,
      `button[aria-selected="true"]{background:#fff;color:#111;box-shadow:0 0 0 2px rgba(37,99,235,1)} button[aria-selected="false"]{background:#fff;color:#111;box-shadow:0 0 0 2px rgba(37,99,235,0.25)}`
    );
    assert.deepEqual(alphaShadow.issues, [], `alpha-varying box-shadow false-positived: ${JSON.stringify(alphaShadow.issues)}`);

    // False negatives that MUST be caught: Radix data-state="on"/"off" (light + dark), icon toggles, invisible/hairline borders, ghost/identical pseudos, count badge, washed inner pill, nested button
    const radixOnOff = await activeCase(
      `<div class="grp"><button data-state="on">Board</button><button data-state="off">List</button></div>`,
      `.grp{display:inline-flex;padding:2px;background:#f4f4f5} [data-state=on]{background:#fff;color:#18181b} [data-state=off]{background:transparent;color:#52525b}`
    );
    assert(radixOnOff.issues.some((i) => i.id === 'indistinguishable-active-control'), 'washed Radix data-state="on"/"off" toggle passed');

    const washedIconToggle = await activeCase(
      `<div class="grp">
         <button aria-pressed="true" style="display:inline-flex;align-items:center;gap:6px"><svg width="14" height="14"><rect x="2" y="2" width="10" height="10" fill="none" stroke="currentColor" stroke-width="2"/></svg>Board</button>
         <button aria-pressed="false" style="display:inline-flex;align-items:center;gap:6px"><svg width="14" height="14" fill="none" stroke="currentColor" stroke-width="2"><line x1="2" y1="7" x2="12" y2="7"/></svg>List</button>
       </div>`,
      `.grp{display:inline-flex;padding:2px;background:#f4f4f5} [aria-pressed=true]{background:#fff;color:#18181b} [aria-pressed=false]{background:transparent;color:#52525b}`
    );
    assert(washedIconToggle.issues.some((i) => i.id === 'indistinguishable-active-control'), 'washed Board|List toggle with SVG icons passed');

    const sameColorBorder = await activeCase(
      `<div class="grp"><button aria-pressed="true">Board</button><button aria-pressed="false">List</button></div>`,
      `.grp{display:inline-flex;padding:2px;background:#f4f4f5} [aria-pressed=true]{background:#fff;color:#18181b;border:2px solid #fff} [aria-pressed=false]{background:transparent;color:#52525b}`
    );
    assert(sameColorBorder.issues.some((i) => i.id === 'indistinguishable-active-control'), 'washed toggle with invisible 2px #fff border passed');

    const faintHairline = await activeCase(
      `<div class="grp"><button aria-pressed="true">Board</button><button aria-pressed="false">List</button></div>`,
      `.grp{display:inline-flex;padding:2px;background:#f4f4f5} [aria-pressed=true]{background:#fff;color:#18181b;border:1px solid #e4e4e7} [aria-pressed=false]{background:transparent;color:#52525b}`
    );
    assert(faintHairline.issues.some((i) => i.id === 'indistinguishable-active-control'), 'washed toggle with faint 1px #e4e4e7 hairline passed');

    const identicalPseudoWidthLeak = await activeCase(
      `<div role="tablist" class="grp"><button role="tab" aria-selected="true">Overview</button><button role="tab" aria-selected="false">API</button></div>`,
      `.grp{display:inline-flex;padding:2px;background:#f4f4f5} [role=tab]{position:relative} [aria-selected=true]{background:#fff;color:#18181b} [aria-selected=false]{background:transparent;color:#52525b} [role=tab]::after{content:"";position:absolute;inset:auto 0 0;height:2px;background:#a1a1aa}`
    );
    assert(identicalPseudoWidthLeak.issues.some((i) => i.id === 'indistinguishable-active-control'), 'identical decorative ::after on different-width tabs passed');

    const ghostPseudo = await activeCase(
      `<div role="tablist" class="grp"><button role="tab" aria-selected="true">Board</button><button role="tab" aria-selected="false">List</button></div>`,
      `.grp{display:inline-flex;padding:2px;background:#f4f4f5} [role=tab]{position:relative} [aria-selected=true]{background:#fff;color:#18181b} [aria-selected=false]{background:transparent;color:#52525b} [aria-selected=true]::after{content:"";position:absolute;inset:auto 0 0;height:2px;background:#2563eb;opacity:0.06}`
    );
    assert(ghostPseudo.issues.some((i) => i.id === 'indistinguishable-active-control'), 'ghost opacity:0.06 active ::after passed');

    const darkWashed = await activeCase(
      `<div class="grp"><button data-state="on">In-Memory</button><button data-state="off">Live</button></div>`,
      `body{background:#121316;color:#f5f5f4} .grp{display:inline-flex;padding:2px;background:#1e2024} [data-state=on]{background:#27292e;color:#f5f5f4} [data-state=off]{background:transparent;color:#a1a1aa}`
    );
    assert(darkWashed.issues.some((i) => i.id === 'indistinguishable-active-control'), 'washed dark-mode data-state toggle passed');

    const countBadgeWashed = await activeCase(
      `<div role="tablist" class="grp"><button role="tab" aria-selected="true">Inbox <span style="background:#e4e4e7;padding:2px 6px">3</span></button><button role="tab" aria-selected="false">Archive</button></div>`,
      `.grp{display:inline-flex;padding:2px;background:#f4f4f5} [aria-selected=true]{background:#fff;color:#18181b} [aria-selected=false]{background:transparent;color:#52525b}`
    );
    assert(countBadgeWashed.issues.some((i) => i.id === 'indistinguishable-active-control'), 'washed tab masked by count badge passed');

    const washedLayoutPill = await activeCase(
      `<div role="tablist" class="grp"><button role="tab" aria-selected="true" style="position:relative;background:transparent;color:#18181b"><span aria-hidden="true" style="position:absolute;inset:0;background:#ffffff;z-index:-1"></span>Board</button><button role="tab" aria-selected="false" style="background:transparent;color:#52525b">List</button></div>`,
      `.grp{display:inline-flex;padding:2px;background:#f4f4f5;position:relative;z-index:0}`
    );
    assert(washedLayoutPill.issues.some((i) => i.id === 'indistinguishable-active-control'), 'washed inner layoutId pill passed');

    const nestedBtnTab = await activeCase(
      `<div role="tablist" class="grp"><div role="tab" aria-selected="true" style="display:inline-flex;align-items:center;height:36px;padding:0 8px;background:#fff;color:#18181b">Tab 1 <button aria-pressed="true" aria-label="Pin" style="min-height:24px;height:24px;width:24px;padding:0;background:#17191c;color:#fff">P</button></div><div role="tab" aria-selected="false" style="display:inline-flex;align-items:center;height:36px;padding:0 8px;background:transparent;color:#52525b">Tab 2</div></div>`,
      `.grp{display:inline-flex;padding:2px;background:#f4f4f5}`
    );
    assert(nestedBtnTab.issues.some((i) => i.id === 'indistinguishable-active-control'), 'washed tab with nested toggle button passed');

    console.log('active control contrast separation (washed toggle vs crisp toggle/underline/sliding indicator) passed');

    // 7. Monospace tracked-uppercase UI chrome (including Next.js __JetBrains_Mono_ hash & ARIA grid allowlist)
    // and HTML pill clouds (including <ul><li><span> vs vertical mobile lists)
    const mechaChrome = await activeCase(
      `<p class="kicker">Unified Data Platform</p>
       <span class="eyebrow">System Architecture</span>
       <div class="spine">Connections Overview</div>
       <small class="foot">Enterprise On-Prem Edition</small>`,
      `.kicker,.eyebrow,.spine,.foot{font-family:"__JetBrains_Mono_a1b2c3",ui-monospace,monospace;font-size:12px;letter-spacing:0.12em;text-transform:uppercase;color:#17191c}`
    );
    assert(mechaChrome.issues.some((i) => i.id === 'mono-ui-chrome'), 'Next.js mangled uppercase tracked monospace UI chrome passed');

    const cleanSansAndCode = await activeCase(
      `<p class="kicker">Unified Data Platform</p>
       <span class="eyebrow">System Architecture</span>
       <div class="spine">Connections Overview</div>
       <pre><code>SELECT * FROM ORDERS WHERE STATUS = 'OPEN'</code></pre>
       <kbd style="font-family:monospace;letter-spacing:0.12em;text-transform:uppercase">CMD+K</kbd>
       <table><tbody><tr><td style="font-family:monospace;letter-spacing:0.12em;text-transform:uppercase">ACTIVE NODE</td></tr></tbody></table>
       <div role="grid"><div role="row"><span role="columnheader" style="font-family:monospace;letter-spacing:0.12em;text-transform:uppercase">SERVICE NAME</span><span role="columnheader" style="font-family:monospace;letter-spacing:0.12em;text-transform:uppercase">LATENCY P95</span><span role="columnheader" style="font-family:monospace;letter-spacing:0.12em;text-transform:uppercase">ERROR BUDGET</span></div></div>`,
      `.kicker,.eyebrow,.spine{font-family:sans-serif;font-size:12px;letter-spacing:0.1em;text-transform:uppercase;color:#17191c}`
    );
    assert(!cleanSansAndCode.issues.some((i) => i.id === 'mono-ui-chrome'), 'proportional sans + code/table/ARIA grid monospace false-positived mono-ui-chrome');

    const pillCloud = await activeCase(
      `<article class="card"><h2>Capabilities</h2><ul class="pills">
        <li><span>Zero-DB Stateless</span></li><li><span>OIDC Credentials</span></li><li><span>CSP Frame Policy</span></li>
        <li><span>AES-256 Vault</span></li><li><span>Air-Gapped Drivers</span></li><li><span>FIFO GPU Queue</span></li><li><span>MCP 12 Tools</span></li>
      </ul></article>`,
      `.pills{display:flex;flex-wrap:wrap;gap:6px;list-style:none;padding:0;margin:0}
       .pills li span{display:inline-flex;align-items:center;height:28px;padding:0 10px;border-radius:999px;border:1px solid #d4d4d8;background:#f4f4f5;font-size:12px}`
    );
    assert(pillCloud.issues.some((i) => i.id === 'html-pill-cloud'), '7-pill semantic ul>li>span jargon cloud passed');

    const trimmedHighlightsAndVerticalList = await activeCase(
      `<article class="card" style="width:360px"><h2>Capabilities</h2><div class="pills">
        <span>PostgreSQL &amp; Warehouse</span><span>Encrypted Vault</span><span>GPU Slots</span><span>MCP Ready</span>
      </div><ul class="rows">
        <li>Connect SQL database cleanly</li><li>Run Prepare recipe transforms</li><li>Lock semantic KPI metrics</li>
        <li>Publish interactive BI charts</li><li>Schedule automated workflows</li><li>Monitor GPU slot usage</li>
      </ul></article>`,
      `.pills{display:flex;flex-wrap:wrap;gap:6px}
       .pills span{display:inline-flex;align-items:center;height:28px;padding:0 10px;border-radius:999px;border:1px solid #d4d4d8;background:#f4f4f5;font-size:12px}
       .rows{display:flex;flex-direction:column;gap:8px;list-style:none;padding:0;margin:8px 0 0}
       .rows li{display:flex;align-items:center;height:40px;width:330px;padding:0 12px;border-radius:8px;border:1px solid #d4d4d8;background:#f4f4f5;font-size:13px}`
    );
    assert(!trimmedHighlightsAndVerticalList.issues.some((i) => i.id === 'html-pill-cloud'), '4-item highlight strip or stacked vertical mobile list false-positived html-pill-cloud');
    console.log('mono-ui-chrome and html-pill-cloud regression checks passed');

    await page.close();
  }
} finally {
  await browser.close();
}
