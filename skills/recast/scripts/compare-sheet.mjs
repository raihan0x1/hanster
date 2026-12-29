#!/usr/bin/env node
import { mkdirSync, readFileSync } from 'node:fs';
import { dirname, extname } from 'node:path';
import { parseArgs } from 'node:util';
import { runCli } from './ref-capture.mjs';
import { withBrowser } from './playwright-env.mjs';

const usage = `node compare-sheet.mjs --refs desktop.png,mobile.png[,desktop2.png,mobile2.png,...]
  --build desktop.png,mobile.png --out sheet.png|sheet.jpg
Provide one desktop/mobile pair per reference. PNG and JPEG inputs stay local.`;

function imageSource(file) {
  const ext = extname(file).toLowerCase();
  if (!['.png', '.jpg', '.jpeg'].includes(ext)) throw new Error(usage);
  return `data:image/${ext === '.png' ? 'png' : 'jpeg'};base64,${readFileSync(file).toString('base64')}`;
}

// Shared with the motion filmstrip. Only generated labels and inline image bytes reach the sheet.
export async function renderSheet(browser, rows, width, output) {
  const page = await browser.newPage({ viewport: { width, height: 400 } });
  try {
    await page.setContent(`<style>
      * { box-sizing: border-box }
      body { background: #161921; color: #f6f7fc; margin: 0; padding: 20px; font: 600 16px sans-serif }
      section { display: flex; gap: 16px; justify-content: center }
      section + section { margin-top: 24px; border-top: 1px solid #494e5f; padding-top: 16px }
      figure { flex: 1 1 0; min-width: 0; margin: 0 }
      img { display: block; width: 100%; margin-top: 10px }
    </style><body></body>`);
    const data = rows.map(row => row.map(({ file, ...item }) => ({ ...item, src: imageSource(file) })));
    await page.evaluate(async rows => {
      for (const row of rows) {
        const section = document.body.appendChild(document.createElement('section'));
        for (const { label, src, maxWidth } of row) {
          const figure = section.appendChild(document.createElement('figure'));
          if (maxWidth) figure.style.maxWidth = maxWidth + 'px';
          figure.textContent = label;
          figure.appendChild(new Image()).src = src;
        }
      }
      await Promise.all([...document.images].map(img => img.decode()));
    }, data);
    mkdirSync(dirname(output), { recursive: true, mode: 0o700 });
    await page.screenshot({ path: output, fullPage: true, type: /\.png$/i.test(output) ? 'png' : 'jpeg' });
  } finally {
    await page.close();
  }
}

await runCli(import.meta.url, usage, async args => {
  const { values: { refs, build, out } } = parseArgs({ args, options: {
    refs: { type: 'string' }, build: { type: 'string' }, out: { type: 'string' },
  } });
  const inputs = refs?.split(',');
  const pair = build?.split(',');
  if (!inputs?.length || inputs.length % 2 || pair?.length !== 2 || !/\.(png|jpe?g)$/i.test(out)) throw new Error(usage);
  const columns = [];
  for (let i = 0; i < inputs.length; i += 2) {
    columns.push({ label: `Reference ${i / 2 + 1}`, files: inputs.slice(i, i + 2) });
  }
  columns.push({ label: 'Build', files: pair });
  const rows = [1440, 390].map((size, i) => columns.map(({ label, files }) => ({
    file: files[i], label: `${label}   /   ${size} px`, maxWidth: size,
  })));
  await withBrowser(browser => renderSheet(browser, rows, Math.min(1440 * columns.length, 4320) + 40 + 16 * (columns.length - 1), out));
});
