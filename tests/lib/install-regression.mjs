import assert from 'node:assert/strict';
import { lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, symlinkSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createInstallRunner } from './install-test-runner.mjs';

const repo = resolve(import.meta.dirname, '../..');
const directoryLink = process.platform === 'win32' ? 'junction' : 'dir';

function snapshot(dir) {
  return readdirSync(dir).sort().map(name => {
    const path = join(dir, name);
    const stat = lstatSync(path);
    if (stat.isSymbolicLink()) return [name, 'link', readlinkSync(path)];
    return [name, stat.isDirectory() ? snapshot(path) : readFileSync(path, 'base64')];
  });
}

// Supply a trusted local skills/bin/cli.mjs explicitly. CI never searches a user's cache or downloads tools.
const cli = process.env.HANSTER_TEST_SKILLS_CLI;
const add = cli ? [resolve(cli), 'add', repo, '-g', '-a', 'claude-code', '--symlink', '-y', '--bypass-audit'] : [
  // Offline stand-in for skills discovery.mjs and its global symlink write.
  '-e', `
    const fs = require('node:fs'), { join } = require('node:path');
    const home = require('node:os').homedir();
    const skills = join(process.env.CLAUDE_CONFIG_DIR?.trim() || join(home, '.claude'), 'skills');
    const source = join(home, '.agents/skills/ask-hanster');
    fs.mkdirSync(source, { recursive: true });
    fs.mkdirSync(skills, { recursive: true });
    fs.symlinkSync(source, join(skills, 'ask-hanster'), process.platform === 'win32' ? 'junction' : 'dir');
  `,
];

export function proveInstallIsolation() {
  // Reproduce the unsafe shell inside a clean outer sandbox. Even its inherited
  // profile, victim, temp directories and USERPROFILE are disposable fixtures.
  const fixture = createInstallRunner();
  const victim = join(fixture.home, 'victim');
  const skills = join(victim, '.claude/skills');
  const profile = join(fixture.home, '.claude');
  const overrides = ['CLAUDE_CONFIG_DIR', 'CODEX_HOME', 'XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_CACHE_HOME', 'XDG_STATE_HOME'];
  const leaks = ['CLAUDE_TEST_LEAK', 'CODEX_TEST_LEAK', 'XDG_TEST_LEAK', 'UNRELATED_TEST_LEAK'];
  const poison = [...overrides, ...leaks];
  const previous = new Map(poison.map(key => [key, process.env[key]]));
  try {
    mkdirSync(skills, { recursive: true });
    mkdirSync(profile);
    symlinkSync(skills, join(profile, 'skills'), directoryLink);
    const before = snapshot(victim);
    fixture.exec(process.execPath, ['-e', `
      const home = require('node:fs').mkdtempSync(require('node:path').join(process.env.HOME, 'old-'));
      process.env.HOME = process.env.USERPROFILE = home;
      require('node:child_process').execFileSync(process.execPath, JSON.parse(process.argv[1]), { cwd: home });
    `, JSON.stringify(add)]);
    const damaged = snapshot(victim);
    assert.notDeepEqual(damaged, before);
    assert.ok(lstatSync(join(skills, 'ask-hanster')).isSymbolicLink());
    console.log(`  PROOF [${cli ? 'local skills CLI' : 'offline skills stand-in'}] HOME-only isolation wrote into the fake real home through profile/skills`);

    for (const key of poison) process.env[key] = profile;
    const runner = createInstallRunner({ realHome: victim });
    try {
      const child = JSON.parse(runner.exec(process.execPath, ['-p', 'JSON.stringify(process.env)']));
      assert.equal(child.HOME, runner.home);
      assert.equal(child.USERPROFILE, runner.home);
      assert.equal(child.CLAUDE_CONFIG_DIR, join(runner.home, '.claude'));
      assert.equal(child.CODEX_HOME, join(runner.home, '.codex'));
      assert.equal(child.XDG_CONFIG_HOME, join(runner.home, '.config'));
      assert.equal(child.XDG_DATA_HOME, join(runner.home, '.local/share'));
      assert.equal(child.XDG_CACHE_HOME, join(runner.home, '.cache'));
      assert.equal(child.XDG_STATE_HOME, join(runner.home, '.local/state'));
      for (const key of leaks) assert.equal(child[key], undefined);
      for (const key of ['TMPDIR', 'TEMP', 'TMP']) {
        assert.equal(child[key], join(runner.home, 'tmp'), key);
      }
      runner.exec(process.execPath, add);
      assert.ok(lstatSync(join(runner.home, '.claude/skills/ask-hanster')).isSymbolicLink());
      runner.exec(process.execPath, [join(repo, 'scripts/install.mjs'), '--agents', 'codex']);
      assert.ok(lstatSync(join(runner.home, '.agents/skills/ask-hanster')).isSymbolicLink());
      assert.deepEqual(snapshot(victim), damaged);
      console.log('  PROOF isolated skills and install.mjs CLIs left the fake real home snapshot unchanged');
    } finally {
      runner.cleanup();
    }

    const trapped = createInstallRunner({ realHome: victim });
    try {
      // A child that creates an escaping ancestor must fail the post-check, and subsequent calls fail the pre-check.
      const makeLink = "require('node:fs').symlinkSync(process.argv[1], process.argv[2], process.argv[3])";
      assert.throws(() => trapped.exec(process.execPath, ['-e', makeLink, profile, '.claude', directoryLink]), /Install isolation: unsafe target/);
      assert.throws(() => trapped.runInstall(), /Install isolation: unsafe target/);
      assert.throws(() => trapped.exec(process.execPath, [join(repo, 'scripts/install.mjs')]), /Install isolation: unsafe target/);
      assert.deepEqual(snapshot(victim), damaged);
      console.log('  PROOF escaping .claude profile link rejected before either installer ran');
    } finally {
      trapped.cleanup();
    }

    const trappedAgents = createInstallRunner({ realHome: victim });
    try {
      const makeLink = "require('node:fs').symlinkSync(process.argv[1], process.argv[2], process.argv[3])";
      assert.throws(() => trappedAgents.exec(process.execPath, ['-e', makeLink, profile, '.agents', directoryLink]), /Install isolation: unsafe target/);
      assert.throws(() => trappedAgents.runInstall(), /Install isolation: unsafe target/);
      assert.throws(() => trappedAgents.exec(process.execPath, [join(repo, 'scripts/install.mjs')]), /Install isolation: unsafe target/);
      assert.deepEqual(snapshot(victim), damaged);
      console.log('  PROOF escaping .agents link rejected before either installer ran');
    } finally {
      trappedAgents.cleanup();
    }
  } finally {
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    fixture.cleanup();
  }
}
