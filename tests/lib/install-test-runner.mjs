// All installer tests enter here, including CLI tests. Never inherit agent profiles.
import { execFileSync } from 'node:child_process';
import { lstatSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir, userInfo } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { agentGlobalRuleTargets, agentHookTargets, agentSkillDirs, runInstall } from '../../scripts/install.mjs';

const originalHomes = [
  userInfo().homedir,
  process.env.HOME,
  process.platform === 'win32' ? process.env.USERPROFILE : undefined,
].filter(Boolean);
const repoRule = realpathSync(resolve(import.meta.dirname, '../../rules/AGENTS.md'));

function inside(root, path) {
  const rel = relative(root, path);
  return !isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + sep);
}

// lstat sees dangling links too. A broken link must fail realpath, never be
// mistaken for a directory that the installer can safely create.
function canonical(path) {
  let ancestor = resolve(path);
  while (!lstatSync(ancestor, { throwIfNoEntry: false })) {
    const parent = dirname(ancestor);
    if (parent === ancestor) throw new Error('Install isolation: no existing ancestor');
    ancestor = parent;
  }
  return resolve(realpathSync(ancestor), relative(ancestor, path));
}

export function createInstallRunner({ realHome } = {}) {
  const protectedHomes = [...originalHomes, realHome].filter(Boolean).map(canonical);
  // Windows user TEMP often lives under the profile. Actions provides a separate runner temp.
  const base = [tmpdir(), process.env.RUNNER_TEMP, process.platform === 'win32' ? process.env.SystemRoot && join(process.env.SystemRoot, 'Temp') : '/tmp']
    .filter(Boolean).map(canonical).find(dir => !protectedHomes.some(real => inside(real, dir)));
  if (!base) throw new Error('Install isolation: no temporary directory outside the real home');
  const home = realpathSync(mkdtempSync(join(base, 'hanster-install-')));
  const dirs = {
    HOME: home, USERPROFILE: home,
    CLAUDE_CONFIG_DIR: join(home, '.claude'),
    CODEX_HOME: join(home, '.codex'),
    XDG_CONFIG_HOME: join(home, '.config'),
    XDG_DATA_HOME: join(home, '.local/share'),
    XDG_CACHE_HOME: join(home, '.cache'),
    XDG_STATE_HOME: join(home, '.local/state'),
    TMPDIR: join(home, 'tmp'), TEMP: join(home, 'tmp'), TMP: join(home, 'tmp'),
  };
  const env = { PATH: process.env.PATH, ...dirs, DISABLE_TELEMETRY: '1' };
  if (process.platform === 'win32') {
    for (const key of ['SystemRoot', 'ComSpec', 'PATHEXT']) if (process.env[key]) env[key] = process.env[key];
  }

  function check(path) {
    const target = canonical(path);
    if (!inside(home, target) || protectedHomes.some(real => inside(real, target) || inside(home, real))) {
      throw new Error(`Install isolation: unsafe target ${path} -> ${target}`);
    }
  }

  function verify() {
    if (realpathSync(home) !== home) throw new Error('Install isolation: temporary home replaced');
    for (const path of [
      ...Object.values(dirs), ...Object.values(agentSkillDirs(home)), ...Object.values(agentHookTargets(home)),
      join(dirs.CODEX_HOME, 'skills'), join(home, '.hanster-backups'),
    ]) check(path);
    // The installer intentionally links skills and rules back to the checkout.
    // Validate link locations, and only allow the shipped rule as an external rule source.
    for (const file of [...Object.values(agentGlobalRuleTargets(home)), join(home, '.claude/hanster-AGENTS.md')]) {
      check(dirname(file));
      if (canonical(file) !== repoRule) check(file);
    }
  }

  // Pre- and post-validate all installer targets before and after every call.
  // Limitation: this runner provides env scrubbing and pre/post canonical-path verification,
  // not an OS filesystem sandbox — a single child command that both creates an escaping symlink
  // (e.g. `.agents -> /outside`) and writes through it in the same invocation writes before
  // the post-check throws.
  function guarded(fn) {
    verify();
    try {
      return fn();
    } finally {
      verify();
    }
  }

  const cleanup = () => rmSync(home, { recursive: true, force: true });
  try {
    verify();
    mkdirSync(dirs.TMPDIR);
  } catch (err) {
    cleanup();
    throw err;
  }
  return {
    home, cleanup,
    runInstall(options = {}) {
      if ('home' in options) throw new Error('Install isolation: home is fixed');
      return guarded(() => runInstall({ ...options, home }));
    },
    exec(command, args = []) {
      if (args.some(a => a === '--home' || a.startsWith('--home='))) throw new Error('Install isolation: home is fixed');
      return guarded(() => execFileSync(command, args, { env, cwd: home, encoding: 'utf8', timeout: 30000 }));
    },
  };
}
