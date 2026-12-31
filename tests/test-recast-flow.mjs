import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import {
  copyFileSync, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync,
  realpathSync, rmSync, symlinkSync, truncateSync, writeFileSync,
} from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { withBrowser } from '../skills/recast/scripts/playwright-env.mjs';
import { browserCommand } from '../skills/recast/scripts/preview.mjs';
import { evaluateQualityGate } from '../skills/recast/scripts/privacy-gate.mjs';

export async function runWorkflowTests(browser, probe) {
  const root = mkdtempSync(join(tmpdir(), 'recast-flow-'));
  const scripts = resolve('skills/recast/scripts');
  const run = (script, ...args) => spawnSync(process.execPath, [join(scripts, script + '.mjs'), ...args], {
    cwd: root, encoding: 'utf8', env: { ...process.env, CI: 'true' },
  });
  const page = await browser.newPage();
  const cdp = await page.context().newCDPSession(page);
  try {
    await cdp.send('DOMStorage.enable');
    // Exercise the capture pipeline on a temporary page with two distinct grounds.
    const sample = join(root, 'sample page.html');
    writeFileSync(sample, `<!doctype html><meta name="viewport" content="width=device-width">
      <style>
        body { margin: 0; font-size: 16px }
        h1 { font-size: clamp(48px, 7vw, 96px) }
        section { padding: 20px; min-height: 100vh; background: white }
        section + section { background: black; color: white }
        button:hover { color: red }
        @media (prefers-reduced-motion: no-preference) { button { transition: color 120ms linear } }
      </style>
      <section><h1>Sample</h1><button onclick="this.hidden=true">Hide</button></section>
      <section><h2>Detail</h2></section>
      <script>onscroll = () => document.querySelector('h2').style.opacity = scrollY ? '.8' : '1'</script>`);
    const refs = join(root, 'refs');
    const motion = join(root, 'motion');
    const capture = run('ref-capture', '--files', sample, '--out', refs);
    assert.equal(capture.status, 0, capture.stderr);
    const [metrics] = JSON.parse(readFileSync(join(refs, 'ref-metrics.json'))).references;
    assert.equal(metrics.mobileToDesktop, 0.5);
    assert.equal(metrics.desktop.type.displayToBody, 6);
    assert.equal(metrics.mobile.spacing.at(-1).padding, '20px');
    assert.deepEqual(metrics.desktop.polarity.slice(-2), ['light', 'dark']);
    assert.ok(metrics.desktop.motion.some(item => item.duration === '0.12s'));
    assert.ok(metrics.desktop.hoverDelta.includes('color'));
    assert.ok(metrics.desktop.scrollDelta.every(item => item.changed > 0));
    const film = run('motion-capture', '--url', sample, '--out', motion, '--interact', 'button');
    assert.equal(film.status, 0, film.stderr);
    const { contexts, failures } = JSON.parse(readFileSync(join(motion, 'motion-report.json')));
    assert.deepEqual(failures, []);
    assert.deepEqual(Object.keys(contexts), ['desktop', 'mobile', 'reduced']);
    for (const [name, { frames, filmstrip }] of Object.entries(contexts)) {
      assert.ok(frames.every(frame => frame.reduced === (name === 'reduced')));
      assert.ok(frames.find(frame => frame.label === 'scroll-80').scrollY > frames.find(frame => frame.label === 'scroll-40').scrollY);
      assert.ok(frames.find(frame => frame.label === 'scroll-100').scrollY >= frames.find(frame => frame.label === 'scroll-80').scrollY);
      assert.equal(frames.at(-1).visible.controls, 0);
      assert.equal(readFileSync(join(motion, filmstrip)).toString('ascii', 1, 4), 'PNG');
    }
    const sheet = join(root, 'sheet.jpg');
    const compare = run('compare-sheet', '--refs', ['desktop', 'mobile'].map(k => join(refs, metrics[k].screenshot)).join(','),
      '--build', ['desktop', 'mobile'].map(k => join(motion, contexts[k].frames[1].file)).join(','), '--out', sheet);
    assert.equal(compare.status, 0, compare.stderr);
    assert.equal(readFileSync(sheet).readUInt16BE(0), 0xffd8);

    // ref-capture input validation: --urls accepts only http(s), --files accepts only existing local files.
    const badOut = join(root, 'bad-refs');
    for (const badUrl of [pathToFileURL(sample).href, 'javascript:alert(1)', 'data:text/html,<h1>x</h1>']) {
      const res = run('ref-capture', '--urls', badUrl, '--out', badOut);
      assert.equal(res.status, 2, `ref-capture --urls must reject ${badUrl}`);
      assert.match(res.stderr, /http:|https:|scheme/i);
    }
    for (const badFile of [pathToFileURL(sample).href, 'https://example.com', 'javascript:alert(1)', join(root, 'missing.html'), root]) {
      const res = run('ref-capture', '--files', badFile, '--out', badOut);
      assert.equal(res.status, 2, `ref-capture --files must reject ${badFile}`);
      assert.match(res.stderr, /--files|existing file|URL scheme/i);
    }
    assert.equal(existsSync(badOut), false, 'rejected ref-capture inputs must not create output directory');
    // Verify valid --urls http:// capture succeeds (async spawn so the in-process server can reply).
    const httpRefServer = createServer((_, res) => {
      res.setHeader('Content-Type', 'text/html');
      res.end('<!doctype html><meta name="viewport" content="width=device-width"><h1>Local HTTP Ref</h1>');
    });
    await new Promise((res, rej) => httpRefServer.once('error', rej).listen(0, '127.0.0.1', res));
    try {
      const httpRefsOut = join(root, 'http-refs');
      const httpCapture = await new Promise((res, rej) => {
        const child = spawn(
          process.execPath,
          [join(scripts, 'ref-capture.mjs'), '--urls', `http://127.0.0.1:${httpRefServer.address().port}/`, '--out', httpRefsOut],
          { cwd: root, env: { ...process.env, CI: 'true' } },
        );
        let stdout = '';
        let stderr = '';
        child.stdout.on('data', chunk => { stdout += chunk; });
        child.stderr.on('data', chunk => { stderr += chunk; });
        child.once('error', rej);
        child.once('close', status => res({ status, stdout, stderr }));
      });
      assert.equal(httpCapture.status, 0, httpCapture.stderr);
    } finally {
      httpRefServer.close();
    }

    // Failing-case regression: unguarded animation-timeline: view() must fail reduced-motion check with exit 1.
    const viewPage = join(root, 'view-timeline.html');
    writeFileSync(viewPage, `<!doctype html><meta name="viewport" content="width=device-width">
      <style>
        body { margin: 0; font-size: 16px }
        section { min-height: 100vh; padding: 24px }
        @keyframes reveal { from { opacity: 0.2; transform: translateY(32px) } to { opacity: 1; transform: none } }
        .scroll-card { animation: reveal linear both; animation-timeline: view(); animation-range: entry 0% cover 40% }
      </style>
      <section><h1>Top</h1><button>Action</button></section>
      <section><div class="scroll-card"><h2>Card</h2></div></section>`);
    const viewOut = join(root, 'motion-view');
    const viewFilm = run('motion-capture', '--url', viewPage, '--out', viewOut);
    assert.equal(viewFilm.status, 1, `expected exit 1 for unguarded animation-timeline: view(), got ${viewFilm.status}: ${viewFilm.stderr}`);
    const viewReport = JSON.parse(readFileSync(join(viewOut, 'motion-report.json'), 'utf8'));
    assert.ok(viewReport.failures.some(f => /prolonged motion/.test(f)), `expected prolonged motion failure, got: ${JSON.stringify(viewReport.failures)}`);

    // Failing-case regression: dynamic 500ms opacity transition appearing only on scroll/click (absent at load-600) must exit 1.
    const dynPage = join(root, 'dynamic-transition.html');
    writeFileSync(dynPage, `<!doctype html><meta name="viewport" content="width=device-width">
      <style>
        body { margin: 0; font-size: 16px }
        section { min-height: 100vh; padding: 24px }
        .fade-in { transition: opacity 500ms ease; opacity: 0.9 }
      </style>
      <section><h1>Top</h1><button id="go">Open</button><p id="panel">Ready</p></section>
      <section><h2>Bottom</h2></section>
      <script>
        document.getElementById('go').onclick = () => document.getElementById('panel').classList.add('fade-in');
        onscroll = () => { if (scrollY > 100) document.querySelector('h2').classList.add('fade-in'); };
      </script>`);
    const dynOut = join(root, 'motion-dyn');
    const dynFilm = run('motion-capture', '--url', dynPage, '--out', dynOut, '--interact', '#go');
    assert.equal(dynFilm.status, 1, `expected exit 1 for dynamic 500ms opacity transition, got ${dynFilm.status}: ${dynFilm.stderr}`);
    const dynReport = JSON.parse(readFileSync(join(dynOut, 'motion-report.json'), 'utf8'));
    assert.equal(dynReport.contexts.reduced.frames.find(f => f.label === 'load-600').longTransitions, 0, 'dynamic transition must not exist at load-600');
    assert.ok(dynReport.failures.some(f => /^scroll-40-settled:.*transitions over 100ms/.test(f)), `expected scroll-40-settled transition failure: ${JSON.stringify(dynReport.failures)}`);
    assert.ok(dynReport.failures.some(f => /^click-settled:.*transitions over 100ms/.test(f)), `expected click-settled transition failure: ${JSON.stringify(dynReport.failures)}`);

    // Dry runs never consult credentials, contact the service or alter previous scores.
    const questions = join(root, 'questions.json');
    const scores = join(root, 'scores.jsonl');
    writeFileSync(questions, JSON.stringify({ fit: { type: 'noul', instructions: 'Is the main action visible?' } }));
    const previous = JSON.stringify({ file: metrics.desktop.screenshot, scores: { fit: 0 } });
    writeFileSync(scores, previous);
    const triage = out => run('ref-triage', '--dir', refs, '--questions', questions, '--out', out);
    const dryRun = triage(scores);
    assert.equal(dryRun.status, 0, dryRun.stderr);
    assert.match(dryRun.stdout, /^1 unscored/);
    assert.match(dryRun.stdout, /api\.typesafe\.ai/, 'dry-run output must name the target host');
    assert.match(dryRun.stdout, /bytes estimated payload/i, 'dry-run output must include estimated payload size');
    assert.equal(readFileSync(scores, 'utf8'), previous);
    assert.equal(triage(join(refs, 'scores.jsonl')).status, 2);

    // ref-triage (i): symlink image inside --dir must be skipped.
    const outsidePng = join(root, 'outside.png');
    copyFileSync(join(refs, metrics.mobile.screenshot), outsidePng);
    const linkedImg = join(refs, 'linked.png');
    symlinkSync(outsidePng, linkedImg);
    const symlinkDirRun = triage(scores);
    assert.equal(symlinkDirRun.status, 0, symlinkDirRun.stderr);
    assert.match(symlinkDirRun.stdout, /^1 unscored/, 'symlink image inside --dir must be skipped');
    rmSync(linkedImg);

    // ref-triage (ii): symlink or hardlink --out path must be rejected with non-zero exit.
    const symOut = join(root, 'scores-sym.jsonl');
    symlinkSync(scores, symOut);
    assert.equal(triage(symOut).status, 2, 'symlink --out must be rejected');
    rmSync(symOut);
    const hardOut = join(root, 'scores-hard.jsonl');
    linkSync(scores, hardOut);
    assert.equal(triage(hardOut).status, 2, 'hardlink --out must be rejected');
    rmSync(hardOut);

    // ref-triage byte size cap: images over 10 MB must be rejected before reading/uploading.
    const hugeDir = join(root, 'huge-refs');
    mkdirSync(hugeDir);
    const hugePng = join(hugeDir, 'huge.png');
    writeFileSync(hugePng, Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
    truncateSync(hugePng, 10 * 1024 * 1024 + 1);
    const hugeRes = run('ref-triage', '--dir', hugeDir, '--questions', questions, '--out', join(root, 'huge-scores.jsonl'));
    assert.equal(hugeRes.status, 2, 'oversized image must be rejected');
    assert.match(hugeRes.stderr, /limit/i);

    // ref-triage (iii): simulated API and network errors must redact and never leak the API key.
    const fakeKey = ['jev', 'test', 'secret', '9876543210abcdef'].join('-');
    const mockFetch = join(root, 'mock-fetch.mjs');
    writeFileSync(mockFetch, `
      globalThis.fetch = async (_url, init) => {
        const auth = init?.headers?.Authorization || '';
        if (process.env.MOCK_MODE === 'http') {
          return new Response('Unauthorized token ' + auth, { status: 401 });
        }
        throw new Error('ECONNREFUSED for ' + auth);
      };
    `);
    for (const mode of ['http', 'network']) {
      const errOut = join(root, `err-${mode}.jsonl`);
      const res = spawnSync(
        process.execPath,
        ['--import', pathToFileURL(mockFetch).href, join(scripts, 'ref-triage.mjs'), '--dir', refs, '--questions', questions, '--out', errOut, '--send'],
        { cwd: root, encoding: 'utf8', env: { ...process.env, CI: 'true', JEV_API_KEY: fakeKey, MOCK_MODE: mode } },
      );
      assert.equal(res.status, 2, `simulated ${mode} error must exit 2`);
      assert.equal(res.stdout.includes(fakeKey), false, `stdout leaked API key on ${mode} error`);
      assert.equal(res.stderr.includes(fakeKey), false, `stderr leaked API key on ${mode} error`);
      assert.ok(res.stderr.trim().length > 0, `expected sanitized error on stderr for ${mode}`);
      assert.equal(existsSync(errOut + '.lock'), false, 'lockfile must be cleaned up on error');
    }
    const dir = join(root, '.recast/mockups/review #1/r01');
    const button = '<!doctype html><title>Settings</title><button style="padding:16px" id="save">Save</button>';
    const single = join(root, '.recast/index.html');
    mkdirSync(join(root, '.recast'));
    writeFileSync(single, button);
    const describe = file => run('preview', file, '--describe');
    const singlePreview = describe(single);
    assert.equal(singlePreview.status, 0, 'an explicit single-file preview needs no mockups directory');
    assert.equal(fileURLToPath(JSON.parse(singlePreview.stdout).url), realpathSync(single));
    const alias = join(root, 'alias.html');
    symlinkSync(single, alias);
    assert.equal(describe(alias).status, 2);
    const sibling = join(root, '.recast/other.html');
    writeFileSync(sibling, button);
    assert.equal(describe(sibling).status, 2);
    rmSync(single);
    symlinkSync(sibling, single);
    assert.equal(describe(single).status, 2);
    mkdirSync(dir, { recursive: true });
    const file = join(dir, 'index.html');
    writeFileSync(file, button);
    const { url, status } = JSON.parse(run('preview', file, '--describe').stdout);
    assert.equal(status, 'link-only');
    assert.equal(fileURLToPath(url), realpathSync(file));
    assert.match(url, /review%20%231/);
    assert.equal(JSON.parse(run('preview', file).stdout).status, 'link-only');
    assert.deepEqual(browserCommand(url, 'win32', {}), ['rundll32.exe', 'url.dll,FileProtocolHandler', url]);
    assert.deepEqual(browserCommand(url, 'darwin', {}), ['open', url]);
    assert.deepEqual(browserCommand(url, 'linux', { DISPLAY: ':0' }), ['xdg-open', url]);
    assert.equal(browserCommand(url, 'linux', {}), null);
    assert.equal(browserCommand(url, 'darwin', { SSH_CONNECTION: 'remote' }), null);
    // A plain HTML folder the user asked for opens too, but nothing outside the project or behind a link does.
    const site = join(root, 'site/index.html');
    mkdirSync(join(root, 'site'));
    writeFileSync(site, button);
    assert.equal(fileURLToPath(JSON.parse(describe(site).stdout).url), realpathSync(site));
    const foreign = mkdtempSync(join(tmpdir(), 'recast-foreign-'));
    writeFileSync(join(foreign, 'index.html'), button);
    assert.equal(describe(join(foreign, 'index.html')).status, 2);
    symlinkSync(foreign, join(root, 'linked'));
    assert.equal(describe(join(root, 'linked/index.html')).status, 2);
    rmSync(foreign, { recursive: true });
    const outside = join(root, 'other.html');
    writeFileSync(outside, button);
    symlinkSync(outside, join(dir, 'escape.html'));
    assert.equal(run('preview', join(dir, 'escape.html'), '--describe').status, 2);
    writeFileSync(join(dir, 'empty.html'), '');
    assert.equal(run('preview', join(dir, 'empty.html'), '--describe').status, 2);
    // Reject node_modules HTML and invalid flags; opening without flags stays link-only in CI.
    mkdirSync(join(root, 'node_modules/pkg'), { recursive: true });
    writeFileSync(join(root, 'node_modules/pkg/index.html'), button);
    assert.equal(describe(join(root, 'node_modules/pkg/index.html')).status, 2);
    assert.equal(run('preview', file, '--unknown-flag').status, 2);
    const openCi = run('preview', file);
    assert.equal(openCi.status, 0);
    assert.equal(JSON.parse(openCi.stdout).status, 'link-only');
    // Working directory reached through a symlink must still allow .recast/index.html and .recast/mockups/...
    const linkParent = mkdtempSync(join(tmpdir(), 'recast-cwd-link-'));
    try {
      const cwdLink = join(linkParent, 'proj-link');
      symlinkSync(root, cwdLink, process.platform === 'win32' ? 'junction' : 'dir');
      rmSync(single);
      writeFileSync(single, button);
      const runFromLink = (...args) => spawnSync(process.execPath, [join(scripts, 'preview.mjs'), ...args], {
        cwd: cwdLink, encoding: 'utf8', env: { ...process.env, CI: 'true' },
      });
      const linkedSingle = runFromLink('.recast/index.html', '--describe');
      assert.equal(linkedSingle.status, 0, `symlink cwd rejected .recast/index.html: ${linkedSingle.stderr}`);
      assert.equal(fileURLToPath(JSON.parse(linkedSingle.stdout).url), realpathSync(single));
      const linkedMockup = runFromLink('.recast/mockups/review #1/r01/index.html', '--describe');
      assert.equal(linkedMockup.status, 0, `symlink cwd rejected .recast/mockups: ${linkedMockup.stderr}`);
      assert.equal(fileURLToPath(JSON.parse(linkedMockup.stdout).url), realpathSync(file));
    } finally {
      rmSync(linkParent, { recursive: true, force: true });
    }

    const snapshot = join(root, 'wiring.json');
    const scan = (...args) => run('slop-scan', dir, ...args, '--json');
    assert.equal(scan('--before', snapshot).status, 0);
    const original = readFileSync(snapshot, 'utf8');
    assert.equal(scan('--kept', snapshot).status, 0);
    assert.notEqual(scan('--before', join(root, 'bad'), '--kept', snapshot).status, 0);
    writeFileSync(join(root, 'invalid'), '{}');
    assert.notEqual(scan('--kept', join(root, 'invalid')).status, 0);

    const isolatedHome = join(root, 'isolated-home');
    mkdirSync(isolatedHome, { recursive: true });
    const report = (plan, verdict) => {
      const baseline = join(root, 'plan.json');
      const evidence = join(root, 'qa.json');
      writeFileSync(baseline, JSON.stringify(plan));
      writeFileSync(evidence, JSON.stringify(verdict));
      const result = spawnSync(
        process.execPath,
        [join(scripts, 'privacy-gate.mjs'), 'check-quality', '--plan', baseline, '--evidence', evidence, '--json'],
        { cwd: root, encoding: 'utf8', env: { ...process.env, CI: 'true', HOME: isolatedHome, USERPROFILE: isolatedHome } },
      );
      const summary = JSON.parse(result.stdout);
      assert.equal(result.status, summary.eligible ? 0 : 1);
      assert.equal(summary.target, plan.target);
      assert.doesNotMatch(result.stdout, /Settings|name after reload|\.recast|workspace|dashboard-b/);
      return summary.verdict;
    };
    const evidence = {
      dom_audit_pass: true, dom_issues_count: 0, unresolved_reviews_count: 0,
      wiring_dropped: 0, wave2_pileup_files: 0, project_checks_pass: true,
      rendered_ui_pass: true, accessibility_pass: true, responsive_pass: true, performance_pass: true,
      theme_surfaces: { light: 'light' }, keyboard: { selects: [], dialogs: [] },
    };
    const savePlan = { target: 'prototype', flows: [{ id: 'save', url, action: 'Check name after reload', expected: 'Updated' }] };
    assert.equal(report(savePlan, { ...evidence, critic_verdict: 'ship', visual_gate_verdict: 'PASS_DEFECT_GATE' }), 'UNVERIFIED');
    for (const working of [false, true]) {
      writeFileSync(file, button + (working ? `<script>
        if (localStorage.name) document.title = localStorage.name;
        document.querySelector('#save').onclick = () => { localStorage.name = 'Updated' };
      </script>` : ''));
      await page.goto(url, { waitUntil: 'load' });
      assert.equal((await page.evaluate(probe)).pass, true);
      if (working) {
        assert.equal(await page.evaluate(() => typeof document.querySelector('#save')?.onclick), 'function');
      }
      // Wait for Chromium's browser-side Storage Service to commit the async Mojo Put before reloading
      // so RenderDocument teardown on file:// cannot race ahead of localStorage persistence.
      let storageCommitted = null;
      let storageCommittedFallback = null;
      let cleanupStorageWait = () => {};
      if (working) {
        const { frameTree } = await cdp.send('Page.getFrameTree');
        const { storageKey } = await cdp.send('Storage.getStorageKeyForFrame', { frameId: frameTree.frame.id });
        storageCommitted = new Promise((resolveCommit, rejectCommit) => {
          const timer = setTimeout(() => {
            cleanupStorageWait();
            rejectCommit(new Error('Timed out waiting for browser-side localStorage commit before reload'));
          }, 5000);
          const onEvent = ({ storageId, key, newValue }) => {
            if (storageId?.isLocalStorage && key === 'name' && newValue === 'Updated') {
              cleanupStorageWait();
              resolveCommit();
            }
          };
          cleanupStorageWait = () => {
            clearTimeout(timer);
            cdp.off('DOMStorage.domStorageItemAdded', onEvent);
            cdp.off('DOMStorage.domStorageItemUpdated', onEvent);
          };
          cdp.on('DOMStorage.domStorageItemAdded', onEvent);
          cdp.on('DOMStorage.domStorageItemUpdated', onEvent);
          storageCommittedFallback = async () => {
            const { entries } = await cdp.send('DOMStorage.getDOMStorageItems', {
              storageId: { storageKey, isLocalStorage: true },
            });
            if (entries.some(([k, v]) => k === 'name' && v === 'Updated')) {
              cleanupStorageWait();
              resolveCommit();
            }
          };
        });
      }
      try {
        await page.getByRole('button', { name: 'Save' }).click();
        if (working) {
          assert.equal(await page.evaluate(() => localStorage.name), 'Updated');
          await storageCommittedFallback();
          await storageCommitted;
        }
      } finally {
        cleanupStorageWait();
      }
      await page.reload({ waitUntil: 'load' });
      // Read document.title directly; page.title() catches transient evaluation errors and returns "".
      const observed = await page.evaluate(() => document.title);
      const flow = { id: 'save', url: page.url(), observed, pass: observed === 'Updated' };
      assert.equal(flow.pass, working, `expected working=${working}, observed title=${JSON.stringify(observed)}`);
      assert.equal(report(savePlan, { ...evidence, flows: [flow] }), working ? 'PASS' : 'FAIL');
      const qa = partial => evaluateQualityGate({ ...evidence, flows: [flow], ...partial }, savePlan).verdict;
      assert.equal(qa({ blocked: ['OS menu'] }), working ? 'BLOCKED' : 'FAIL');
      if (working) {
        for (const partial of [{ unresolved_reviews_count: 1 }, { blocked: null }, { unverified: ['native'] },
          { flows: [{ ...flow, observed: ' ' }] }, { flows: [null] }, { rendered_ui_pass: 'true' }]) {
          assert.equal(qa(partial), 'UNVERIFIED');
        }
        assert.equal(qa({ flows: [flow, { ...flow, pass: false }] }), 'FAIL');
      }
    }
    const themePlan = { target: 'prototype', flows: [{ id: 'theme', url, action: 'Switch theme', expected: 'dark' }] };
    await page.emulateMedia({ colorScheme: 'dark' });
    for (const working of [false, true]) {
      await page.setContent(`<style>main {background:white;color:black} main.dark {background:#121212;color:white}</style>
        <main><button onclick="this.parentElement.classList.toggle('dark')">Theme</button>
        <button id="sort" role="combobox" aria-expanded="false" onclick="this.ariaExpanded='true'">Recent</button>
        <button id="launch" onclick="panel.hidden=false; field.focus()">Edit</button>
        <div role="dialog" id="panel" hidden><input id="field"></div><a href="#">Outside</a></main>
        <script>
          sort.onkeydown = e => {
            if (e.key === 'ArrowDown' && sort.ariaExpanded === 'true') sort.dataset.pending = 'Name';
            if (e.key === 'Enter' && sort.dataset.pending && ${working}) sort.textContent = sort.dataset.pending;
          };
          document.onkeydown = e => {
            if (e.key === 'Tab' && ${working}) e.preventDefault();
            if (e.key === 'Escape') { panel.hidden = true; if (${working}) launch.focus(); }
          };
        </script>`);
      const surface = async () => (await page.evaluate(probe)).surface;
      const light = await surface();
      assert.equal(light, 'light', 'dark OS preference alone cannot prove a dark app');
      await page.getByText('Theme').click();
      const dark = await surface();
      assert.equal(dark, 'dark');
      const sort = page.locator('#sort');
      const before = await sort.innerText();
      await sort.focus();
      for (const key of ['Enter', 'ArrowDown', 'Enter']) await page.keyboard.press(key);
      const observed = await sort.innerText();
      assert.equal(observed, working ? 'Name' : before);
      await page.locator('#launch').press('Enter');
      const inside = () => page.locator('#panel').evaluate(el => el.contains(document.activeElement));
      assert(await inside());
      await page.keyboard.press('Tab');
      const forward = await inside();
      await page.keyboard.press('Shift+Tab');
      const tab_contained = forward && await inside();
      await page.keyboard.press('Escape');
      const escape_closed = await page.locator('#panel').isHidden();
      const focus_returned = await page.locator('#launch').evaluate(el => el === document.activeElement);
      assert.deepEqual([tab_contained, escape_closed, focus_returned], [working, true, working]);
      const keyboard = { selects: [{ before, expected: 'Name', observed }], dialogs: [{ tab_contained, escape_closed, focus_returned }] };
      const flows = [{ id: 'theme', url: page.url(), observed: dark, pass: true }];
      assert.equal(report(themePlan, { ...evidence, flows, theme_surfaces: { light, dark }, keyboard }), working ? 'PASS' : 'FAIL');
    }
    await page.setContent('<main style="background:white linear-gradient(black,white)">Mixed</main>');
    assert.equal((await page.evaluate(probe)).surface, 'unknown');
    writeFileSync(file, button.replace('id="save"', ''));
    assert.notEqual(scan('--before', snapshot).status, 0);
    assert.equal(readFileSync(snapshot, 'utf8'), original);
    const dropped = scan('--kept', snapshot);
    assert.equal(dropped.status, 1);
    assert.deepEqual(JSON.parse(dropped.stdout).kept_check.dropped.ids, ['save']);
    await checkWorkspace(page, (plan, flows) => report(plan, { ...evidence, flows }));
    console.log('[preview, preserved wiring, live Save, app theme, keyboard, dialog, dashboard and scoped Undo outcomes] OK');
  } finally {
    await cdp.detach().catch(() => {});
    await page.close();
    rmSync(root, { recursive: true, force: true });
  }
}

async function checkWorkspace(page, report) {
  let defect;
  const server = createServer((_, response) => {
    response.setHeader('Content-Type', 'text/html');
    response.end(`<!doctype html>
      <button onclick="openItem('a')">Dashboard A</button><button onclick="openItem('b')">Dashboard B</button>
      <h1 id="detail">Dashboards</h1>
      <button onclick="show('A')">Project A</button><button onclick="show('B')">Project B</button>
      <button onclick="add()">Add node</button><button onclick="undo()">Undo</button><output id="nodes"></output>
      <script>
        function openItem(id) { detail.textContent = 'dashboard-' + (${defect === 'dashboard'} ? 'a' : id); }
        const edits = { A: [], B: [] };
        let active, last;
        function show(id) { active = id; nodes.textContent = id + ':' + edits[id].join(','); }
        function add() { last = active; edits[active].push('source'); show(active); }
        function undo() { edits[${defect === 'undo' ? 'last' : 'active'}].pop(); show(active); }
      </script>`);
  });
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
  try {
    const url = `http://127.0.0.1:${server.address().port}/workspace`;
    const plan = { target: 'app', flows: [
      { id: 'open', url, action: 'Open dashboard B', expected: 'dashboard-b' },
      { id: 'undo', url, action: 'Add in A, undo in B, return to A', expected: 'A:source' },
    ] };
    const click = name => page.getByRole('button', { name }).click();
    for (defect of ['dashboard', 'undo', null]) {
      await page.goto(url);
      await click('Dashboard B');
      const opened = await page.locator('#detail').innerText();
      assert.equal(opened, defect === 'dashboard' ? 'dashboard-a' : 'dashboard-b');
      const open = { id: 'open', url: page.url(), observed: opened, pass: true };
      await click('Project A');
      await click('Add node');
      assert.equal(await page.locator('#nodes').innerText(), 'A:source');
      await click('Project B');
      await click('Undo');
      assert.equal(await page.locator('#nodes').innerText(), 'B:');
      await click('Project A');
      const returned = await page.locator('#nodes').innerText();
      assert.equal(returned, defect === 'undo' ? 'A:' : 'A:source');
      const undo = { id: 'undo', url: page.url(), observed: returned, pass: true };
      assert.equal(report(plan, [open, undo]), defect ? 'FAIL' : 'PASS');
    }
  } finally {
    server.close();
  }
}

const isCli = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isCli) {
  const probe = execFileSync(process.execPath, [resolve('skills/recast/scripts/dom-audit.mjs'), '--print'], { encoding: 'utf8' });
  await withBrowser(browser => runWorkflowTests(browser, probe));
  console.log('test-recast-flow PASSED');
}
