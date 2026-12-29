#!/usr/bin/env node
// PreToolUse: changing HOME alone can leave a global skills install on a live profile.
import { realpathSync } from 'node:fs';
import { userInfo } from 'node:os';
import { resolve } from 'node:path';
import {
  dropRedirects, emitAllow, emitDeny, findShellCArg, isShellTool, parseEvent, readHookPayload,
  splitShellSegments, tokenizeShellWords, unquotePathWord, unquoteShellWord, unwrapCommandTokens,
} from './lib.mjs';

const configs = ['CLAUDE_CONFIG_DIR', 'CODEX_HOME', 'XDG_CONFIG_HOME'];
const reason = 'Blocked by Hanster guard-install-isolation. Use the install test runner, or env -i with a fresh home. Otherwise set CLAUDE_CONFIG_DIR, CODEX_HOME and XDG_CONFIG_HOME inside that home.';

function hasSkillsAdd(words) {
  return words.some((w, i) => /^skills(?:@\S+)?$/.test(w) && words[i + 1] === 'add');
}

function installs([bin, ...args], rawCmd = '') {
  const words = args.map(word => unquotePathWord(word));
  if (/(?:^|[\\/])scripts[\\/]install\.mjs$/.test(unquotePathWord(rawCmd))) return true;
  if (/^(?:node|bun)(?:\.exe)?$/.test(bin)) {
    return words.some(w => /(?:^|[\\/])scripts[\\/]install\.mjs$/.test(w)) ||
      words.some((w, i) => /[\\/]skills[\\/]bin[\\/]cli\.mjs$/.test(w) && words[i + 1] === 'add');
  }
  if (/^skills(?:\.cmd)?$/.test(bin)) return words[0] === 'add';
  if (/^(?:npx|bunx|pnpx)(?:\.cmd)?$/.test(bin)) return hasSkillsAdd(words);
  if (/^(?:pnpm|yarn)(?:\.cmd)?$/.test(bin) && words[0] === 'dlx') return hasSkillsAdd(words.slice(1));
  if (/^npm(?:\.cmd)?$/.test(bin) && words[0] === 'exec') return hasSkillsAdd(words.slice(1));
  return false;
}

// Compare symbolic roots too ($T and ${T}), without evaluating shell input.
function pathKey(value) {
  return value.replace(/\$\{(\w+)\}/g, '$$$1').replaceAll('\\', '/').replace(/\/+$/, '');
}

function isolated(home, config) {
  const root = pathKey(home);
  const path = pathKey(config);
  if (!root || !path.startsWith(root + '/')) return false;
  const suffix = path.slice(root.length + 1);
  return !suffix.split('/').includes('..') && !/[$`]/.test(suffix);
}

export function checkInstallIsolationEvent(ev, env = process.env, depth = 0, inherited = {}) {
  if (!ev || !isShellTool(ev.toolName) || !ev.command || depth > 2) return null;
  let state = { ...inherited };
  // Keep command substitutions together across the shared segment splitter.
  const command = ev.command.replace(/\$\(mktemp\b[^)]*\)/g, '$MKTEMP');
  for (const segment of splitShellSegments(command)) {
    // env accepts a quoted assignment as one argument, e.g. env "HOME=$T" ...
    const raw = tokenizeShellWords(segment).map(word =>
      /^['"][A-Za-z_]\w*=/.test(word) ? unquoteShellWord(word) : word
    );
    const cleanRaw = dropRedirects(raw);
    const tokens = unwrapCommandTokens(cleanRaw);
    const exporting = tokens[0] === 'export';
    const prefixLen = Math.max(0, cleanRaw.length - tokens.length);
    const prefix = exporting ? cleanRaw : cleanRaw.slice(0, prefixLen);
    const rawCmd = cleanRaw[prefixLen] || '';
    let vars = { ...state };
    let usingEnv = false;
    for (const word of prefix) {
      if (/(^|\/)env$/.test(unquoteShellWord(word))) usingEnv = true;
      if (usingEnv && (word === '-i' || word === '--ignore-environment')) vars = { clean: true };
      const match = /^(HOME|USERPROFILE|CLAUDE_CONFIG_DIR|CODEX_HOME|XDG_CONFIG_HOME)=(.*)$/.exec(word);
      if (!match) continue;
      const [, key, value] = match;
      // Unexported config assignments in a preceding statement need not reach the installer.
      if (!exporting && !tokens.length && configs.includes(key)) continue;
      vars[key] = unquotePathWord(value);
    }
    if (exporting || !tokens.length) {
      state = vars;
      continue;
    }
    if (/^(sh|bash|zsh)$/.test(tokens[0])) {
      const arg = findShellCArg(tokens.slice(1));
      if (arg && checkInstallIsolationEvent({ ...ev, command: unquoteShellWord(arg) }, env, depth + 1, vars)) return reason;
    }
    if (!installs(tokens, rawCmd)) continue;
    if (vars.clean && !vars.HOME && !vars.USERPROFILE) return reason;

    const real = pathKey(userInfo().homedir);
    for (const key of ['HOME', 'USERPROFILE']) {
      const value = vars[key] ?? (vars.clean ? undefined : env[key]);
      if (value === undefined) continue;
      const home = value === '~' || pathKey(value) === '$' + key ? state[key] || env[key] || real : value;
      if (pathKey(home) === real) continue;
      if (!home || !configs.every(k => {
        const cfg = vars[k] ?? (vars.clean ? undefined : env[k]);
        return cfg === undefined ? Boolean(vars.clean) : isolated(home, cfg);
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
