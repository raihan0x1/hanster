#!/usr/bin/env node
// One command for the checks a screenshot cannot show. Runs dom-audit.mjs in a real browser, then width, motion,
// and touch checks. No dependency of its own: it uses the Playwright it finds.
//
// Usage:
//   node page-check.mjs <file.html | file:///path/file.html | http://localhost:3000/route> [--landing] [--json]
//   --landing also reviews pacing (empty areas, one ground, no picture), scroll response, and press feedback
// Exit: 0 no detected defects (check reviews), 1 problems found, 2 blocked (no Playwright or no browser)

import { existsSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { runDomAuditInBrowser } from './dom-audit.mjs';
import { launchChromium } from './playwright-env.mjs';

const WIDTHS = [320, 375, 390, 768, 1024, 1280, 1440, 1920];
const IDLE_MS = 5200; // WCAG 2.2.2: motion that starts by itself and lasts over 5 s needs a way to stop it
const TOUCH_PX = 44;
const landing = process.argv.includes('--landing');

const target = process.argv.slice(2).find((a) => !a.startsWith('--'));
if (!target) {
  console.error('Usage: node page-check.mjs <file.html | file:///path/file.html | http://localhost:3000/route> [--landing] [--json]');
  process.exit(2);
}
const isWeb = /^https?:\/\//i.test(target);
const isFileUrl = /^file:\/\//i.test(target);
let url;
if (isWeb) {
  url = target;
} else if (isFileUrl) {
  let localPath;
  try {
    const parsed = new URL(target);
    parsed.search = '';
    parsed.hash = '';
    localPath = fileURLToPath(parsed);
  } catch {
    console.error(`BLOCKED: invalid file URL: ${target}`);
    process.exit(2);
  }
  if (!existsSync(localPath) || !statSync(localPath).isFile()) {
    console.error(`BLOCKED: ${target} is not an existing file.`);
    process.exit(2);
  }
  url = target;
} else {
  if (!existsSync(target) || !statSync(target).isFile()) {
    console.error(`BLOCKED: ${target} is not an existing file.`);
    process.exit(2);
  }
  url = pathToFileURL(resolve(target)).href;
}

let browser;
try {
  browser = await launchChromium();
} catch {
  console.error('BLOCKED: no Playwright browser found. Run `npm i --no-save playwright && npx playwright install chromium`,');
  console.error('or paste the output of `dom-audit.mjs --print` into a browser console. Report these checks as UNVERIFIED until then.');
  process.exit(2);
}

const problems = [];
const reviews = [];
const report = (id, detail) => problems.push({ id, detail });
const loadErrors = new Set();

async function open(options = {}) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, ...options });
  try {
    const page = await context.newPage();
    page.on('pageerror', (e) => loadErrors.add(e.message));
    page.on('console', (m) => m.type() === 'error' && loadErrors.add(m.text()));
    await page.addInitScript(() => {
      const request = window.requestAnimationFrame.bind(window);
      window.__frames = 0;
      window.requestAnimationFrame = (fn) => {
        window.__frames++;
        return request(fn);
      };
    });
    await page.goto(url);
    await page.waitForTimeout(700);
    await page.evaluate(() => (document.documentElement.style.scrollBehavior = 'auto'));
    return page;
  } catch (err) {
    await context.close().catch(() => {});
    throw err;
  }
}

// Each item opens its own page, so a few can run side by side. The limit keeps slow machines from starving the timed checks.
async function sideBySide(items, limit, check) {
  const queue = [...items];
  await Promise.all(Array.from({ length: limit }, async () => {
    while (queue.length) await check(queue.shift());
  }));
}

const scrollTo = async (page, part) => {
  await page.evaluate((p) => scrollTo(0, (document.documentElement.scrollHeight - innerHeight) * p), part);
  await page.waitForTimeout(120);
};

// Lazy and scroll-revealed content only counts once someone has scrolled past it.
async function walk(page) {
  for (let i = 0; i <= 12; i++) {
    await page.evaluate((p) => scrollTo(0, document.documentElement.scrollHeight * p), i / 12);
    await page.waitForTimeout(45);
  }
  await scrollTo(page, 0);
  await page.waitForTimeout(400);
}

async function framesPerSecond(page, ms = 800) {
  const before = await page.evaluate(() => window.__frames);
  await page.waitForTimeout(ms);
  return Math.round((((await page.evaluate(() => window.__frames)) - before) / ms) * 1000);
}

const endlessAnimations = (page) =>
  page.evaluate(() =>
    document
      .getAnimations()
      .filter((a) => {
        const box = a.effect?.target?.getBoundingClientRect();
        const endless = a.effect?.getComputedTiming().endTime === Infinity && a.timeline === document.timeline;
        return a.playState === 'running' && endless && box && box.bottom > 0 && box.top < innerHeight;
      })
      .map((a) => a.animationName || 'script animation'),
  );

const textOutsideItsBox = (page) =>
  page.evaluate(() => {
    const found = [];
    for (const el of document.querySelectorAll('h1,h2,h3,h4,p,b,strong,button,a,dt,dd,li,summary,label,legend,td,th')) {
      const style = getComputedStyle(el);
      if (!el.offsetWidth || el.clientWidth < 4 || style.display === 'inline' || style.visibility === 'hidden') continue;
      if (/auto|scroll/.test(style.overflowX) || style.textOverflow === 'ellipsis' || el.scrollWidth <= el.clientWidth + 2) continue;
      const right = el.getBoundingClientRect().right + 2;
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      while (walker.nextNode()) {
        const range = document.createRange();
        range.selectNodeContents(walker.currentNode);
        if (walker.currentNode.data.trim() && [...range.getClientRects()].some((r) => r.width && r.right > right)) {
          found.push(el.textContent.trim().slice(0, 28));
          break;
        }
      }
    }
    return found;
  });

const smallTargets = (page) =>
  page.evaluate((min) => {
    const controls = 'button,summary,select,[role=button],[role=switch],input:not([type=radio],[type=checkbox],[type=range],[type=hidden])';
    return [...document.querySelectorAll(controls)]
      .filter((el) => {
        const box = el.getBoundingClientRect();
        const style = getComputedStyle(el);
        if (!box.width || !box.height || el.disabled || style.visibility === 'hidden' || style.opacity === '0') return false;
        const slop = getComputedStyle(el, '::after');
        const reach = (size, side) => (slop.content !== 'none' && slop.position === 'absolute' ? Math.max(size, parseFloat(slop[side]) || 0) : size);
        return reach(box.height, 'height') < min - 0.5 || reach(box.width, 'width') < min - 0.5;
      })
      .map((el) => {
        const box = el.getBoundingClientRect();
        return `${(el.getAttribute('aria-label') || el.textContent || el.name || el.id).trim().slice(0, 20)} ${Math.round(box.width)}x${Math.round(box.height)}`;
      });
  }, TOUCH_PX);

async function auditThemes() {
  const states = ['light', 'dark'].flatMap((colorScheme) => [[1440, 900], [390, 844]].map(([width, height]) => ({ colorScheme, width, height })));
  await sideBySide(states, 2, async ({ colorScheme, width, height }) => {
    const page = await open({ viewport: { width, height }, colorScheme });
    await walk(page);
    const result = await page.evaluate(`(${runDomAuditInBrowser.toString()})()`);
    const state = `OS ${colorScheme}, ${width}px, ${result.surface} surface`;
    for (const issue of result.issues) report(issue.id, `${state}: ${issue.detail}`);
    for (const detail of result.reviews) reviews.push({ id: 'dom-review', detail: `${state}: ${detail}` });
    if (result.surface !== colorScheme) {
      reviews.push({ id: 'theme-unverified', detail: `${state}. Verify supported themes with the app's own controls.` });
    }
    await page.context().close();
  });
}

async function checkWidths() {
  await sideBySide(WIDTHS, 3, async (width) => {
    const page = await open({ viewport: { width, height: width < 700 ? 800 : 900 } });
    await walk(page);
    const sideways = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
    if (sideways > 1) report('sideways-scroll', `${width}px: page is ${sideways}px too wide`);
    // Sticky headers often carry more half way down than at the top.
    for (const part of [0, 0.5]) {
      await scrollTo(page, part);
      const cut = await textOutsideItsBox(page);
      if (cut.length) report('text-outside-its-box', `${width}px, ${part ? 'half way down' : 'top'}: ${[...new Set(cut)].slice(0, 4).join(' | ')}`);
    }
    if (width === 390) {
      const small = await smallTargets(page);
      if (small.length) report('small-touch-target', `${small.length} under ${TOUCH_PX}px at 390px: ${small.slice(0, 5).join(', ')}`);
    }
    await page.context().close();
  });
}

const HIDE_TEXT = '*, ::before, ::after { -webkit-text-fill-color: transparent !important; text-shadow: none !important; text-decoration-color: transparent !important; transition: none !important }';

// Words a reader would be reading now: in the middle of the window and not under a header or panel.
const readableText = (page) =>
  page.evaluate(() => {
    const dot = Object.assign(document.createElement('canvas'), { width: 1, height: 1 }).getContext('2d', { willReadFrequently: true });
    const rgb = (color) => {
      dot.clearRect(0, 0, 1, 1);
      dot.fillStyle = color;
      dot.fillRect(0, 0, 1, 1);
      return [...dot.getImageData(0, 0, 1, 1).data];
    };
    const visibleClip = (node) => {
      let left = 0;
      let top = 0;
      let right = innerWidth;
      let bottom = innerHeight;
      for (let cur = node; cur && cur !== document.body && cur !== document.documentElement; cur = cur.parentElement) {
        const cs = getComputedStyle(cur);
        if (/^rect\(\s*[01]px,\s*[01]px,\s*[01]px,\s*[01]px\s*\)$/.test(cs.clip)) return null;
        const insetMatch = cs.clipPath.match(/^inset\(\s*([^)]+)\)/);
        if (insetMatch) {
          const raw = insetMatch[1].split(/\s+round\b/i)[0].trim().split(/\s+/);
          if (raw.length >= 1 && raw.length <= 4 && raw.every((tok) => /^-?(?:\d+\.?\d*|\.\d+)(?:px|%)?$/.test(tok))) {
            const br = cur.getBoundingClientRect();
            const toPx = (tok, dim) => (tok.endsWith('%') ? (parseFloat(tok) / 100) * dim : parseFloat(tok));
            const [t, r = t, b = t, l = r] = raw;
            left = Math.max(left, br.left + toPx(l, br.width));
            right = Math.min(right, br.right - toPx(r, br.width));
            top = Math.max(top, br.top + toPx(t, br.height));
            bottom = Math.min(bottom, br.bottom - toPx(b, br.height));
            if (right - left <= 1 || bottom - top <= 1) return null;
          }
        }
        const clipsX = /^(?:hidden|clip|scroll|auto)$/.test(cs.overflowX);
        const clipsY = /^(?:hidden|clip|scroll|auto)$/.test(cs.overflowY);
        if (clipsX || clipsY) {
          const br = cur.getBoundingClientRect();
          if (clipsX) { left = Math.max(left, br.left); right = Math.min(right, br.right); }
          if (clipsY) { top = Math.max(top, br.top); bottom = Math.min(bottom, br.bottom); }
          if (right - left <= 1 || bottom - top <= 1) return null;
        }
        if (cs.position === 'fixed') break;
      }
      return { left, top, right, bottom };
    };
    const found = [];
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const text = walker.currentNode.data.trim();
      const el = walker.currentNode.parentElement;
      if (text.length < 2 || !el || el.closest('script,style,noscript,svg,[aria-hidden=true],[hidden],[inert],:disabled,[aria-disabled=true],.sr-only')) continue;
      const style = getComputedStyle(el);
      const [r, g, b, a] = rgb(style.webkitTextFillColor);
      if (style.visibility === 'hidden' || a < 250 || !el.checkVisibility({ checkOpacity: true, opacityProperty: true })) continue;
      const clip = visibleClip(el);
      if (!clip) continue;
      const range = document.createRange();
      range.selectNodeContents(walker.currentNode);
      const size = parseFloat(style.fontSize);
      const lines = [];
      for (const q of range.getClientRects()) {
        const left = Math.max(q.left, clip.left);
        const right = Math.min(q.right, clip.right);
        const top = Math.max(q.top, clip.top);
        const bottom = Math.min(q.bottom, clip.bottom);
        const width = right - left;
        const height = bottom - top;
        if (width < 8 || height <= 1 || top < innerHeight * 0.12 || bottom > innerHeight * 0.88) continue;
        const topEl = document.elementFromPoint(left + width / 2, top + height / 2);
        if (!topEl || topEl === el || el.contains(topEl) || topEl.contains(el)) {
          lines.push([left, top, width, height]);
        }
      }
      if (!lines.length) continue;
      found.push({
        // Scenery-sized words, marked *, stay readable with an object across them, so a person decides.
        words: (size >= 72 ? '*' : '') + text.replace(/\s+/g, ' ').slice(0, 32),
        color: [r, g, b],
        min: size >= 24 || (size >= 18.66 && parseInt(style.fontWeight, 10) >= 700) ? 3 : 4.5,
        lines,
      });
    }
    return found;
  });

// A picture is a photo, a drawing or a scene big enough to look at. Icons and gradients are not.
const showsPicture = (page) =>
  page.evaluate(() => [...document.querySelectorAll('body, body *')].some((el) => {
    if (!/^(?:img|video|canvas|svg)$/i.test(el.tagName) && !getComputedStyle(el).backgroundImage.includes('url(')) return false;
    const r = el.getBoundingClientRect();
    return Math.min(r.width, r.height) >= 100 && r.bottom > 0 && r.top < innerHeight && el.checkVisibility({ checkOpacity: true });
  }));

// What the visible elements look like now. Opacity is left out: a page that only fades in is still a still page.
const poses = (page) =>
  page.evaluate(() => {
    window.__ids ??= new WeakMap();
    window.__nextId ??= 0;
    const seen = {};
    for (const el of document.querySelectorAll('body *')) {
      const r = el.getBoundingClientRect();
      if (r.width * r.height < 900 || r.bottom < 0 || r.top > innerHeight) continue;
      if (!window.__ids.has(el)) window.__ids.set(el, window.__nextId++);
      const s = getComputedStyle(el);
      // A looping canvas hides what scrolling adds to it, so a number or label that follows the scroll counts too.
      const drawn = el.tagName === 'CANVAS' ? window.__frames : el.childElementCount ? '' : el.textContent;
      seen[window.__ids.get(el)] = [s.transform, s.translate, s.rotate, s.scale, s.clipPath, s.strokeDashoffset, s.backgroundPosition, s.backgroundSize, s.maskPosition, drawn].join('|');
    }
    return seen;
  });
const changed = (a, b) => Object.keys(b).filter((id) => id in a && a[id] !== b[id]);

// Counts the stops where scrolling itself changed something, leaving out what moves on its own.
async function checkScrollResponse() {
  if (!landing) return;
  const page = await open({ viewport: { width: 1440, height: 900 } });
  const end = await page.evaluate(() => document.documentElement.scrollHeight - innerHeight);
  const drawsAlways = (alone) => page.evaluate((ids) => [...document.querySelectorAll('canvas')].some((el) => {
    const r = el.getBoundingClientRect();
    return ids.includes(String(window.__ids.get(el))) && r.width * r.height > innerWidth * innerHeight * 0.15;
  }), [...alone]);
  if (end > 1800) {
    let alive = 0;
    let stops = 0;
    for (let y = 450; y < end; y += Math.max(450, end / 16)) {
      await page.evaluate((top) => scrollTo(0, top), y);
      await page.waitForTimeout(500);
      const rest = await poses(page);
      await page.waitForTimeout(250);
      const idle = await poses(page);
      const alone = new Set(changed(rest, idle));
      if (await drawsAlways(alone)) continue; // what scrolling adds to a looping scene has to be watched
      await page.mouse.move(720, 450);
      await page.mouse.wheel(0, 160);
      await page.waitForTimeout(350);
      stops++;
      if (changed(idle, await poses(page)).some((id) => !alone.has(id))) alive++;
    }
    if (stops && alive < stops / 3) reviews.push({ id: 'still-page', detail: `scrolling moves something at ${alive} of ${stops} places. Give the chapters scenes that scrolling plays. See references/motion-and-feel.md` });
  }
  await page.context().close();
}

// A press must be visible at once, before any result arrives.
async function checkPress() {
  if (!landing) return;
  const page = await open();
  try {
    const look = (el) => el.evaluate((node) => [node, ...[...node.querySelectorAll('*')].slice(0, 12)].map((part) => {
      const s = getComputedStyle(part);
      return [s.transform, s.scale, s.translate, s.backgroundColor, s.color, s.boxShadow, s.opacity, s.filter, s.borderColor].join('|');
    }).join());
    const dead = [];
    let tried = 0;
    for (const el of await page.$$('button:not(:disabled), a[class*=btn], a[class*=button], [role=button]')) {
      if (tried === 8) break;
      let down = false;
      try {
        await el.scrollIntoViewIfNeeded({ timeout: 300 });
        await el.hover({ timeout: 300 });
        await page.waitForTimeout(260);
        const before = await look(el);
        await page.mouse.down();
        down = true;
        await page.waitForTimeout(140);
        const after = await look(el);
        await page.mouse.move(-10, -10); // release outside the viewport so no control activates
        await page.mouse.up();
        down = false;
        tried++;
        if (before === after) dead.push(await el.evaluate((node) => (node.textContent.trim() || node.ariaLabel || node.id).replace(/\s+/g, ' ').slice(0, 24)));
      } catch {
        // hidden or covered: other checks cover that
      } finally {
        if (down) {
          await page.mouse.move(-10, -10).catch(() => {});
          await page.mouse.up().catch(() => {});
        }
      }
    }
    if (tried > 2 && dead.length > tried / 2) reviews.push({ id: 'dead-press', detail: `${dead.length} of ${tried} buttons look the same while pressed: ${dead.slice(0, 4).join(' | ')}` });
  } finally {
    await page.context().close().catch(() => {});
  }
}

// Runs in a blank page, which decodes the screenshots. `texts` are measured against a capture without words.
const readPixels = async ({ bare, full, texts }) => {
  const load = async (data) => {
    const image = new Image();
    image.src = `data:image/png;base64,${data}`;
    await image.decode();
    const c = Object.assign(document.createElement('canvas'), { width: image.width, height: image.height }).getContext('2d', { willReadFrequently: true });
    c.drawImage(image, 0, 0);
    return c.getImageData(0, 0, image.width, image.height);
  };
  const light = (r, g, b) => {
    const [x, y, z] = [r, g, b].map((v) => (v / 255 <= 0.03928 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4));
    return 0.2126 * x + 0.7152 * y + 0.0722 * z;
  };
  const back = await load(bare);
  const lost = texts.filter(({ color, min, lines }) => {
    const ink = light(...color);
    let low = 0;
    let all = 0;
    for (const [left, top, width, height] of lines) {
      for (let y = Math.floor(top); y < top + height; y += 3) {
        for (let x = Math.floor(left); x < left + width; x += 3) {
          const i = (y * back.width + x) * 4;
          const ground = light(back.data[i], back.data[i + 1], back.data[i + 2]);
          all++;
          if ((Math.max(ink, ground) + 0.05) / (Math.min(ink, ground) + 0.05) < min) low++;
        }
      }
    }
    return low / all > 0.2;
  }).map(({ words }) => words);
  if (!full) return { lost };

  // Pacing: flat cells, the largest rectangle of them, and the most common ground.
  const page = await load(full);
  const cell = 26;
  const cols = Math.floor(page.width / cell);
  const rows = Math.floor(page.height / cell);
  const grounds = new Map();
  const run = new Array(cols).fill(0);
  let largest = 0;
  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < cols; col++) {
      const lo = [255, 255, 255];
      const hi = [0, 0, 0];
      for (let y = row * cell; y < (row + 1) * cell; y += 3) {
        for (let x = col * cell; x < (col + 1) * cell; x += 3) {
          for (let k = 0; k < 3; k++) {
            const v = page.data[(y * page.width + x) * 4 + k];
            if (v < lo[k]) lo[k] = v;
            if (v > hi[k]) hi[k] = v;
          }
        }
      }
      const flat = hi.every((v, k) => v - lo[k] < 14);
      run[col] = flat ? run[col] + 1 : 0;
      if (flat) {
        const key = hi.map((v) => Math.round(v / 24)).join();
        grounds.set(key, (grounds.get(key) ?? 0) + 1);
      }
    }
    for (let from = 0; from < cols; from++) {
      let tall = Infinity;
      for (let to = from; to < cols && run[to]; to++) {
        tall = Math.min(tall, run[to]);
        largest = Math.max(largest, tall * (to - from + 1));
      }
    }
  }
  const [ground, cells] = [...grounds].sort((a, b) => b[1] - a[1])[0] ?? ['', 0];
  const dominantGround = cells / Math.max(1, cols * rows);
  return { lost, empty: largest / (cols * rows), dominantGround, ground: cells > cols * rows * 0.15 ? ground : '' };
};

const inspectLandingHygiene = (page) =>
  page.evaluate(() => {
    const isShown = (el) => {
      const r = el.getBoundingClientRect();
      if (r.width <= 1 || r.height <= 1) return false;
      const cs = getComputedStyle(el);
      if (cs.display === 'none' || cs.visibility === 'hidden') return false;
      let op = 1;
      for (let cur = el; cur && cur.nodeType === 1; cur = cur.parentElement) {
        const v = parseFloat(getComputedStyle(cur).opacity);
        if (!Number.isNaN(v)) op *= v;
      }
      return op >= 0.25;
    };

    // 1. Landing navbar search chrome (keep search scoped to docs/app unless landing IS search)
    const navSearch = [];
    for (const bar of document.querySelectorAll('header, nav')) {
      const br = bar.getBoundingClientRect();
      if (br.top > 140 || !isShown(bar)) continue;
      for (const el of bar.querySelectorAll('input, [role="search"], button, a')) {
        if (!isShown(el)) continue;
        const label = [
          el.getAttribute('type') === 'search' ? 'search' : '',
          el.getAttribute('role') === 'search' ? 'search' : '',
          el.getAttribute('aria-label') || '',
          el.getAttribute('placeholder') || '',
          (el.textContent || '').trim(),
        ].join(' ');
        if (/\b(?:search|cari)\b|⌘\s*k|ctrl\s*\+\s*k/i.test(label)) {
          navSearch.push((el.getAttribute('aria-label') || el.getAttribute('placeholder') || el.textContent || 'search').trim().replace(/\s+/g, ' ').slice(0, 28));
        }
      }
    }

    // 2. Duplicate visible slogans/phrases (>= 18 chars) inside the opening viewport
    const phraseMap = new Map();
    for (const el of document.querySelectorAll('h1, h2, h3, h4, p, span, div, li, blockquote')) {
      if (!isShown(el)) continue;
      if (el.closest('header, nav, footer, script, style, svg, [aria-hidden="true"], [hidden], [inert], .sr-only')) continue;
      const r = el.getBoundingClientRect();
      if (r.bottom <= 0 || r.top >= innerHeight) continue;
      const txt = (el.innerText || '').trim().replace(/\s+/g, ' ');
      if (txt.length < 18 || txt.length > 140) continue;
      if ([...el.children].some((c) => (c.innerText || '').trim().replace(/\s+/g, ' ') === txt)) continue;
      const key = txt.toLowerCase();
      const list = phraseMap.get(key) || [];
      list.push(txt);
      phraseMap.set(key, list);
    }
    const dupPhrases = [...phraseMap.values()].filter((list) => list.length >= 2).map((list) => `"${list[0].slice(0, 44)}" (${list.length}x)`);

    // 3. Overlapping hero marks/images stacked at scrollY = 0 (excluding full-bleed backdrops >= 55% viewport)
    const visuals = [...document.querySelectorAll('img, svg')].filter((el) => {
      if (!isShown(el) || el.closest('header, nav, footer')) return false;
      const r = el.getBoundingClientRect();
      if (r.bottom <= 0 || r.top >= innerHeight) return false;
      if (Math.min(r.width, r.height) < 40) return false;
      if (r.width * r.height >= innerWidth * innerHeight * 0.55) return false;
      return true;
    });
    const overlaps = [];
    for (let i = 0; i < visuals.length; i++) {
      const a = visuals[i];
      const ra = a.getBoundingClientRect();
      const areaA = ra.width * ra.height;
      for (let j = i + 1; j < visuals.length; j++) {
        const b = visuals[j];
        if (a.contains(b) || b.contains(a)) continue;
        const rb = b.getBoundingClientRect();
        const ix = Math.max(0, Math.min(ra.right, rb.right) - Math.max(ra.left, rb.left));
        const iy = Math.max(0, Math.min(ra.bottom, rb.bottom) - Math.max(ra.top, rb.top));
        const inter = ix * iy;
        const smaller = Math.min(areaA, rb.width * rb.height);
        if (smaller > 0 && inter / smaller >= 0.6) {
          overlaps.push(`${a.tagName.toLowerCase()} over ${b.tagName.toLowerCase()}`);
        }
      }
    }
    return { navSearch: [...new Set(navSearch)], dupPhrases, overlaps };
  });

const inspectScrollStop = (page, isBottom) =>
  page.evaluate(({ bottom }) => {
    const colorCtx = Object.assign(document.createElement('canvas'), { width: 1, height: 1 }).getContext('2d', { willReadFrequently: true });
    const alphaOf = (bg) => {
      if (!bg || bg === 'transparent') return 0;
      const m = bg.match(/rgba?\(\s*[\d.]+[,\s]+[\d.]+[,\s]+[\d.]+(?:[\s,/]+([\d.]+))?\s*\)/i);
      if (m) return m[1] === undefined ? 1 : parseFloat(m[1]);
      if (colorCtx) {
        colorCtx.clearRect(0, 0, 1, 1);
        colorCtx.fillStyle = 'rgba(0,0,0,0)';
        colorCtx.fillStyle = bg;
        colorCtx.fillRect(0, 0, 1, 1);
        return colorCtx.getImageData(0, 0, 1, 1).data[3] / 255;
      }
      return 0;
    };
    const effOpacity = (el) => {
      let op = 1;
      for (let cur = el; cur && cur.nodeType === 1; cur = cur.parentElement) {
        const v = parseFloat(getComputedStyle(cur).opacity);
        if (!Number.isNaN(v)) op *= v;
      }
      return op;
    };
    const isShown = (el) => {
      const r = el.getBoundingClientRect();
      if (r.width <= 1 || r.height <= 1) return false;
      const cs = getComputedStyle(el);
      return cs.display !== 'none' && cs.visibility !== 'hidden';
    };

    // 1. Translucent overlapping front card/panel bleeding sibling cards underneath
    const translucent = [];
    const cards = [...document.querySelectorAll('article, section, [class*="card"], [class*="folder"], [class*="panel"], div')].filter((el) => {
      if (!isShown(el) || el.closest('header, nav, dialog, [role="dialog"], [role="tooltip"], [role="status"], [aria-hidden="true"]')) return false;
      const r = el.getBoundingClientRect();
      if (r.width < 200 || r.height < 120 || r.bottom <= 0 || r.top >= innerHeight) return false;
      if (r.width * r.height >= innerWidth * innerHeight * 0.92) return false;
      const cs = getComputedStyle(el);
      const hasOpaquePaint = alphaOf(cs.backgroundColor) >= 0.7 || (cs.backgroundImage && cs.backgroundImage !== 'none');
      if (!hasOpaquePaint) return false;
      return (el.innerText || '').trim().length >= 16;
    });
    for (const el of cards) {
      const op = effOpacity(el);
      if (op >= 0.98 || op <= 0.12) continue;
      if (el.getAnimations?.().some((a) => a.playState === 'running')) continue;
      const ra = el.getBoundingClientRect();
      const areaA = ra.width * ra.height;
      const hasUnderneath = cards.some((other) => {
        if (other === el || el.contains(other) || other.contains(el)) return false;
        const rb = other.getBoundingClientRect();
        const x1 = Math.max(ra.left, rb.left);
        const y1 = Math.max(ra.top, rb.top);
        const x2 = Math.min(ra.right, rb.right);
        const y2 = Math.min(ra.bottom, rb.bottom);
        const ix = Math.max(0, x2 - x1);
        const iy = Math.max(0, y2 - y1);
        const inter = ix * iy;
        const smaller = Math.min(areaA, rb.width * rb.height);
        if (smaller <= 0 || inter / smaller < 0.25) return false;
        const cx = Math.min(innerWidth - 1, Math.max(1, (x1 + x2) / 2));
        const cy = Math.min(innerHeight - 1, Math.max(1, (y1 + y2) / 2));
        const stack = document.elementsFromPoint(cx, cy);
        const idxEl = stack.findIndex((n) => n === el || el.contains(n));
        const idxOther = stack.findIndex((n) => n === other || other.contains(n));
        return idxEl !== -1 && idxOther !== -1 && idxEl < idxOther;
      });
      if (hasUnderneath) {
        const title = (el.querySelector('h1,h2,h3,h4')?.innerText || el.innerText || '').trim().replace(/\s+/g, ' ').slice(0, 28);
        translucent.push(`"${title}" (opacity ${op.toFixed(2)})`);
      }
    }

    // 2. Visible text sliced across viewport left/right edge inside overflow:hidden/clip (measured via Range rects)
    const offscreen = [];
    const hasScrollXAncestor = (el) => {
      for (let cur = el.parentElement; cur && cur !== document.documentElement; cur = cur.parentElement) {
        const ox = getComputedStyle(cur).overflowX;
        if ((ox === 'auto' || ox === 'scroll') && cur.scrollWidth > cur.clientWidth + 4) return true;
      }
      return false;
    };
    const hasClipXAncestor = (el) => {
      for (let cur = el.parentElement; cur && cur.nodeType === 1; cur = cur.parentElement) {
        const ox = getComputedStyle(cur).overflowX;
        if (ox === 'hidden' || ox === 'clip') return true;
      }
      return false;
    };
    const isAnimatedStrip = (el) => {
      if (el.closest('[class*="marquee" i], [class*="ticker" i], [data-marquee]')) return true;
      for (let cur = el; cur && cur.nodeType === 1; cur = cur.parentElement) {
        if (cur.getAnimations?.().some((a) => a.playState === 'running')) return true;
      }
      return false;
    };
    for (const el of document.querySelectorAll('h1,h2,h3,h4,p,button,a,span,li,div')) {
      if (!isShown(el) || el.closest('script, style, svg, [aria-hidden="true"], [hidden], [inert], .sr-only')) continue;
      if (effOpacity(el) < 0.25) continue;
      const textNodes = [...el.childNodes].filter((n) => n.nodeType === 3 && (n.textContent || '').trim().length >= 3);
      if (!textNodes.length) continue;
      if (hasScrollXAncestor(el) || isAnimatedStrip(el) || !hasClipXAncestor(el)) continue;
      for (const tn of textNodes) {
        const range = document.createRange();
        range.selectNodeContents(tn);
        const hitRect = [...range.getClientRects()].find((r) => {
          if (r.width < 6 || r.height < 8 || r.bottom <= 12 || r.top >= innerHeight - 12) return false;
          return (r.left < -8 && r.right > 16) || (r.right > innerWidth + 8 && r.left < innerWidth - 16);
        });
        if (hitRect) {
          const txt = (tn.textContent || '').trim().replace(/\s+/g, ' ');
          offscreen.push(`"${txt.slice(0, 26)}" (${Math.round(hitRect.left)}..${Math.round(hitRect.right)}px)`);
          break;
        }
      }
    }

    // 3. Advisory: content images / UI screenshots heavily cropped by object-fit: cover (skip full-bleed hero/banner photos)
    const cropped = [];
    for (const img of document.querySelectorAll('img')) {
      if (!isShown(img) || img.closest('[aria-hidden="true"], header, nav')) continue;
      if (!(img.getAttribute('alt') || '').trim()) continue;
      if (effOpacity(img) < 0.3 || img.naturalWidth < 400 || img.naturalHeight < 250) continue;
      const r = img.getBoundingClientRect();
      if (r.bottom <= 0 || r.top >= innerHeight || Math.max(r.width, r.height) < 180) continue;
      if (r.width * r.height >= innerWidth * innerHeight * 0.55 || r.width >= innerWidth * 0.92) continue;
      if (getComputedStyle(img).objectFit !== 'cover') continue;
      const natRatio = img.naturalWidth / img.naturalHeight;
      const renRatio = r.width / Math.max(1, r.height);
      const distortion = Math.max(natRatio / renRatio, renRatio / natRatio);
      if (distortion >= 1.32) {
        cropped.push(`"${img.alt.slice(0, 26)}" (${img.naturalWidth}x${img.naturalHeight} in ${Math.round(r.width)}x${Math.round(r.height)}, ${distortion.toFixed(2)}x aspect crop)`);
      }
    }

    // 4. Bottom-of-page clipped or unfinished reveal animations (matrix, matrix3d, CSS translate/scale, stuck faded)
    const bottomClipped = [];
    if (bottom) {
      const footScope = [...document.querySelectorAll('footer, main > section:last-of-type')];
      const seenBottom = new Set();
      const scaleFromTransform = (tr) => {
        if (!tr || tr === 'none') return [1, 1];
        const m2 = tr.match(/^matrix\(([^)]+)\)$/);
        if (m2) {
          const [a, b, c, d] = m2[1].split(',').map((v) => parseFloat(v.trim()));
          return [Math.hypot(a, b), Math.hypot(c, d)];
        }
        const m3 = tr.match(/^matrix3d\(([^)]+)\)$/);
        if (m3) {
          const v = m3[1].split(',').map((n) => parseFloat(n.trim()));
          return [Math.hypot(v[0], v[1], v[2]), Math.hypot(v[4], v[5], v[6])];
        }
        return [1, 1];
      };
      for (const root of footScope) {
        if (!isShown(root)) continue;
        const rootR = root.getBoundingClientRect();
        if (rootR.bottom <= 0 || rootR.top >= innerHeight) continue;
        for (const el of root.querySelectorAll('h1, h2, h3, h4, p, span, a, button')) {
          if (!isShown(el) || el.closest('script, style, svg, [hidden], [inert], .sr-only')) continue;
          const own = [...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent || '').join(' ').trim();
          if (!own) continue;
          const r = el.getBoundingClientRect();
          if (r.width < 4 || r.height < 10) continue;
          const cs = getComputedStyle(el);
          const tr = cs.transform;
          const cssTranslate = cs.translate && cs.translate !== 'none' ? cs.translate : '';
          const cssScale = cs.scale && cs.scale !== 'none' ? cs.scale : '';
          const hasTransform = Boolean((tr && tr !== 'none') || cssTranslate || cssScale);
          const op = effOpacity(el);
          let clipParent = null;
          for (let cur = el.parentElement; cur && cur !== document.body; cur = cur.parentElement) {
            const pcs = getComputedStyle(cur);
            if (pcs.overflowY === 'hidden' || pcs.overflowY === 'clip' || pcs.overflow === 'hidden' || pcs.overflow === 'clip') {
              clipParent = cur;
              break;
            }
          }
          let clippedByTransform = false;
          if (hasTransform) {
            if (clipParent) {
              const pr = clipParent.getBoundingClientRect();
              const visH = Math.max(0, Math.min(r.bottom, pr.bottom) - Math.max(r.top, pr.top));
              const visW = Math.max(0, Math.min(r.right, pr.right) - Math.max(r.left, pr.left));
              if (visH < r.height * 0.72 || visW < r.width * 0.72) clippedByTransform = true;
            }
            const [sx, sy] = scaleFromTransform(tr);
            let scaleBad = (Number.isFinite(sx) && (sx < 0.85 || sx > 1.15)) || (Number.isFinite(sy) && (sy < 0.85 || sy > 1.15));
            if (cssScale) {
              const parts = cssScale.split(/\s+/).map((v) => Math.abs(parseFloat(v)));
              if (parts.some((n) => Number.isFinite(n) && (n < 0.85 || n > 1.15))) scaleBad = true;
            }
            if (scaleBad && r.top >= -10 && r.bottom <= innerHeight + 10) clippedByTransform = true;
          }
          const isDisabled = el.matches?.(':disabled, [aria-disabled="true"]') || Boolean(el.closest(':disabled, [aria-disabled="true"]'));
          const stuckFaded = !isDisabled && op < 0.45 && r.top >= 0 && r.bottom <= innerHeight && !el.closest('[aria-hidden="true"]');
          if (clippedByTransform || stuckFaded) {
            const parentTxt = (el.parentElement?.innerText || own).trim().replace(/\s+/g, ' ').slice(0, 24);
            if (!seenBottom.has(parentTxt)) {
              seenBottom.add(parentTxt);
              const detail = clippedByTransform ? `${tr !== 'none' ? `transform ${tr}` : `translate ${cssTranslate || cssScale}`}` : `opacity ${op.toFixed(2)}`;
              bottomClipped.push(`"${parentTxt}" (${detail})`);
            }
          }
        }
      }
    }

    return {
      translucent: [...new Set(translucent)].slice(0, 3),
      offscreen: [...new Set(offscreen)].slice(0, 3),
      cropped: [...new Set(cropped)].slice(0, 4),
      bottomClipped: bottomClipped.slice(0, 3),
    };
  }, { bottom: isBottom });

async function checkReading() {
  const blank = await (await browser.newContext()).newPage();
  try {
    await Promise.all([[1440, 900], [390, 844]].map(async ([width, height]) => {
      const page = await open({ viewport: { width, height } });
      try {
        // Check initial-load landing hygiene before walk() mutates one-shot reveals.
        if (landing && width === 1440) {
          const finding = await inspectLandingHygiene(page);
          if (finding.navSearch.length) {
            reviews.push({ id: 'landing-navbar-search', detail: `landing header includes search chrome (${finding.navSearch.slice(0, 3).join(', ')}) — keep search scoped to docs or app routes unless search is the landing page primary task` });
          }
          if (finding.dupPhrases.length) {
            reviews.push({ id: 'duplicate-hero-copy', detail: `opening viewport repeats the same visible copy: ${finding.dupPhrases.slice(0, 3).join(', ')}` });
          }
          if (finding.overlaps.length) {
            reviews.push({ id: 'overlapping-hero-visuals', detail: `${finding.overlaps.length} hero visual pair(s) overlap >=60% at initial load (${finding.overlaps.slice(0, 3).join(', ')}). Hide scroll-stage layers until scroll starts.` });
          }
        }
        await walk(page);
        const end = await page.evaluate(() => Math.max(0, document.documentElement.scrollHeight - innerHeight));
        const step = Math.max(height * 0.4, end / 24);
        const seen = new Map();
        const stops = [];
        let pictured = !landing;
        const translucentHits = [];
        const clippedHits = [];
        const croppedReviews = [];
        const bottomHits = [];
        const geoMarks = new Set(end > 200 ? [0, 25, 50, 75, 100] : [0]);
        const checkedMarks = new Set();

        for (let y = 0; ; y = Math.min(end, y + step)) {
          await page.evaluate((top) => scrollTo(0, top), y);
          const isBottom = y >= end;
          await page.waitForTimeout(isBottom ? 450 : 160);
          const at = Math.round((100 * y) / Math.max(1, end));
          const full = landing ? (await page.screenshot()).toString('base64') : null;
          const texts = await readableText(page);
          pictured ||= await showsPicture(page);
          const style = await page.addStyleTag({ content: HIDE_TEXT });
          const bare = (await page.screenshot()).toString('base64');
          await style.evaluate((node) => node.remove());
          const { lost, empty, dominantGround, ground } = await blank.evaluate(readPixels, { bare, full, texts });
          for (const words of new Set(texts.map((t) => t.words))) {
            const [bad, all] = seen.get(words) ?? [0, 0];
            seen.set(words, [bad + lost.includes(words), all + 1]);
          }
          stops.push({ at, y, empty, dominantGround, ground });

          const nearestMark = [...geoMarks].find((m) => !checkedMarks.has(m) && (at >= m || (m === 100 && isBottom)));
          if (nearestMark !== undefined || isBottom) {
            if (nearestMark !== undefined) checkedMarks.add(nearestMark);
            const snap = await inspectScrollStop(page, isBottom);
            for (const t of snap.translucent) translucentHits.push(`${width}px @${at}%: ${t}`);
            for (const o of snap.offscreen) clippedHits.push(`${width}px @${at}%: ${o}`);
            for (const c of snap.cropped) croppedReviews.push(`${width}px @${at}%: ${c}`);
            for (const b of snap.bottomClipped) bottomHits.push(`${width}px @100%: ${b}`);
          }
          if (isBottom) break;
        }
        // Art may pass behind a line for a moment while scrolling, as long as the line is clear at another stop.
        const covered = [...seen].filter(([, [bad, all]]) => bad >= Math.min(2, all)).map(([words]) => words);
        const small = covered.filter((words) => words[0] !== '*');
        const large = covered.filter((words) => words[0] === '*').map((words) => words.slice(1));
        if (small.length) report('text-over-art', `${width}px: too little contrast with what is painted behind it: ${small.slice(0, 4).join(' | ')}`);
        if (large.length) reviews.push({ id: 'text-over-art', detail: `${width}px: an object crosses these large words. Check they still read: ${large.slice(0, 4).join(' | ')}` });
        if (!pictured) reviews.push({ id: 'no-picture', detail: `${width}px: type and boxes only. Show the product, the place or the people.` });
        if (translucentHits.length) {
          report('translucent-overlap', `${[...new Set(translucentHits)].slice(0, 3).join('; ')} — overlapping card/panel becomes translucent while scrolled so cards underneath bleed through. Use filter: brightness() or a solid shade instead of reducing opacity.`);
        }
        if (clippedHits.length) {
          report('offscreen-clipped-element', `${[...new Set(clippedHits)].slice(0, 3).join('; ')} — visible text/UI is sliced across the viewport edge inside overflow:hidden.`);
        }
        if (croppedReviews.length) {
          reviews.push({ id: 'cropped-media-aspect', detail: `${[...new Set(croppedReviews)].slice(0, 3).join('; ')} — check whether object-fit:cover crops important UI or subject details.` });
        }
        if (bottomHits.length) {
          report('bottom-clipped-reveal', `${[...new Set(bottomHits)].slice(0, 3).join('; ')} — closing/footer element stays clipped or unfinished at 100% scroll.`);
        }
        if (landing) {
          const bare = stops.filter((s) => s.empty > 1 / 3);
          if (bare.length) reviews.push({ id: 'empty-area', detail: `${width}px: one blank area fills ${Math.round(100 * Math.max(...bare.map((s) => s.empty)))}% of the window at ${bare.map((s) => s.at + '%').slice(0, 6).join(', ')} of the page. Use the space or shorten the section.` });
          else if (width <= 480 && stops[0]?.dominantGround > 0.65) {
            reviews.push({ id: 'empty-area', detail: `${width}px: dominant blank ground fills ${Math.round(100 * stops[0].dominantGround)}% of the opening mobile screen. Tighten vertical padding or hero framing.` });
          }
          let from = 0;
          for (let i = 1; i <= stops.length; i++) {
            if (i < stops.length && stops[i].ground === stops[from].ground) continue;
            const screens = (stops[i - 1].y - stops[from].y) / height + 1;
            if (stops[from].ground && screens >= 4 && screens * height > (end + height) * 0.5) {
              reviews.push({ id: 'one-ground', detail: `${width}px: the same ground for ${screens.toFixed(1)} screens in a row, from ${stops[from].at}% to ${stops[i - 1].at}%. Give a chapter its own ground.` });
            }
            from = i;
          }
        }
      } finally {
        await page.context().close().catch(() => {});
      }
    }));
  } finally {
    await blank.context().close().catch(() => {});
  }
}

async function checkReducedMotion() {
  const page = await open({ reducedMotion: 'reduce' });
  try {
    await walk(page);
    await page.waitForTimeout(IDLE_MS);
    const rate = await framesPerSecond(page);
    const loops = await endlessAnimations(page);
    if (rate > 5 || loops.length) report('moves-with-reduced-motion', `still ${rate} frames per second while idle ${loops.join(', ')}`.trim());
  } finally {
    await page.context().close().catch(() => {});
  }
}

async function checkOwnMotion() {
  const movesAlone = async (part) => {
    const page = await open();
    try {
      const scrollable = await page.evaluate(() => document.documentElement.scrollHeight > innerHeight + 2);
      if (part && !scrollable) return false;
      await scrollTo(page, part);
      await page.waitForTimeout(IDLE_MS);
      const moving = (await framesPerSecond(page, 500)) > 20 || (await endlessAnimations(page)).length > 0;
      const canStop = await page.evaluate(() =>
        [...document.querySelectorAll('button,[role=button],[role=switch],input[type=checkbox]')].some(
          (el) => el.matches('[data-motion-toggle]') || /\b(pause|stop|jeda|hentikan)\b/i.test(`${el.getAttribute('aria-label') ?? ''} ${el.textContent} ${el.title}`),
        ),
      );
      return moving && !canStop;
    } finally {
      await page.context().close().catch(() => {});
    }
  };
  const parts = [0, 0.33, 0.66];
  const found = (await Promise.all(parts.map(movesAlone))).indexOf(true);
  if (found >= 0) {
    report('no-pause-control', `something moves by itself for over 5 s at ${Math.round(parts[found] * 100)}% of the page. Stop it, or mark its button data-motion-toggle`);
  }
}

async function checkResize() {
  const page = await open();
  try {
    await page.waitForTimeout(3000);
    const before = await framesPerSecond(page);
    for (const width of [1300, 1200, 1100, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      await page.waitForTimeout(150);
    }
    await page.waitForTimeout(1200);
    const after = await framesPerSecond(page);
    if (after > before * 1.4 + 8) report('resize-adds-loops', `${before} frames per second before, ${after} after four resizes. Cancel the pending frame first`);

    // Desktop -> mobile live resize (matches DevTools Device Mode / browser window shrink without reload)
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(450);
    const reflow = await page.evaluate(() => {
      const sideways = Math.round(document.documentElement.scrollWidth - innerWidth);
      const stalePins = [...document.querySelectorAll('.pin-spacer')]
        .filter((el) => {
          const r = el.getBoundingClientRect();
          const inlineW = parseFloat(el.style.width) || 0;
          return r.width > innerWidth + 2 || inlineW > innerWidth + 2;
        })
        .length;
      return { sideways, stalePins };
    });
    if (reflow.sideways > 2 || reflow.stalePins > 0) {
      const parts = [];
      if (reflow.sideways > 2) parts.push(`${reflow.sideways}px sideways overflow`);
      if (reflow.stalePins > 0) parts.push(`${reflow.stalePins} wide desktop .pin-spacer(s)`);
      report('responsive-reflow-break', `1440px -> 390px live resize left ${parts.join(' and ')} (check responsive/scroll-pin resize cleanup)`);
    }
  } finally {
    await page.context().close().catch(() => {});
  }
}

try {
  await Promise.all([auditThemes(), checkWidths(), checkReading(), checkScrollResponse(), checkPress(), checkReducedMotion(), checkOwnMotion()]);
  await checkResize(); // alone, because it compares frame rates
} finally {
  await browser.close().catch(() => {});
}
for (const message of loadErrors) report('page-error', message.slice(0, 200));

const verdict = problems.length ? 'FAIL' : reviews.length ? 'UNVERIFIED' : 'PASS';
if (process.argv.includes('--json')) {
  console.log(JSON.stringify({ target, verdict, pass: verdict === 'PASS', problems, reviews }, null, 2));
} else {
  for (const p of problems) console.log(`FAIL ${p.id}: ${p.detail}`);
  for (const r of reviews) console.log(`REVIEW ${r.id}: ${r.detail}`);
  console.log(`${verdict}. ${problems.length} problem(s), ${reviews.length} review(s). Inspect the page and test its flows.`);
}
process.exit(problems.length ? 1 : 0);
