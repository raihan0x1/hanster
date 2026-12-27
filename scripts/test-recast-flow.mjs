import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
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
    // Reject node_modules HTML and invalid flags; --orca falls back safely to link-only in CI.
    mkdirSync(join(root, 'node_modules/pkg'), { recursive: true });
    writeFileSync(join(root, 'node_modules/pkg/index.html'), button);
    assert.equal(describe(join(root, 'node_modules/pkg/index.html')).status, 2);
    assert.equal(run('preview', file, '--unknown-flag').status, 2);
    const orcaCi = run('preview', file, '--orca');
    assert.equal(orcaCi.status, 0);
    assert.equal(JSON.parse(orcaCi.stdout).status, 'link-only');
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

    const report = (plan, verdict) => {
      const baseline = join(root, 'plan.json');
      const evidence = join(root, 'qa.json');
      writeFileSync(baseline, JSON.stringify(plan));
      writeFileSync(evidence, JSON.stringify(verdict));
      const result = run('privacy-gate', 'check-quality', '--plan', baseline, '--evidence', evidence, '--json');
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
