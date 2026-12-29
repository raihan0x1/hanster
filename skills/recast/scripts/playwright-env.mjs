import { existsSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { join } from 'node:path';

export function chromiumLaunchArgs(platform = process.platform) {
  // Headless Chromium on macOS draws on the CPU unless told otherwise, which makes scenes look slow.
  return platform === 'darwin' ? ['--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist'] : [];
}

export function findChromium() {
  const npx = join(homedir(), '.npm/_npx');
  let npxDirs = [];
  if (existsSync(npx)) {
    try {
      npxDirs = readdirSync(npx).map((d) => join(npx, d));
    } catch {
      npxDirs = [];
    }
  }
  const roots = [process.cwd(), import.meta.dirname, ...npxDirs];
  for (const root of roots) {
    for (const name of ['playwright', 'playwright-core']) {
      try {
        const mod = createRequire(join(root, 'noop.js'))(name);
        if (mod?.chromium) return mod.chromium;
      } catch {
        // try the next place
      }
    }
  }
  return null;
}

export async function launchChromium(options = {}) {
  const chromium = findChromium();
  if (!chromium) {
    throw new Error('No Playwright browser found. Install playwright (or playwright-core) and Chromium.');
  }
  const args = [...chromiumLaunchArgs(), ...(options.args ?? [])];
  return chromium.launch({ ...options, args });
}

export async function withBrowser(work, options) {
  const browser = await launchChromium(options);
  try {
    return await work(browser);
  } finally {
    await browser.close().catch(() => {});
  }
}
