#!/usr/bin/env node
import { existsSync, mkdirSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { withBrowser } from './playwright-env.mjs';

export { withBrowser };

const usage = `node ref-capture.mjs --urls URL ... --files PATH ... --out DIR
Supply one to five HTTP(S) URLs (--urls) or existing local HTML files (--files) in input order.
Writes numbered desktop/mobile PNGs and ref-metrics.json to a private directory.`;

export const sizes = {
  desktop: { viewport: { width: 1440, height: 900 } },
  mobile: { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true },
};

export async function runCli(moduleUrl, help, main) {
  if (!process.argv[1] || pathToFileURL(realpathSync(process.argv[1])).href !== moduleUrl) return;
  const args = process.argv.slice(2);
  if (args.includes('--help') || args.includes('-h')) return console.log(help);
  try {
    await main(args);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 2;
  }
}

export function parseHttpUrl(input) {
  let parsed;
  try {
    parsed = new URL(input);
  } catch {
    throw new Error(`Invalid URL for --urls: ${input}. Expected an http:// or https:// URL.`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`Unsupported URL scheme for --urls (${parsed.protocol}): ${input}. Only http: and https: URLs are allowed.`);
  }
  return parsed;
}

export function parseLocalFile(input) {
  if (/^[a-z][a-z0-9+.-]+:/i.test(input)) {
    throw new Error(`Invalid path for --files: ${input}. Expected an existing local file path, not a URL scheme.`);
  }
  const abs = resolve(input);
  if (!existsSync(abs) || !statSync(abs).isFile()) {
    throw new Error(`Invalid path for --files: ${input} is not an existing file.`);
  }
  return pathToFileURL(abs);
}

export function parseTargetUrl(input) {
  if (input instanceof URL) {
    if (!['http:', 'https:', 'file:'].includes(input.protocol)) {
      throw new Error(`Unsupported URL scheme (${input.protocol}). Only http:, https:, or existing local files are allowed.`);
    }
    return input;
  }
  if (/^https?:/i.test(input)) return parseHttpUrl(input);
  if (/^file:/i.test(input)) {
    let parsed;
    let localPath;
    try {
      parsed = new URL(input);
      const clean = new URL(parsed.href);
      clean.search = '';
      clean.hash = '';
      localPath = fileURLToPath(clean);
    } catch {
      throw new Error(`Invalid file URL: ${input}`);
    }
    if (!existsSync(localPath) || !statSync(localPath).isFile()) {
      throw new Error(`${input} is not an existing file.`);
    }
    return parsed;
  }
  return parseLocalFile(input);
}

export async function visit(browser, input, options, work) {
  const url = parseTargetUrl(input);
  const context = await browser.newContext(options);
  try {
    const page = await context.newPage();
    page.setDefaultTimeout(15000);
    const response = await page.goto(url.href, { waitUntil: 'load', timeout: 45000 });
    if (response && !response.ok()) throw new Error(`Navigation failed (HTTP ${response.status()})`);
    return await work(page);
  } finally {
    await context.close();
  }
}

export async function scrollToFraction(page, fraction) {
  await page.evaluate(value => {
    const range = document.scrollingElement.scrollHeight - innerHeight;
    window.scrollTo({ top: Math.max(0, range) * value, behavior: 'instant' });
  }, fraction);
}

export async function hoverTarget(page) {
  for (const selector of ['[data-cta], .cta, .primary', 'main button, main a[href]', 'button, [role=button], a[href], .card']) {
    const target = page.locator(selector).filter({ visible: true }).first();
    if (await target.count()) return target;
  }
  return null;
}

// Only computed values leave the page. Avoid text, element IDs and asset URLs.
function measure() {
  function type(el) {
    if (!el) return null;
    const s = getComputedStyle(el);
    return {
      size: parseFloat(s.fontSize), family: s.fontFamily, weight: s.fontWeight,
      lineHeight: s.lineHeight, tracking: s.letterSpacing, width: el.getBoundingClientRect().width,
    };
  }
  function ground(el) {
    for (; el; el = el.parentElement) {
      const s = getComputedStyle(el);
      if (s.backgroundImage !== 'none') return 'image';
      const rgba = s.backgroundColor.match(/^rgba?\((.*)\)$/);
      if (!rgba) return 'unknown';
      const [r, g, b, a = 1] = rgba[1].split(',').map(Number);
      if (a === 0) continue;
      if (a < 1) return 'mixed';
      return (0.2126 * r + 0.7152 * g + 0.0722 * b) < 128 ? 'dark' : 'light';
    }
    return 'light';
  }
  const body = type(document.body);
  const h1 = type(document.querySelector('h1'));
  const h2 = type(document.querySelector('h2'));
  const sections = [...document.querySelectorAll('body, header, main, section, article, footer, [role=main], .section, .hero, .panel, .grid')];
  const spacing = sections.map(el => {
    const s = getComputedStyle(el);
    return { tag: el.localName, padding: s.padding, gap: s.gap, maxWidth: s.maxWidth, width: el.clientWidth };
  });
  const motion = new Set();
  for (const el of document.querySelectorAll('*')) {
    const s = getComputedStyle(el);
    for (const kind of ['transition', 'animation']) {
      const duration = s[kind + 'Duration'];
      if (duration.split(',').some(value => parseFloat(value) > 0)) {
        motion.add(JSON.stringify({ kind, duration, delay: s[kind + 'Delay'], easing: s[kind + 'TimingFunction'] }));
      }
    }
  }
  return {
    type: { h1, h2, body, displayToBody: h1 && body.size ? h1.size / body.size : null,
      headingWidthRatio: h1 ? h1.width / innerWidth : null },
    spacing, polarity: sections.map(ground), motion: [...motion].map(item => JSON.parse(item)),
    viewportHeights: document.scrollingElement.scrollHeight / innerHeight,
  };
}

async function hoverDelta(page) {
  const target = await hoverTarget(page);
  if (!target) return null;
  const properties = ['transform', 'translate', 'scale', 'rotate', 'opacity', 'color', 'backgroundColor',
    'borderColor', 'boxShadow', 'clipPath', 'visibility', 'filter', 'textDecorationLine'];
  const read = () => target.evaluate((el, keys) => {
    const style = getComputedStyle(el);
    return keys.map(key => style[key]);
  }, properties);
  const before = await read();
  try {
    await target.hover({ timeout: 2500 });
  } catch {
    return null;
  }
  await page.waitForTimeout(250);
  const after = await read();
  return properties.filter((_, i) => before[i] !== after[i]);
}

async function scrollDeltas(page) {
  // Compare styles rather than viewport coordinates, which change even on a static page.
  const snapshot = () => page.evaluate(() => [...document.querySelectorAll('body *')].slice(0, 3000).map(el => {
    const s = getComputedStyle(el);
    return [s.transform, s.translate, s.scale, s.rotate, s.opacity, s.visibility, s.clipPath, s.backgroundColor].join('|');
  }));
  const initial = await snapshot();
  const samples = [];
  for (const fraction of [0.4, 0.8]) {
    await scrollToFraction(page, fraction);
    await page.waitForTimeout(300);
    const current = await snapshot();
    samples.push({ fraction, y: await page.evaluate(() => scrollY),
      changed: current.filter((value, i) => value !== initial[i]).length });
  }
  return samples;
}

async function capture(browser, input, index, out) {
  const result = { index };
  for (const [name, options] of Object.entries(sizes)) {
    result[name] = await visit(browser, input, options, async page => {
      await page.evaluate(() => document.fonts.ready);
      await page.waitForTimeout(1000);
      const screenshot = `ref-${index}-${name}.png`;
      await page.screenshot({ path: join(out, screenshot) });
      const metrics = await page.evaluate(measure);
      const scrollDelta = await scrollDeltas(page);
      await scrollToFraction(page, 0);
      await page.waitForTimeout(300);
      return { viewport: options.viewport, screenshot, ...metrics, scrollDelta, hoverDelta: await hoverDelta(page) };
    });
  }
  const desktop = result.desktop.type.h1?.size;
  const mobile = result.mobile.type.h1?.size;
  result.mobileToDesktop = mobile && desktop ? mobile / desktop : null;
  return result;
}

await runCli(import.meta.url, usage, async args => {
  let out;
  let mode = null;
  const inputs = [];
  while (args.length) {
    const arg = args.shift();
    if (arg === '--out') {
      if (out || !args.length || args[0].startsWith('--')) throw new Error(usage);
      out = args.shift();
      mode = null;
    } else if (arg === '--urls' || arg === '--files') {
      if (!args.length || args[0].startsWith('--')) throw new Error(usage);
      mode = arg;
    } else if (arg.startsWith('--')) throw new Error(usage);
    else if (!mode) throw new Error(usage);
    else inputs.push(mode === '--urls' ? parseHttpUrl(arg) : parseLocalFile(arg));
  }
  if (!out || inputs.length < 1 || inputs.length > 5) throw new Error(usage);
  mkdirSync(out, { recursive: true, mode: 0o700 });
  await withBrowser(async browser => {
    const references = [];
    for (const [i, input] of inputs.entries()) references.push(await capture(browser, input, i + 1, out));
    writeFileSync(join(out, 'ref-metrics.json'), JSON.stringify({ references }, null, 2) + '\n');
  });
});
