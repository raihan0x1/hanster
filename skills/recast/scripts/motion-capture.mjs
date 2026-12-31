#!/usr/bin/env node
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { hoverTarget, parseTargetUrl, runCli, scrollToFraction, sizes, visit } from './ref-capture.mjs';
import { withBrowser } from './playwright-env.mjs';
import { renderSheet } from './compare-sheet.mjs';

const usage = `node motion-capture.mjs --url URL_OR_FILE --out DIR [--interact SELECTOR]
Writes desktop, mobile and reduced-motion frames, filmstrips and motion-report.json.
Use --interact only for a safe action. It clicks once per context.
Exit 1 for detected reduced-motion problems, 2 for incomplete capture.`;

function inspectFrame() {
  const visible = el => el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true });
  const count = selector => [...document.querySelectorAll(selector)].filter(visible).length;
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const parseMs = value => {
    const trimmed = value.trim();
    const num = parseFloat(trimmed);
    if (!Number.isFinite(num)) return 0;
    return trimmed.endsWith('ms') ? num : num * 1000;
  };
  let longTransitions = 0;
  if (reduced) {
    for (const el of document.querySelectorAll('*')) {
      const style = getComputedStyle(el);
      const props = style.transitionProperty.split(',').map(p => p.trim());
      const durs = style.transitionDuration.split(',');
      if (props.some((prop, i) => prop !== 'none' && parseMs(durs[i % durs.length]) > 100)) {
        longTransitions++;
      }
    }
  }
  const animations = document.getAnimations()
    .filter(a => a.playState === 'running' && a.effect)
    .map(a => {
      const { duration, iterations, delay } = a.effect.getComputedTiming();
      return {
        duration: typeof duration === 'number' && Number.isFinite(duration) ? duration : String(duration),
        iterations: iterations === Infinity ? 'infinite' : iterations,
        delay: typeof delay === 'number' && Number.isFinite(delay) ? delay : String(delay),
        ...(a.timeline && a.timeline !== document.timeline ? { timeline: a.timeline.constructor?.name || 'non-document' } : {}),
      };
    });
  return {
    elapsed: Math.round(performance.now() - performance.getEntriesByType('navigation')[0].loadEventEnd),
    scrollY, animations, reduced, longTransitions,
    visible: { headings: count('h1,h2,h3'), controls: count('button,input,select,a[href],[role=button]'),
      content: count('main,article,section,p,[data-reveal]') },
    hiddenReveals: [...document.querySelectorAll('[data-reveal]')].filter(el => !visible(el)).length,
  };
}

async function record(page, name, out, interact) {
  const frames = [];
  async function frame(label) {
    const file = `${name}-${label}.png`;
    const metrics = await page.evaluate(inspectFrame);
    await page.screenshot({ path: join(out, file) });
    frames.push({ label, file, ...metrics });
  }
  const start = Date.now();
  await frame('load-0');
  await page.waitForTimeout(Math.max(0, 600 - (Date.now() - start)));
  await frame('load-600');
  for (const percent of [40, 80, 100]) {
    await scrollToFraction(page, percent / 100);
    await page.waitForTimeout(100);
    await frame(`scroll-${percent}`);
    await page.waitForTimeout(750);
    await frame(`scroll-${percent}-settled`);
  }
  await scrollToFraction(page, 0);
  await page.waitForTimeout(250);
  const target = await hoverTarget(page);
  const hovered = target && await target.hover({ timeout: 2500 }).then(() => true, () => false);
  if (hovered) await page.waitForTimeout(80);
  await frame(hovered ? 'hover' : 'hover-unavailable');
  if (hovered) {
    await page.waitForTimeout(250);
    await frame('hover-settled');
  }
  if (interact) {
    const action = page.locator(interact);
    await action.scrollIntoViewIfNeeded();
    await frame('before-click');
    await action.click();
    await frame('click');
    await page.waitForTimeout(600);
    await frame('click-settled');
  }
  return frames;
}

function isProlongedMotion(a) {
  if (a.iterations === 'infinite' || a.timeline) return true;
  if (typeof a.duration !== 'number' || !Number.isFinite(a.duration)) return true;
  if (typeof a.delay !== 'number' || !Number.isFinite(a.delay)) return true;
  if (typeof a.iterations !== 'number' || !Number.isFinite(a.iterations)) return true;
  return a.duration * a.iterations + a.delay > 100;
}

function reducedChecks({ desktop, reduced }) {
  const failures = [];
  for (const frame of reduced.frames) {
    const normal = desktop.frames.find(other => other.label === frame.label);
    if (!frame.reduced) failures.push(`${frame.label}: preference missing`);
    if (frame.longTransitions) failures.push(`${frame.label}: ${frame.longTransitions} elements retain transitions over 100ms`);
    if (frame.animations.some(isProlongedMotion)) {
      failures.push(`${frame.label}: prolonged motion`);
    }
    if (!normal || frame.label === 'load-0') continue;
    if (frame.hiddenReveals) failures.push(`${frame.label}: hidden reveal`);
    for (const key of Object.keys(frame.visible)) {
      if (frame.visible[key] < normal.visible[key]) failures.push(`${frame.label}: fewer visible ${key}`);
    }
  }
  return failures;
}

await runCli(import.meta.url, usage, async args => {
  const { values: { url, out, interact } } = parseArgs({ args, options: {
    url: { type: 'string' }, out: { type: 'string' }, interact: { type: 'string' },
  } });
  if (!url || !out) throw new Error(usage);
  const target = parseTargetUrl(url);
  mkdirSync(out, { recursive: true, mode: 0o700 });
  const contexts = {};
  await withBrowser(async browser => {
    const passes = { ...sizes, reduced: { ...sizes.desktop, reducedMotion: 'reduce' } };
    for (const [name, options] of Object.entries(passes)) {
      const frames = await visit(browser, target, options, page => record(page, name, out, interact));
      const filmstrip = `${name}-filmstrip.png`;
      const rows = [];
      for (let i = 0; i < frames.length; i += 4) {
        rows.push(frames.slice(i, i + 4).map(({ label, file }) => ({
          label: `${name} / ${label}`, file: join(out, file), maxWidth: options.viewport.width === 390 ? 320 : 540,
        })));
      }
      await renderSheet(browser, rows, options.viewport.width === 390 ? 1368 : 2248, join(out, filmstrip));
      contexts[name] = { ...options, frames, filmstrip };
    }
  });
  const failures = reducedChecks(contexts);
  writeFileSync(join(out, 'motion-report.json'), JSON.stringify({ contexts, failures }, null, 2) + '\n');
  if (failures.length) {
    console.error('Reduced motion needs review. See motion-report.json.');
    process.exitCode = 1;
  }
});
