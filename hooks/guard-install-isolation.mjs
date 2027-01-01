#!/usr/bin/env node
// PreToolUse: changing HOME alone can leave a global skills install on a live profile.
// Uses the shared recursive shell analyzer (hooks/lib/analyzer.mjs) to inspect wrappers,
// pipelines, base64|sh, here-strings, eval, find -exec, xargs, local scripts, and inline code.
import { lstatSync, readlinkSync, realpathSync } from 'node:fs';
import { userInfo } from 'node:os';
import { dirname, isAbsolute, join, parse, resolve } from 'node:path';
import {
  analyzeShellCommand,
  analyzeWordExpansion,
  emitAllow,
  emitDeny,
  extractCodeCalls,
  extractRedirections,
  extractStringLiterals,
  findRuntimeScriptArg,
  findShellCArg,
  isMainModule,
  isShellTool,
  parseEvent,
  readHookPayload,
  tokenizeBalancedWords,
  unquotePathWord,
  unquoteShellWord,
  unwrapSegment,
} from './lib.mjs';

const MAX_DEPTH = 3;
const MAX_SCRIPT_BYTES = 256 * 1024;

const configs = ['CLAUDE_CONFIG_DIR', 'CODEX_HOME', 'XDG_CONFIG_HOME'];
const TRACKED_ENV_MAP = new Map(
  ['HOME', 'USERPROFILE', ...configs].map((k) => [k.toLowerCase(), k])
);
const WIN_ABS_RE = /^(?:[A-Za-z]:[\\/]|\\\\)/;
const INSTALL_SCRIPT_PATH_RE = /(?:^|[\\/])scripts[\\/]install\.mjs$/;
const SKILLS_CLI_PATH_RE = /[\\/]skills[\\/]bin[\\/]cli\.mjs$/;
// "skills" directly followed by "add", as shell words or as quoted list items. Prose or code using both words is not an install.
const INSTALL_MENTION_RE =
  /(?:scripts[\\/]install\.mjs|\bskills(?:@[^\s'"]+|[\\/]bin[\\/]cli\.mjs|\.(?:cmd|exe|ps1))?(?:[\s,\\'"]|--)+add\b)/i;
const HOME_OVERRIDE_HINT_RE = /\b(?:HOME|USERPROFILE)\s*=|\$env:(?:HOME|USERPROFILE)\b|\benv\s+(?:-\S*i\S*|--ignore-environment)\b/i;

const SHELL_BINS = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh', 'fish']);
const CMD_BINS = new Set(['cmd']);
const POWERSHELL_BINS = new Set(['pwsh', 'powershell']);
const CODE_RUNTIMES = new Set(['node', 'bun', 'deno', 'tsx', 'python', 'python3', 'ruby', 'perl']);
const RUBY_MULTIARG_CALLS = new Set([
  'spawn', 'popen', 'capture2', 'capture2e', 'capture3', 'popen2', 'popen2e', 'popen3',
]);

const reason =
  'Blocked by Hanster guard-install-isolation. Use the install test runner, or env -i with a fresh home. Otherwise set CLAUDE_CONFIG_DIR, CODEX_HOME and XDG_CONFIG_HOME inside that home.';
const unsetHomeReason =
  'Blocked by Hanster guard-install-isolation: HOME is unset under env -i and falls back to os.homedir() (the real profile), not a temp HOME. Set HOME to a fresh temp directory or use the install test runner.';
const depthExceededReason =
  `Blocked by Hanster guard-install-isolation: nested command/script chain exceeds maximum inspection depth (${MAX_DEPTH}) and cannot be verified for install isolation.`;

function unverifiedReason(label, problem) {
  return `Blocked by Hanster guard-install-isolation: cannot verify "${label}" (${problem}) for install isolation. Use the install test runner, or set CLAUDE_CONFIG_DIR, CODEX_HOME and XDG_CONFIG_HOME inside the temp home.`;
}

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
  const words = args.map((word) => unquotePathWord(word));
  if (INSTALL_SCRIPT_PATH_RE.test(unquotePathWord(rawCmd))) return true;
  if (/^(?:node|bun|deno|tsx)(?:\.exe)?$/i.test(bin)) {
    return (
      words.some((w) => INSTALL_SCRIPT_PATH_RE.test(w)) ||
      words.some((w, i) => SKILLS_CLI_PATH_RE.test(w) && words[i + 1] === 'add')
    );
  }
  if (/^skills(?:\.(?:cmd|exe|ps1))?$/i.test(bin)) {
    return words.find((w) => w !== '--') === 'add';
  }
  if (/^(?:npx|bunx|pnpx)(?:\.(?:cmd|exe|ps1))?$/i.test(bin)) return hasSkillsAdd(words);
  const subIdx = words.findIndex((w) => !w.startsWith('-'));
  const sub = subIdx >= 0 ? words[subIdx] : '';
  if (/^(?:pnpm|yarn)(?:\.(?:cmd|exe|ps1))?$/i.test(bin) && sub === 'dlx') return hasSkillsAdd(words.slice(subIdx + 1));
  if (/^npm(?:\.(?:cmd|exe|ps1))?$/i.test(bin) && (sub === 'exec' || sub === 'x')) return hasSkillsAdd(words.slice(subIdx + 1));
  return false;
}

function shouldSkipAnalyzedScript({ rawPath }) {
  return INSTALL_SCRIPT_PATH_RE.test(rawPath) || SKILLS_CLI_PATH_RE.test(rawPath);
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

function deleteEnvKey(env, key, isWin) {
  if (!env) return;
  delete env[key];
  if (isWin) {
    const lower = key.toLowerCase();
    for (const k of Object.keys(env)) {
      if (k.toLowerCase() === lower) delete env[k];
    }
  }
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
  const normalized = String(rawWord || '').trim().replace(/\$\(mktemp\b[^)]*\)/g, '$MKTEMP');
  // Single-quoted strings do not expand variables in bash or PowerShell.
  if (normalized.length >= 2 && normalized[0] === "'" && normalized[normalized.length - 1] === "'") {
    return unquotePathWord(normalized, isWin ? 'win32' : 'posix');
  }
  const unquoted = unquotePathWord(normalized, isWin ? 'win32' : 'posix');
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

function evaluateIsolation(vars, prevState, env, cwd, platform, realHome) {
  const isWin = platform === 'win32';
  const homeKeys = isWin ? ['HOME', 'USERPROFILE'] : ['HOME'];
  if (vars.clean && !homeKeys.some((k) => vars[k])) return unsetHomeReason;

  const realKey = canonicalCompareKey(realHome, cwd, platform);
  for (const key of homeKeys) {
    const value = vars[key] ?? (vars.clean ? undefined : getEnv(env, key, isWin));
    if (value === undefined) continue;
    const home =
      value === '~' || value === '$' + key || value === '${' + key + '}'
        ? prevState[key] || getEnv(env, key, isWin) || realHome
        : value;
    const homeKey = canonicalCompareKey(home, cwd, platform);
    if (homeKey && realKey && homeKey === realKey) continue;
    if (
      !home ||
      !configs.every((k) => {
        const cfg = vars[k] ?? (vars.clean ? undefined : getEnv(env, k, isWin));
        return cfg === undefined ? Boolean(vars.clean) : isolated(home, cfg, cwd, platform);
      })
    ) {
      return reason;
    }
  }
  return null;
}

function extractStaticXargsText(seg) {
  if (seg.pipedText !== null && seg.pipedText !== undefined) {
    return { static: true, text: seg.pipedText };
  }
  if (seg.upstreamStages.length !== 1) return { static: false, text: '' };
  const upRedir = extractRedirections(tokenizeBalancedWords(seg.upstreamStages[0]));
  const upUnwrapped = unwrapSegment(upRedir.cleanWords);
  if (!upUnwrapped || (upUnwrapped.cmd !== 'echo' && upUnwrapped.cmd !== 'printf')) {
    return { static: false, text: '' };
  }
  if (
    upRedir.inputFiles.length ||
    upRedir.hereStrings.length ||
    upRedir.processSubInputs.length ||
    upRedir.hasDanglingInput
  ) {
    return { static: false, text: '' };
  }
  let payloadArgs = upUnwrapped.rawArgs;
  if (upUnwrapped.cmd === 'echo') {
    let idx = 0;
    while (idx < payloadArgs.length && /^-[neE]+$/.test(unquoteShellWord(payloadArgs[idx]))) {
      if (unquoteShellWord(payloadArgs[idx]).includes('e')) return { static: false, text: '' };
      idx++;
    }
    payloadArgs = payloadArgs.slice(idx);
  } else {
    if (!payloadArgs.length) return { static: true, text: '' };
    const fmt = unquoteShellWord(payloadArgs[0]);
    if (/\\(?:[0-7]|x|u|U)/.test(fmt) || /%[^%sn]/.test(fmt)) return { static: false, text: '' };
  }
  for (const a of payloadArgs) {
    const exp = analyzeWordExpansion(a);
    if (exp.hasCmdSubst || exp.hasVarExp) return { static: false, text: '' };
  }
  return { static: true, text: payloadArgs.map(unquoteShellWord).join(' ') };
}

function expandXargsArgs(seg) {
  if (!seg.wrappers.includes('xargs') || !seg.isPipedIn) {
    return { static: true, args: seg.args };
  }
  const upstream = extractStaticXargsText(seg);
  if (!upstream.static) return { static: false, args: seg.args };
  const extraTokens = tokenizeBalancedWords(upstream.text).map((t) => unquotePathWord(t));
  if (!extraTokens.length) return { static: true, args: seg.args };
  if (seg.args.some((a) => a.includes('{}'))) {
    const replaced = [];
    for (const a of seg.args) {
      if (a === '{}') replaced.push(...extraTokens);
      else replaced.push(a.replaceAll('{}', extraTokens.join(' ')));
    }
    return { static: true, args: replaced };
  }
  return { static: true, args: [...seg.args, ...extraTokens] };
}

function codeCallOptions(runtime = '', filePath = '', content = '') {
  const rt = String(runtime || '').toLowerCase();
  const ext = String(filePath || '').toLowerCase();
  const isRuby = rt === 'ruby' || /\.rb$/.test(ext) || /^#![^\n]*\bruby\b/.test(content);
  const isPerl = rt === 'perl' || /\.pl$/.test(ext) || /^#![^\n]*\bperl\b/.test(content);
  return {
    allowBacktickExec: isRuby || isPerl,
    allowPercentX: isRuby,
    allowPerlQx: isPerl,
    allowPerlOpen: isPerl,
  };
}

function scanBalancedBraces(src, openIdx) {
  let depth = 1;
  let s1 = false;
  let s2 = false;
  let s3 = false;
  let esc = false;
  for (let i = openIdx + 1; i < src.length; i++) {
    const ch = src[i];
    if (esc) {
      esc = false;
      continue;
    }
    if (s1 || s2 || s3) {
      if (ch === '\\') {
        esc = true;
        continue;
      }
      if (s1 && ch === "'") s1 = false;
      else if (s2 && ch === '"') s2 = false;
      else if (s3 && ch === '`') s3 = false;
      continue;
    }
    if (ch === "'") s1 = true;
    else if (ch === '"') s2 = true;
    else if (ch === '`') s3 = true;
    else if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) return src.slice(openIdx + 1, i);
    }
  }
  return null;
}

function extractCodeEnv(body, ctx, callName) {
  const isWin = ctx.platform === 'win32';
  let envBlock = null;
  let forceInherit = false;

  // Ruby leading env hash: system({"HOME" => "/tmp/test"}, "node", "scripts/install.mjs")
  const leadingBrace = /^\s*\{/.exec(body);
  if (leadingBrace && (callName === 'system' || callName === 'exec' || RUBY_MULTIARG_CALLS.has(callName))) {
    envBlock = scanBalancedBraces(body, leadingBrace.index + leadingBrace[0].length - 1);
    forceInherit = true;
  }

  if (envBlock === null) {
    const envAssign = /\benv\s*[:=]\s*(?:Object\.assign\s*\(\s*\{\s*\}\s*,\s*process\.env\s*,\s*)?\{/.exec(body);
    if (envAssign) {
      const bracePos = envAssign.index + envAssign[0].length - 1;
      envBlock = scanBalancedBraces(body, bracePos);
      if (/Object\.assign\s*\(\s*\{\s*\}\s*,\s*process\.env/.test(envAssign[0])) forceInherit = true;
    }
  }

  if (envBlock === null) {
    return { vars: ctx.vars, prevState: ctx.prevState, env: ctx.env };
  }

  const inheritsParent =
    forceInherit ||
    (callName === 'Command' && !/\bclearEnv\s*:\s*true\b/.test(body)) ||
    /\.\.\.\s*(?:process|Bun)\.env\b|\.\.\.\s*Deno\.env\.toObject\s*\(|\*\*\s*os\.environ\b|os\.environ\.copy\s*\(/.test(envBlock);

  const nextVars = inheritsParent ? { ...ctx.vars } : { clean: true };
  const nextEnv = inheritsParent ? { ...ctx.env } : {};

  const entryRe =
    /(?:['"]([A-Za-z_]\w*)['"]|\b([A-Za-z_]\w*)\b)\s*(?::|=>)\s*(?:'((?:\\.|[^'\\])*)'|"((?:\\.|[^"\\])*)"|`((?:\\.|[^`\\])*)`|([^,}\n]+))/g;
  for (const m of envBlock.matchAll(entryRe)) {
    const rawKey = m[1] || m[2];
    const tracked = TRACKED_ENV_MAP.get(rawKey.toLowerCase());
    if (!tracked || (rawKey !== tracked && !isWin)) continue;
    const strVal = m[3] ?? m[4] ?? m[5];
    if (strVal !== undefined) {
      nextVars[tracked] = strVal;
      nextEnv[tracked] = strVal;
    } else {
      const expr = (m[6] || '').trim();
      if (/^(?:undefined|None|nil)$/.test(expr)) {
        delete nextVars[tracked];
        deleteEnvKey(nextEnv, tracked, isWin);
      } else if (expr) {
        nextVars[tracked] = `$${expr.replace(/[^A-Za-z0-9_]/g, '_')}`;
        nextEnv[tracked] = nextVars[tracked];
      }
    }
  }

  return { vars: nextVars, prevState: ctx.vars, env: nextEnv };
}

function checkCodeArgv(rawBin, rawArgs, ctx) {
  const isWin = ctx.platform === 'win32';
  const assignments = [];
  const envMeta = { clean: false, unset: [] };
  const unwrapped = unwrapSegment([rawBin, ...rawArgs], assignments, envMeta);
  if (!unwrapped) return null;

  let vars = envMeta.clean ? { clean: true } : { ...ctx.vars };
  const localEnv = envMeta.clean ? {} : { ...ctx.env };
  const localShellVars = { ...ctx.shellVars };
  for (const u of envMeta.unset) {
    const tracked = TRACKED_ENV_MAP.get(u.toLowerCase());
    if (tracked && (u === tracked || isWin)) delete vars[tracked];
    deleteEnvKey(localEnv, u, isWin);
  }
  for (const [rawKey, rawValue] of assignments) {
    const value = expandVars(rawValue, localShellVars, localEnv, isWin);
    localShellVars[rawKey] = value;
    localEnv[rawKey] = value;
    const tracked = TRACKED_ENV_MAP.get(rawKey.toLowerCase());
    if (tracked && (rawKey === tracked || isWin)) vars[tracked] = value;
  }

  if (installs([unwrapped.cmd, ...unwrapped.args], unwrapped.rawCmd)) {
    return evaluateIsolation(vars, ctx.prevState, localEnv, ctx.cwd, ctx.platform, ctx.realHome);
  }
  if (SHELL_BINS.has(unwrapped.cmd)) {
    const cArg = findShellCArg(unwrapped.rawArgs);
    if (cArg) {
      return checkCommandText(unquoteShellWord(cArg), {
        ...ctx,
        vars,
        prevState: ctx.vars,
        env: localEnv,
        shellVars: localShellVars,
        depth: ctx.depth + 1,
      });
    }
  }
  if (POWERSHELL_BINS.has(unwrapped.cmd) || CMD_BINS.has(unwrapped.cmd)) {
    const joined = [rawBin, ...rawArgs].join(' ');
    return checkCommandText(joined, {
      ...ctx,
      vars,
      prevState: ctx.vars,
      env: localEnv,
      shellVars: localShellVars,
      depth: ctx.depth + 1,
    });
  }
  if (CODE_RUNTIMES.has(unwrapped.cmd)) {
    const rt = findRuntimeScriptArg(unwrapped.cmd, unwrapped.rawArgs);
    if (rt?.kind === 'eval') {
      return scanCodeText(rt.code, {
        ...ctx,
        vars,
        prevState: ctx.vars,
        env: localEnv,
        shellVars: localShellVars,
        depth: ctx.depth + 1,
        codeOpts: codeCallOptions(unwrapped.cmd, '', rt.code),
      });
    }
  }
  return null;
}

function scanCodeText(code, ctx) {
  if (!code) return null;
  if (ctx.depth > MAX_DEPTH) return depthExceededReason;

  for (const { name, body } of extractCodeCalls(code, ctx.codeOpts)) {
    if (name === 'backtick' || name === 'percentX' || name === 'qx') {
      if (body) {
        const hit = checkCommandText(body, { ...ctx, depth: ctx.depth + 1 });
        if (hit) return hit;
      }
      continue;
    }

    const envCtx = extractCodeEnv(body, ctx, name);
    const nextCtx = { ...ctx, ...envCtx };

    if (name === 'perlOpen') {
      const strs = extractStringLiterals(body);
      if (strs.length >= 2 && (strs[0] === '-|' || strs[0] === '|-')) {
        if (strs.length >= 3) {
          const hit = checkCodeArgv(strs[1], strs.slice(2), nextCtx);
          if (hit) return hit;
        }
        if (strs[1]) {
          const hit = checkCommandText(strs[1], { ...nextCtx, depth: ctx.depth + 1 });
          if (hit) return hit;
        }
      } else if (strs.length >= 1 && (/\|\s*$/.test(strs[0]) || /^\s*\|/.test(strs[0]))) {
        const cmd = strs[0].replace(/^\s*\|\s*|\s*\|\s*$/g, '').trim();
        if (cmd) {
          const hit = checkCommandText(cmd, { ...nextCtx, depth: ctx.depth + 1 });
          if (hit) return hit;
        }
      }
      continue;
    }

    if (name === 'exec' || name === 'execSync' || name === 'system') {
      const effectiveBody = body.replace(/^\s*\{[^{}]*\}\s*,\s*/, '');
      const firstStr = effectiveBody.match(/^\s*(?:'((?:\\.|[^'\\])*)'|"((?:\\.|[^"\\])*)"|`((?:\\.|[^`\\])*)`)/);
      const cmdStr = firstStr ? (firstStr[1] ?? firstStr[2] ?? firstStr[3] ?? '') : '';
      if (name === 'system' || name === 'exec') {
        const allStrs = extractStringLiterals(effectiveBody.split(/,\s*\{/)[0]);
        if (allStrs.length >= 2) {
          const hit = checkCodeArgv(allStrs[0], allStrs.slice(1), nextCtx);
          if (hit) return hit;
        }
      }
      if (cmdStr) {
        const hit = checkCommandText(cmdStr, { ...nextCtx, depth: ctx.depth + 1 });
        if (hit) return hit;
      }
      continue;
    }

    if (name === 'Command') {
      const denoCmd = body.match(/^\s*(?:'([^']+)'|"([^"]+)"|`([^`]+)`)\s*,\s*\{[\s\S]*?\bargs\s*:\s*\[([^\]]*)\]/);
      if (denoCmd) {
        const bin = denoCmd[1] ?? denoCmd[2] ?? denoCmd[3] ?? '';
        const argList = extractStringLiterals(denoCmd[4]);
        const hit = checkCodeArgv(bin, argList, nextCtx);
        if (hit) return hit;
        continue;
      }
    }

    const effectiveBody = RUBY_MULTIARG_CALLS.has(name)
      ? body.replace(/^\s*\{[^{}]*\}\s*,\s*/, '')
      : body;

    const arrayArg = effectiveBody.match(/^\s*\[([^\]]*)\]/);
    if (arrayArg) {
      const parts = extractStringLiterals(arrayArg[1]);
      if (parts.length) {
        const hit = checkCodeArgv(parts[0], parts.slice(1), nextCtx);
        if (hit) return hit;
        if (RUBY_MULTIARG_CALLS.has(name) && parts.length === 2) {
          const restStrs = extractStringLiterals(effectiveBody.slice(arrayArg[0].length));
          if (restStrs.length) {
            const pairHit = checkCodeArgv(parts[0], restStrs, nextCtx);
            if (pairHit) return pairHit;
          }
        }
      }
      continue;
    }

    const binAndArray = effectiveBody.match(/^\s*(?:'([^']+)'|"([^"]+)"|`([^`]+)`)\s*,\s*\[([^\]]*)\]/);
    if (binAndArray) {
      const bin = binAndArray[1] ?? binAndArray[2] ?? binAndArray[3] ?? '';
      const argList = extractStringLiterals(binAndArray[4]);
      const hit = checkCodeArgv(bin, argList, nextCtx);
      if (hit) return hit;
      continue;
    }

    if (RUBY_MULTIARG_CALLS.has(name)) {
      const allStrs = extractStringLiterals(effectiveBody);
      if (allStrs.length >= 2) {
        const hit = checkCodeArgv(allStrs[0], allStrs.slice(1), nextCtx);
        if (hit) return hit;
      }
      const firstStr = effectiveBody.match(/^\s*(?:'((?:\\.|[^'\\])*)'|"((?:\\.|[^"\\])*)"|`((?:\\.|[^`\\])*)`)/);
      const cmdStr = firstStr ? (firstStr[1] ?? firstStr[2] ?? firstStr[3] ?? '') : '';
      if (cmdStr) {
        const hit = checkCommandText(cmdStr, { ...nextCtx, depth: ctx.depth + 1 });
        if (hit) return hit;
      }
      continue;
    }

    const firstStr = effectiveBody.match(/^\s*(?:'((?:\\.|[^'\\])*)'|"((?:\\.|[^"\\])*)"|`((?:\\.|[^`\\])*)`)/);
    if (firstStr && (name === 'run' || name === 'Popen' || name === 'call' || name === 'check_call' || name === 'check_output')) {
      const cmdStr = firstStr[1] ?? firstStr[2] ?? firstStr[3] ?? '';
      if (cmdStr) {
        const hit = checkCommandText(cmdStr, { ...nextCtx, depth: ctx.depth + 1 });
        if (hit) return hit;
      }
    }
  }
  return null;
}

function checkCommandText(command, ctx) {
  if (!command) return null;
  if (ctx.depth > MAX_DEPTH) return depthExceededReason;

  const isWin = ctx.platform === 'win32';
  const analysis = analyzeShellCommand(command, {
    cwd: ctx.cwd,
    maxDepth: MAX_DEPTH,
    maxScriptBytes: MAX_SCRIPT_BYTES,
    scriptDir: ctx.scriptDir || '',
    sourceLabel: ctx.sourceLabel || '',
    depth: ctx.depth,
    includeAssignments: true,
    shouldSkipScript: shouldSkipAnalyzedScript,
  });

  const baseDepth = ctx.depth;
  const scopeStack = [
    {
      state: { ...ctx.vars },
      shellVars: { ...ctx.shellVars },
      env: { ...ctx.env },
      cwd: ctx.cwd,
    },
  ];
  let lastChildScope = {
    state: { ...ctx.vars },
    shellVars: { ...ctx.shellVars },
    env: { ...ctx.env },
    cwd: ctx.cwd,
  };
  let sawUnsafeHome = Boolean(
    evaluateIsolation(ctx.vars, ctx.prevState, ctx.env, ctx.cwd, ctx.platform, ctx.realHome)
  );
  const scannedHeredocs = new Set();

  for (const seg of analysis.segments) {
    const relDepth = Math.max(0, seg.depth - baseDepth);
    while (scopeStack.length - 1 > relDepth) scopeStack.pop();
    while (scopeStack.length - 1 < relDepth) {
      const childCwd =
        seg.cwd && seg.cwd !== lastChildScope.cwd
          ? canResolveOnHost(seg.cwd)
            ? resolveRealPath(seg.cwd, lastChildScope.cwd) || seg.cwd
            : seg.cwd
          : lastChildScope.cwd;
      scopeStack.push({
        state: { ...lastChildScope.state },
        shellVars: { ...lastChildScope.shellVars },
        env: { ...lastChildScope.env },
        cwd: childCwd,
      });
    }
    const scope = scopeStack[scopeStack.length - 1];

    const trimmedStage = (seg.stageText || '').trim();

    // PowerShell `$env:VAR = value` (exported to child processes in the same scope).
    const psEnvMatch = /^\$env:([A-Za-z_]\w*)\s*=\s*(.*)$/i.exec(trimmedStage);
    if (psEnvMatch) {
      const canonicalKey = TRACKED_ENV_MAP.get(psEnvMatch[1].toLowerCase());
      const value = expandVars(psEnvMatch[2], scope.shellVars, scope.env, isWin);
      scope.shellVars[psEnvMatch[1]] = value;
      if (canonicalKey) scope.state[canonicalKey] = value;
      if (evaluateIsolation(scope.state, scope.state, scope.env, scope.cwd, ctx.platform, ctx.realHome)) {
        sawUnsafeHome = true;
      }
      lastChildScope = {
        state: { ...scope.state },
        shellVars: { ...scope.shellVars },
        env: { ...scope.env },
        cwd: scope.cwd,
      };
      continue;
    }

    // PowerShell local variable `$T = value`.
    const psVarMatch = /^\$([A-Za-z_]\w*)\s*=\s*(.*)$/.exec(trimmedStage);
    if (psVarMatch) {
      scope.shellVars[psVarMatch[1]] = expandVars(psVarMatch[2], scope.shellVars, scope.env, isWin);
      lastChildScope = {
        state: { ...scope.state },
        shellVars: { ...scope.shellVars },
        env: { ...scope.env },
        cwd: scope.cwd,
      };
      continue;
    }

    // Windows cmd `set VAR=value` / `set "VAR=value"` (exported to child processes).
    const cmdSetMatch = /^set\s+(?:"([A-Za-z_]\w*)=([^"]*)"|([A-Za-z_]\w*)=(.*))$/i.exec(trimmedStage);
    if (cmdSetMatch) {
      const rawKey = cmdSetMatch[1] || cmdSetMatch[3];
      const rawVal = cmdSetMatch[1] ? cmdSetMatch[2] : cmdSetMatch[4];
      const canonicalKey = TRACKED_ENV_MAP.get(rawKey.toLowerCase());
      const value = cmdSetMatch[1] ? rawVal : expandVars(rawVal, scope.shellVars, scope.env, isWin);
      scope.shellVars[rawKey] = value;
      if (canonicalKey) scope.state[canonicalKey] = value;
      if (evaluateIsolation(scope.state, scope.state, scope.env, scope.cwd, ctx.platform, ctx.realHome)) {
        sawUnsafeHome = true;
      }
      lastChildScope = {
        state: { ...scope.state },
        shellVars: { ...scope.shellVars },
        env: { ...scope.env },
        cwd: scope.cwd,
      };
      continue;
    }

    const exporting = seg.cmd === 'export';
    const unsetting = seg.cmd === 'unset';
    const isAssignOnly = Boolean(seg.isAssignmentOnly);
    let vars = seg.envClean ? { clean: true } : { ...scope.state };
    const localShellVars = { ...scope.shellVars };
    const baseEnv = seg.envClean ? {} : { ...scope.env };
    const localEnv = seg.envClean ? {} : { ...scope.env };

    if (Array.isArray(seg.envUnset) && seg.envUnset.length) {
      for (const u of seg.envUnset) {
        const tracked = TRACKED_ENV_MAP.get(u.toLowerCase());
        if (tracked && (u === tracked || isWin)) delete vars[tracked];
        deleteEnvKey(baseEnv, u, isWin);
        deleteEnvKey(localEnv, u, isWin);
      }
    }

    const applyAssignments = (pairs, isExportStmt, isBareStmt) => {
      for (const [rawKey, rawValue] of pairs) {
        // Expand against prior scope.shellVars (matches POSIX word-expansion order before assignment).
        const value = expandVars(rawValue, scope.shellVars, scope.env, isWin);
        localShellVars[rawKey] = value;
        localEnv[rawKey] = value;
        const tracked = TRACKED_ENV_MAP.get(rawKey.toLowerCase());
        if (!tracked || (rawKey !== tracked && !isWin)) continue;
        // Unexported config assignments in a preceding bare statement need not reach the installer.
        if (!isExportStmt && isBareStmt && configs.includes(tracked)) continue;
        vars[tracked] = value;
      }
    };

    if (Array.isArray(seg.assignments) && seg.assignments.length) {
      applyAssignments(seg.assignments, exporting, isAssignOnly);
    }

    if (exporting) {
      const exportPairs = [];
      for (const rawArg of seg.rawArgs) {
        const stripped = stripWrappedAssignment(rawArg);
        if (stripped.startsWith('-')) continue;
        const m = /^([A-Za-z_]\w*)=(.*)$/.exec(stripped);
        if (m) {
          exportPairs.push([m[1], m[2]]);
        } else if (/^[A-Za-z_]\w*$/.test(stripped) && Object.hasOwn(localShellVars, stripped)) {
          const tracked = TRACKED_ENV_MAP.get(stripped.toLowerCase());
          if (tracked && (stripped === tracked || isWin)) {
            vars[tracked] = localShellVars[stripped];
            localEnv[tracked] = localShellVars[stripped];
          }
        }
      }
      applyAssignments(exportPairs, true, false);
    }

    if (unsetting) {
      for (const rawArg of seg.rawArgs) {
        const name = unquoteShellWord(rawArg);
        if (!name || name.startsWith('-')) continue;
        delete localShellVars[name];
        deleteEnvKey(localEnv, name, isWin);
        const tracked = TRACKED_ENV_MAP.get(name.toLowerCase());
        if (tracked && (name === tracked || isWin)) delete vars[tracked];
      }
      scope.state = vars;
      scope.shellVars = localShellVars;
      scope.env = localEnv;
      lastChildScope = {
        state: { ...scope.state },
        shellVars: { ...scope.shellVars },
        env: { ...scope.env },
        cwd: scope.cwd,
      };
      continue;
    }

    if (exporting || isAssignOnly) {
      scope.state = vars;
      scope.shellVars = localShellVars;
      if (exporting) scope.env = localEnv;
      if (evaluateIsolation(scope.state, scope.state, scope.env, scope.cwd, ctx.platform, ctx.realHome)) {
        sawUnsafeHome = true;
      }
      lastChildScope = {
        state: { ...scope.state },
        shellVars: { ...scope.shellVars },
        env: { ...scope.env },
        cwd: scope.cwd,
      };
      continue;
    }

    if (seg.cmd === 'cd' && seg.rawArgs[0] && !unquoteShellWord(seg.rawArgs[0]).startsWith('-')) {
      const nextDir = expandVars(seg.rawArgs[0], localShellVars, localEnv, isWin);
      if (canResolveOnHost(nextDir)) {
        scope.cwd = resolveRealPath(nextDir, scope.cwd) || resolve(scope.cwd, nextDir);
      }
      lastChildScope = {
        state: { ...scope.state },
        shellVars: { ...scope.shellVars },
        env: { ...scope.env },
        cwd: scope.cwd,
      };
      continue;
    }

    const segCwd = scope.cwd;
    const segIsolationDenial = evaluateIsolation(vars, scope.state, baseEnv, segCwd, ctx.platform, ctx.realHome);
    if (segIsolationDenial) sawUnsafeHome = true;

    lastChildScope = {
      state: { ...vars },
      shellVars: { ...localShellVars },
      env: { ...localEnv },
      cwd: segCwd,
    };

    const xargsInfo = expandXargsArgs(seg);
    const invokesInstall =
      installs([seg.cmd, ...xargsInfo.args], seg.rawCmd) ||
      seg.scripts.some(
        (s) =>
          INSTALL_SCRIPT_PATH_RE.test(s.path) ||
          INSTALL_SCRIPT_PATH_RE.test(s.rawPath) ||
          ((SKILLS_CLI_PATH_RE.test(s.path) || SKILLS_CLI_PATH_RE.test(s.rawPath)) &&
            (s.extraArgs || []).map((w) => unquotePathWord(w)).find((w) => w !== '--') === 'add')
      );
    if (invokesInstall) {
      if (segIsolationDenial) return segIsolationDenial;
    } else if (!xargsInfo.static && segIsolationDenial) {
      return unverifiedReason(`pipe -> xargs ${seg.cmd}`, 'piped xargs arguments cannot be statically determined');
    }

    if (segIsolationDenial) {
      const badScript = seg.scripts.find((s) => !s.verified && !s.isNativeBinary && !s.isBareNonFileToken);
      if (badScript) {
        if (badScript.status === 'too-deep') return depthExceededReason;
        return unverifiedReason(badScript.rawPath, badScript.reason);
      }
    }

    if (seg.inlineCode && !seg.inlineCode.hasCmdSubst) {
      const hit = scanCodeText(seg.inlineCode.code, {
        ...ctx,
        cwd: segCwd,
        vars,
        prevState: scope.state,
        shellVars: localShellVars,
        env: localEnv,
        depth: seg.depth + 1,
        codeOpts: codeCallOptions(seg.inlineCode.runtime, '', seg.inlineCode.code),
      });
      if (hit) return hit;
    }

    for (const script of seg.scripts) {
      if (script.status === 'ok' && script.isCode) {
        const hit = scanCodeText(script.content, {
          ...ctx,
          cwd: segCwd,
          scriptDir: dirname(script.path),
          sourceLabel: script.rawPath,
          vars,
          prevState: scope.state,
          shellVars: localShellVars,
          env: localEnv,
          depth: script.depth + 1,
          codeOpts: codeCallOptions(seg.cmd, script.path, script.content),
        });
        if (hit) return hit;
      }
    }

    for (const hd of seg.heredocs || []) {
      scannedHeredocs.add(hd);
      if (!hd.isNonExec && hd.isCode) {
        const hit = scanCodeText(hd.body, {
          ...ctx,
          cwd: segCwd,
          sourceLabel: hd.targetFile || 'heredoc',
          vars,
          prevState: scope.state,
          shellVars: localShellVars,
          env: localEnv,
          depth: hd.depth + 1,
          codeOpts: codeCallOptions(hd.cmd, hd.targetFile, hd.body),
        });
        if (hit) return hit;
      }
    }
  }

  for (const hd of analysis.heredocs) {
    if (scannedHeredocs.has(hd)) continue;
    if (!hd.isNonExec && hd.isCode) {
      const hit = scanCodeText(hd.body, {
        ...ctx,
        sourceLabel: hd.targetFile || 'heredoc',
        depth: hd.depth + 1,
        codeOpts: codeCallOptions(hd.cmd, hd.targetFile, hd.body),
      });
      if (hit) return hit;
    }
  }

  const mentionsInstallOrHome = (text) =>
    Boolean(text) && (INSTALL_MENTION_RE.test(text) || HOME_OVERRIDE_HINT_RE.test(text));
  const anyScriptMentionsInstallOrHome = analysis.scripts.some(
    (s) => s.status === 'ok' && mentionsInstallOrHome(s.content)
  );

  for (const item of analysis.unverified) {
    if (item.kind === 'too-deep') {
      if (sawUnsafeHome || mentionsInstallOrHome(command) || anyScriptMentionsInstallOrHome) {
        return depthExceededReason;
      }
      continue;
    }
    if (sawUnsafeHome || INSTALL_MENTION_RE.test(command)) {
      return unverifiedReason(item.label, item.reason);
    }
  }

  return null;
}

export function checkInstallIsolationEvent(ev, env = process.env, depth = 0, inherited = {}, options = {}) {
  if (!ev || !isShellTool(ev.toolName) || !ev.command) return null;
  if (depth > MAX_DEPTH) return depthExceededReason;
  const platform = options.platform || process.platform;
  const realHome = options.realHome ?? userInfo().homedir;
  const cwd = ev.cwd || process.cwd();
  const shellVars = {};
  for (const [k, v] of Object.entries(inherited)) {
    if (k !== 'clean' && typeof v === 'string') shellVars[k] = v;
  }
  return checkCommandText(ev.command, {
    cwd,
    platform,
    realHome,
    env: env || {},
    vars: { ...inherited },
    prevState: { ...inherited },
    shellVars,
    depth,
    scriptDir: '',
    sourceLabel: '',
  });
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

if (isMainModule(import.meta.url)) {
  try {
    const ev = parseEvent(readHookPayload());
    const denial = checkInstallIsolationEvent(ev);
    if (denial) emitDeny(ev.isAntigravity, denial);
    else emitAllow();
  } catch {
    emitAllow();
  }
}
