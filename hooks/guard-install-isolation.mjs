#!/usr/bin/env node
// PreToolUse: changing HOME alone can leave a global skills install on a live profile.
// TODO(PR #15 / evolve/headless-agent-gate): once the shared shell-analysis helpers land in
// hooks/lib.mjs, rebase this hook onto them to cover generic bypass classes: pipe-to-shell,
// base64|sh, here-strings, eval, setsid/stdbuf/script -c/find -exec/xargs, node -e child_process,
// `bash ./install.sh` / direct `./setup.sh` script reading, and nested bash -c depth > 2.
import { lstatSync, readlinkSync, realpathSync } from 'node:fs';
import { userInfo } from 'node:os';
import { dirname, isAbsolute, join, parse, resolve } from 'node:path';
import {
  dropRedirects, emitAllow, emitDeny, findShellCArg, isShellTool, parseEvent, readHookPayload,
  splitShellSegments, tokenizeShellWords, unquotePathWord, unquoteShellWord, unwrapCommandTokens,
} from './lib.mjs';

const configs = ['CLAUDE_CONFIG_DIR', 'CODEX_HOME', 'XDG_CONFIG_HOME'];
const TRACKED_ENV_MAP = new Map(
  ['HOME', 'USERPROFILE', ...configs].map(k => [k.toLowerCase(), k])
);
const WIN_ABS_RE = /^(?:[A-Za-z]:[\\/]|\\\\)/;

const reason = 'Blocked by Hanster guard-install-isolation. Use the install test runner, or env -i with a fresh home. Otherwise set CLAUDE_CONFIG_DIR, CODEX_HOME and XDG_CONFIG_HOME inside that home.';
const unsetHomeReason = 'Blocked by Hanster guard-install-isolation: HOME is unset under env -i and falls back to os.homedir() (the real profile), not a temp HOME. Set HOME to a fresh temp directory or use the install test runner.';

function hasSkillsAdd(words) {
  for (let i = 0; i < words.length; i++) {
    if (!/^skills(?:@\S+)?$/.test(words[i])) continue;
    let next = i + 1;
    while (words[next] === '--') next++;
    if (words[next] === 'add') return true;
  }
  return false;
}

function installs([bin, ...args], rawCmd = '') {
  const words = args.map(word => unquotePathWord(word));
  if (/(?:^|[\\/])scripts[\\/]install\.mjs$/.test(unquotePathWord(rawCmd))) return true;
  if (/^(?:node|bun)(?:\.exe)?$/i.test(bin)) {
    return words.some(w => /(?:^|[\\/])scripts[\\/]install\.mjs$/.test(w)) ||
      words.some((w, i) => /[\\/]skills[\\/]bin[\\/]cli\.mjs$/.test(w) && words[i + 1] === 'add');
  }
  if (/^skills(?:\.(?:cmd|exe|ps1))?$/i.test(bin)) {
    return words.find(w => w !== '--') === 'add';
  }
  if (/^(?:npx|bunx|pnpx)(?:\.(?:cmd|exe|ps1))?$/i.test(bin)) return hasSkillsAdd(words);
  const subIdx = words.findIndex(w => !w.startsWith('-'));
  const sub = subIdx >= 0 ? words[subIdx] : '';
  if (/^(?:pnpm|yarn)(?:\.(?:cmd|exe|ps1))?$/i.test(bin) && sub === 'dlx') return hasSkillsAdd(words.slice(subIdx + 1));
  if (/^npm(?:\.(?:cmd|exe|ps1))?$/i.test(bin) && (sub === 'exec' || sub === 'x')) return hasSkillsAdd(words.slice(subIdx + 1));
  return false;
}

function getEnv(env, key, isWin) {
  if (!env) return undefined;
  if (Object.hasOwn(env, key)) return env[key];
  if (isWin) {
    const lower = key.toLowerCase();
    for (const k of Object.keys(env)) {
      if (k.toLowerCase() === lower) return env[k];
    }
  }
  return undefined;
}

function hasUnexpandedVar(value) {
  return /[$`]|%[^%]+%/.test(value) || value === '~' || /^~[\\/]/.test(value);
}

// Normalize slashes, `.`, `..`, and platform case without popping past root or variable segments.
function normalizeLexicalPath(value, caseInsensitive, isWin) {
  let s = value.replace(/\$\{(\w+)\}/g, '$$$1').replaceAll('\\', '/');
  let prefix = '';
  if (/^[A-Za-z]:\//.test(s)) {
    prefix = s.slice(0, 3);
    s = s.slice(3);
  } else if (s.startsWith('//')) {
    prefix = '//';
    s = s.slice(2);
  } else if (s.startsWith('/')) {
    prefix = '/';
    s = s.slice(1);
  }
  const stack = [];
  for (const seg of s.split('/')) {
    if (!seg || seg === '.') continue;
    if (seg === '..') {
      const top = stack[stack.length - 1];
      if (top && top !== '..' && !/[$`%]/.test(top)) {
        stack.pop();
      } else if (!prefix || (top && (top === '..' || /[$`%]/.test(top)))) {
        stack.push('..');
      }
      continue;
    }
    stack.push(seg);
  }
  let out = prefix + stack.join('/');
  if (out.length > 1 && !/^[A-Za-z]:\/$/.test(out)) out = out.replace(/\/+$/, '');
  if (caseInsensitive) {
    // On macOS (POSIX), shell variable names ($T vs $t) remain case-sensitive while filesystem segments do not.
    out = isWin
      ? out.toLowerCase()
      : out.replace(/(\$[A-Za-z_]\w*)|([^$]+)/g, (_, v, lit) => (v ? v : lit.toLowerCase()));
  }
  return out;
}

// Walk components left-to-right so symlinks (including dangling ones and symlinks before `..`)
// are resolved before appending non-existent remainders.
function resolveRealPath(rawPath, cwd, depth = 0) {
  if (depth > 40) return null;
  let cur;
  let segments;
  if (isAbsolute(rawPath)) {
    const parsed = parse(rawPath);
    cur = parsed.root;
    segments = rawPath.slice(parsed.root.length).split(/[\\/]+/).filter(Boolean);
  } else {
    cur = realPath(cwd || process.cwd());
    segments = rawPath.replaceAll('\\', '/').split('/').filter(Boolean);
  }
  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i];
    if (seg === '.') continue;
    if (seg === '..') {
      cur = dirname(cur);
      continue;
    }
    const candidate = join(cur, seg);
    const stat = lstatSync(candidate, { throwIfNoEntry: false });
    if (!stat) {
      cur = candidate;
      for (let j = i + 1; j < segments.length; j++) {
        const rest = segments[j];
        if (rest === '.') continue;
        if (rest === '..') {
          cur = dirname(cur);
          if (lstatSync(cur, { throwIfNoEntry: false })) {
            const remaining = segments.slice(j + 1);
            if (!remaining.length) return realPath(cur);
            return resolveRealPath(join(realPath(cur), ...remaining), cwd, depth + 1);
          }
        } else {
          cur = join(cur, rest);
        }
      }
      return cur;
    }
    if (stat.isSymbolicLink()) {
      try {
        cur = realpathSync.native(candidate);
      } catch {
        try {
          cur = realpathSync(candidate);
        } catch {
          let target;
          try {
            target = readlinkSync(candidate);
          } catch {
            return null;
          }
          const resolvedTarget = isAbsolute(target) ? target : join(cur, target);
          const next = resolveRealPath(resolvedTarget, cur, depth + 1);
          if (!next) return null;
          cur = next;
        }
      }
    } else {
      try {
        cur = realpathSync.native(candidate);
      } catch {
        cur = candidate;
      }
    }
  }
  return cur;
}

function canResolveOnHost(value) {
  return Boolean(value) && !hasUnexpandedVar(value) && !(WIN_ABS_RE.test(value) && process.platform !== 'win32');
}

function canonicalCompareKey(value, cwd, platform) {
  const isWin = platform === 'win32';
  const caseInsensitive = isWin || platform === 'darwin';
  if (!value) return '';
  if (canResolveOnHost(value)) {
    const resolved = resolveRealPath(value, cwd);
    if (!resolved) return null;
    return normalizeLexicalPath(resolved, caseInsensitive, isWin);
  }
  return normalizeLexicalPath(value, caseInsensitive, isWin);
}

function isolated(home, config, cwd, platform) {
  if (!home || !config) return false;
  const isWin = platform === 'win32';
  const caseInsensitive = isWin || platform === 'darwin';
  if (canResolveOnHost(home) && canResolveOnHost(config)) {
    const resolvedHome = resolveRealPath(home, cwd);
    const resolvedCfg = resolveRealPath(config, cwd);
    if (!resolvedHome || !resolvedCfg) return false;
    const root = normalizeLexicalPath(resolvedHome, caseInsensitive, isWin);
    const path = normalizeLexicalPath(resolvedCfg, caseInsensitive, isWin);
    const prefix = root.endsWith('/') ? root : root + '/';
    return path === root || path.startsWith(prefix);
  }
  const root = normalizeLexicalPath(home, caseInsensitive, isWin);
  const path = normalizeLexicalPath(config, caseInsensitive, isWin);
  if (!root) return false;
  if (path === root) return true;
  const prefix = root.endsWith('/') ? root : root + '/';
  if (!path.startsWith(prefix)) return false;
  const suffix = path.slice(prefix.length);
  return !suffix.split('/').includes('..') && !/[$`%]/.test(suffix);
}

function expandVars(rawWord, shellVars, env, isWin) {
  const trimmed = rawWord.trim();
  // Single-quoted strings do not expand variables in bash or PowerShell.
  if (trimmed.length >= 2 && trimmed[0] === "'" && trimmed[trimmed.length - 1] === "'") {
    return unquotePathWord(trimmed, isWin ? 'win32' : 'posix');
  }
  const unquoted = unquotePathWord(trimmed, isWin ? 'win32' : 'posix');
  return unquoted.replace(/\$env:([A-Za-z_]\w*)|\$\{([A-Za-z_]\w*)\}|\$([A-Za-z_]\w*)/gi, (match, psEnv, braced, bare) => {
    if (psEnv) {
      const val = getEnv(env, psEnv, true);
      return val === undefined ? match : String(val);
    }
    const name = braced || bare;
    if (name === 'MKTEMP') return match;
    if (Object.hasOwn(shellVars, name)) return shellVars[name];
    const val = getEnv(env, name, isWin);
    return val === undefined ? match : String(val);
  });
}

function stripWrappedAssignment(word) {
  if (/^['"][A-Za-z_]\w*=/.test(word)) {
    if (word.length >= 2 && word[0] === word[word.length - 1]) return word.slice(1, -1);
    return unquoteShellWord(word);
  }
  return word;
}

export function checkInstallIsolationEvent(ev, env = process.env, depth = 0, inherited = {}, options = {}) {
  if (!ev || !isShellTool(ev.toolName) || !ev.command || depth > 2) return null;
  const platform = options.platform || process.platform;
  const isWin = platform === 'win32';
  const homeKeys = isWin ? ['HOME', 'USERPROFILE'] : ['HOME'];
  const realHome = options.realHome ?? userInfo().homedir;
  let cwd = ev.cwd || process.cwd();
  let state = { ...inherited };
  const shellVars = {};
  for (const [k, v] of Object.entries(inherited)) {
    if (k !== 'clean' && typeof v === 'string') shellVars[k] = v;
  }

  // Keep command substitutions together across the shared segment splitter.
  const command = ev.command.replace(/\$\(mktemp\b[^)]*\)/g, '$MKTEMP');
  for (const segment of splitShellSegments(command)) {
    const trimmedSeg = segment.trim();

    // PowerShell `$env:VAR = value` (exported to child processes in the same command).
    const psEnvMatch = /^\$env:([A-Za-z_]\w*)\s*=\s*(.*)$/i.exec(trimmedSeg);
    if (psEnvMatch) {
      const canonicalKey = TRACKED_ENV_MAP.get(psEnvMatch[1].toLowerCase());
      const value = expandVars(psEnvMatch[2], shellVars, env, isWin);
      shellVars[psEnvMatch[1]] = value;
      if (canonicalKey) state[canonicalKey] = value;
      continue;
    }

    // PowerShell local variable `$T = value`.
    const psVarMatch = /^\$([A-Za-z_]\w*)\s*=\s*(.*)$/.exec(trimmedSeg);
    if (psVarMatch) {
      shellVars[psVarMatch[1]] = expandVars(psVarMatch[2], shellVars, env, isWin);
      continue;
    }

    // Windows cmd `set VAR=value` / `set "VAR=value"` (exported to child processes).
    const cmdSetMatch = /^set\s+(?:"([A-Za-z_]\w*)=([^"]*)"|([A-Za-z_]\w*)=(.*))$/i.exec(trimmedSeg);
    if (cmdSetMatch) {
      const rawKey = cmdSetMatch[1] || cmdSetMatch[3];
      const rawVal = cmdSetMatch[1] ? cmdSetMatch[2] : cmdSetMatch[4];
      const canonicalKey = TRACKED_ENV_MAP.get(rawKey.toLowerCase());
      const value = cmdSetMatch[1] ? rawVal : expandVars(rawVal, shellVars, env, isWin);
      shellVars[rawKey] = value;
      if (canonicalKey) state[canonicalKey] = value;
      continue;
    }

    // env accepts a quoted assignment as one argument, e.g. env "HOME=$T" ...
    const raw = tokenizeShellWords(segment).map(stripWrappedAssignment);
    const cleanRaw = dropRedirects(raw);
    const tokens = unwrapCommandTokens(cleanRaw);
    const exporting = tokens[0] === 'export';
    const prefixLen = Math.max(0, cleanRaw.length - tokens.length);
    const prefix = exporting ? cleanRaw : cleanRaw.slice(0, prefixLen);
    const rawCmd = cleanRaw[prefixLen] || '';
    let vars = { ...state };
    const localShellVars = { ...shellVars };
    const cmdEnvExtra = {};
    let usingEnv = false;
    for (const word of prefix) {
      if (/(^|\/)env$/.test(unquoteShellWord(word))) usingEnv = true;
      if (usingEnv && (word === '-i' || word === '--ignore-environment')) vars = { clean: true };
      const anyAssign = /^([A-Za-z_]\w*)=(.*)$/.exec(word);
      if (!anyAssign) continue;
      const [, rawKey, rawValue] = anyAssign;
      // Expand against shellVars from prior statements (matches POSIX word-expansion order before assignment).
      const value = expandVars(rawValue, shellVars, env, isWin);
      localShellVars[rawKey] = value;
      cmdEnvExtra[rawKey] = value;
      const tracked = TRACKED_ENV_MAP.get(rawKey.toLowerCase());
      if (!tracked || (rawKey !== tracked && !isWin)) continue;
      // Unexported config assignments in a preceding statement need not reach the installer.
      if (!exporting && !tokens.length && configs.includes(tracked)) continue;
      vars[tracked] = value;
    }
    if (exporting || !tokens.length) {
      state = vars;
      Object.assign(shellVars, localShellVars);
      continue;
    }
    if (tokens[0] === 'cd' && tokens[1] && !tokens[1].startsWith('-')) {
      const nextDir = expandVars(tokens[1], localShellVars, env, isWin);
      if (canResolveOnHost(nextDir)) cwd = resolveRealPath(nextDir, cwd) || resolve(cwd, nextDir);
      continue;
    }
    if (/^(sh|bash|zsh)$/.test(tokens[0])) {
      const arg = findShellCArg(tokens.slice(1));
      if (arg) {
        const innerEnv = vars.clean ? { ...cmdEnvExtra } : { ...env, ...cmdEnvExtra };
        const inner = checkInstallIsolationEvent(
          { ...ev, cwd, command: unquoteShellWord(arg) },
          innerEnv,
          depth + 1,
          vars,
          options
        );
        if (inner) return inner;
      }
    }
    if (!installs(tokens, rawCmd)) continue;
    if (vars.clean && !homeKeys.some(k => vars[k])) return unsetHomeReason;

    const realKey = canonicalCompareKey(realHome, cwd, platform);
    for (const key of homeKeys) {
      const value = vars[key] ?? (vars.clean ? undefined : getEnv(env, key, isWin));
      if (value === undefined) continue;
      const home = value === '~' || value === '$' + key || value === '${' + key + '}'
        ? state[key] || getEnv(env, key, isWin) || realHome
        : value;
      const homeKey = canonicalCompareKey(home, cwd, platform);
      if (homeKey && realKey && homeKey === realKey) continue;
      if (!home || !configs.every(k => {
        const cfg = vars[k] ?? (vars.clean ? undefined : getEnv(env, k, isWin));
        return cfg === undefined ? Boolean(vars.clean) : isolated(home, cfg, cwd, platform);
      })) return reason;
    }
  }
  return null;
}

function realPath(filePath) {
  try {
    return realpathSync.native(filePath);
  } catch {
    try {
      return realpathSync(filePath);
    } catch {
      return resolve(filePath);
    }
  }
}

if (process.argv[1] && realPath(process.argv[1]) === realPath(import.meta.filename)) {
  try {
    const ev = parseEvent(readHookPayload());
    const denial = checkInstallIsolationEvent(ev);
    if (denial) emitDeny(ev.isAntigravity, denial);
    else emitAllow();
  } catch {
    emitAllow();
  }
}
