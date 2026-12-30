// Legacy shell tokenization, unquoting, and git invocation helpers still used by
// guard-delete-outside, guard-protected-push, and guard-secrets (plus shared quoting primitives for analyzer.mjs).
import { resolve } from 'node:path';

export function splitShellSegments(command) {
  const segments = [];
  let buf = '';
  let inSingle = false;
  let inAnsiSingle = false;
  let inDouble = false;
  let escaped = false;
  let atLineStart = true;

  for (let i = 0; i < command.length; i++) {
    const ch = command[i];
    const next = command[i + 1];
    if (escaped) {
      buf += ch;
      escaped = false;
      atLineStart = false;
      continue;
    }
    if (inAnsiSingle) {
      if (ch === '\\') {
        buf += ch;
        escaped = true;
      } else {
        if (ch === "'") inAnsiSingle = false;
        buf += ch;
      }
      atLineStart = false;
      continue;
    }
    if (ch === '\\' && !inSingle) {
      buf += ch;
      escaped = true;
      atLineStart = false;
      continue;
    }
    if (!inSingle && !inDouble && ch === '$' && next === "'") {
      inAnsiSingle = true;
      buf += "$'";
      i++;
      atLineStart = false;
      continue;
    }
    if (ch === "'" && !inDouble) {
      inSingle = !inSingle;
      buf += ch;
      atLineStart = false;
      continue;
    }
    if (ch === '"' && !inSingle) {
      inDouble = !inDouble;
      buf += ch;
      atLineStart = false;
      continue;
    }
    if (!inSingle && !inDouble) {
      // Only skip full-line leading comments with no command/substitution closers or double quotes on the line (fail-closed).
      if (ch === '#' && atLineStart) {
        const nl = command.indexOf('\n', i);
        const rest = nl < 0 ? command.slice(i + 1) : command.slice(i + 1, nl);
        if (!/[;|&`)}"]/.test(rest)) {
          if (nl < 0) break;
          i = nl - 1;
          continue;
        }
      }
      if (ch === ';' || ch === '\n') {
        if (buf.trim()) segments.push(buf.trim());
        buf = '';
        atLineStart = ch === '\n';
        continue;
      }
      // Pipes, background jobs, and subshells each start a new command; `2>&1`, `&>` and `>|` are redirects.
      const isRedirect = command[i - 1] === '>' || (ch === '&' && next === '>');
      if ((ch === '&' || ch === '|') && !isRedirect) {
        if (buf.trim()) segments.push(buf.trim());
        buf = '';
        if (next === ch) i++;
        atLineStart = false;
        continue;
      }
      if (ch === '(' || ch === ')' || ch === '`') {
        if (buf.trim()) segments.push(buf.trim());
        buf = '';
        atLineStart = false;
        continue;
      }
    }
    buf += ch;
    if (ch !== ' ' && ch !== '\t') atLineStart = false;
  }
  if (buf.trim()) segments.push(buf.trim());
  return segments;
}

const TRANSPARENT_WRAPPERS = new Set([
  'sudo', 'env', 'command', 'exec', 'time', 'timeout', 'nice', 'nohup', 'xargs',
]);
const RTK_PASSTHROUGH_SUBCOMMANDS = new Set(['bypass', 'proxy', 'err', 'summary']);
const SHELL_KEYWORDS = new Set(['if', 'then', 'elif', 'else', 'while', 'until', 'do', '{', '!']);
const WRAPPER_OPTION_WITH_VALUE = /^-[A-Za-z]*[uUgCsIa]$/;

// An absolute path, quotes, or a leading backslash still run the same program.
function commandName(token) {
  return token.replace(/^['"\\]+|['"]+$/g, '').replace(/^.*\//, '');
}

export function dropRedirects(tokens) {
  const out = [];
  for (let i = 0; i < tokens.length; i++) {
    if (/^(\d*|&)[<>]/.test(tokens[i])) {
      if (/^(\d*|&)[<>]+(?:&!?|[|!])?$/.test(tokens[i])) i++;
      continue;
    }
    out.push(tokens[i]);
  }
  return out;
}

export function unwrapCommandTokens(quotedTokens) {
  const rawTokens = dropRedirects(quotedTokens);
  let i = 0;
  while (i < rawTokens.length) {
    const tok = commandName(rawTokens[i]);
    if (SHELL_KEYWORDS.has(rawTokens[i]) || /^[A-Za-z_][A-Za-z0-9_]*=/.test(rawTokens[i])) {
      i++;
      continue;
    }
    if (tok === 'rtk') {
      i++;
      while (i < rawTokens.length && unquoteShellWord(rawTokens[i]).startsWith('-')) i++;
      const sub = i < rawTokens.length ? commandName(rawTokens[i]) : '';
      if (RTK_PASSTHROUGH_SUBCOMMANDS.has(sub)) {
        i++;
        continue;
      }
      if (sub === 'run') {
        i++;
        while (i < rawTokens.length) {
          const rawArg = rawTokens[i];
          const outer = stripOuterQuotes(rawArg);
          const splitSource = outer ?? rawArg;
          const arg = unquoteShellWord(rawArg);
          if (arg === '--') {
            i++;
            break;
          }
          if ((arg === '-c' || arg === '--command') && rawTokens[i + 1]) {
            return ['sh', '-c', rawTokens[i + 1]];
          }
          if (splitSource.startsWith('--command=')) {
            return ['sh', '-c', splitSource.slice('--command='.length)];
          }
          if (splitSource.startsWith('-c') && splitSource.length > 2) {
            return ['sh', '-c', splitSource[2] === '=' ? splitSource.slice(3) : splitSource.slice(2)];
          }
          if (arg === '--shell') {
            i += 2;
            continue;
          }
          if (arg.startsWith('-')) {
            i++;
            continue;
          }
          break;
        }
        continue;
      }
      continue;
    }
    if (TRANSPARENT_WRAPPERS.has(tok)) {
      i++;
      while (i < rawTokens.length && /^(-|\d+(\.\d+)?[smhd]?$)/.test(rawTokens[i])) {
        i += WRAPPER_OPTION_WITH_VALUE.test(rawTokens[i]) ? 2 : 1;
      }
      continue;
    }
    break;
  }
  const rest = rawTokens.slice(i);
  if (rest.length) rest[0] = commandName(rest[0]);
  return rest;
}

export const SHELL_WORD_RE = /(?:'[^']*'|"(?:\\.|[^"\\])*"|\\[\s\S]?|[^\s'"\\])+/g;

export function tokenizeShellWords(segment) {
  return segment.match(SHELL_WORD_RE) || [];
}

export function unquoteShellWord(word) {
  let out = '';
  let inSingle = false;
  let inDouble = false;
  let escaped = false;
  for (let i = 0; i < word.length; i++) {
    const ch = word[i];
    const next = word[i + 1];
    if (escaped) {
      out += ch;
      escaped = false;
      continue;
    }
    if (ch === '\\' && !inSingle) {
      if (!inDouble || next === '$' || next === '`' || next === '"' || next === '\\' || next === '\n') {
        escaped = true;
        continue;
      }
      out += ch;
      continue;
    }
    if (ch === "'" && !inDouble) {
      inSingle = !inSingle;
      continue;
    }
    if (ch === '"' && !inSingle) {
      inDouble = !inDouble;
      continue;
    }
    out += ch;
  }
  return out;
}

// Matches Windows-style paths (drive letters, UNC, relative .\ / ..\, PowerShell $env:NAME\, CMD %VAR%\, or home-var with backslash).
const WIN_PATH_RE =
  /^(?:[A-Za-z]:\\|[A-Za-z]:\/[^\n]*\\|\\\\|\.\.?\\|\$(?:env:[A-Za-z_][A-Za-z0-9_]*|\{env:[^}]+\})\\|%[A-Za-z_][A-Za-z0-9_()]*%\\|(?:~|\$(?:HOME|USERPROFILE)|\$\{(?:HOME|USERPROFILE)\})\\)/i;

function stripOuterQuotes(word) {
  if (
    word.length >= 2 &&
    ((word[0] === '"' && word[word.length - 1] === '"') || (word[0] === "'" && word[word.length - 1] === "'"))
  ) {
    return word.slice(1, -1);
  }
  return null;
}

function stripQuotesPreservingWinBackslash(word) {
  let out = '';
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < word.length; i++) {
    const ch = word[i];
    if (ch === "'" && !inDouble) {
      inSingle = !inSingle;
      continue;
    }
    if (ch === '"' && !inSingle) {
      inDouble = !inDouble;
      continue;
    }
    if (ch === '\\' && !inSingle && !inDouble && word[i + 1] === ' ') {
      out += ' ';
      i++;
      continue;
    }
    out += ch;
  }
  return out;
}

// Unquote a shell word once while preserving Windows-style path backslashes (drive, UNC, relative, $env:NAME\, %VAR%\, home\)
// and still unescaping POSIX escapes such as `foo\ bar`.
export function unquotePathWord(word, platform = process.platform) {
  if (!word) return '';
  const inner = stripOuterQuotes(word);
  if (platform === 'win32') return inner ?? word;
  if (WIN_PATH_RE.test(word)) return word.replace(/(?<!\\)\\ /g, ' ');
  if (inner !== null && WIN_PATH_RE.test(inner)) return inner;
  if (inner === null && (word.includes('"') || word.includes("'"))) {
    const unquotedWin = stripQuotesPreservingWinBackslash(word);
    if (WIN_PATH_RE.test(unquotedWin)) return unquotedWin;
  }
  return unquoteShellWord(word);
}

const SHELL_LONG_OPT_WITH_VALUE = new Set(['--rcfile', '--init-file']);

export function findShellCArg(args) {
  let hasC = false;
  for (let i = 0; i < args.length; i++) {
    const a = unquoteShellWord(args[i]);
    if (a === '--' || a === '-') {
      return hasC && i + 1 < args.length ? args[i + 1] : null;
    }
    if (!a.startsWith('-') && !a.startsWith('+')) {
      return hasC ? args[i] : null;
    }
    if (a.startsWith('--')) {
      if (SHELL_LONG_OPT_WITH_VALUE.has(a)) i++;
      continue;
    }
    const flags = a.slice(1);
    if (a.startsWith('-') && flags.includes('c')) hasC = true;
    if (/[oO]/.test(flags)) i++;
  }
  return null;
}

const GIT_OPTIONS_WITH_VALUE = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--config-env']);

export function parseGitInvocation(tokens, baseDir, resolveDir = (dir, base) => resolve(base, dir)) {
  if (tokens[0] !== 'git') return null;
  let gitCwd = baseDir;
  let workTree = '';
  let idx = 1;
  while (idx < tokens.length) {
    const rawTok = tokens[idx];
    const outer = stripOuterQuotes(rawTok);
    const splitSource = outer ?? rawTok;
    const eqIdx = splitSource.indexOf('=');
    const optName = eqIdx > 0 ? unquotePathWord(splitSource.slice(0, eqIdx)) : unquotePathWord(rawTok);
    if (!optName.startsWith('-')) break;
    if (optName === '--' && eqIdx < 0) {
      idx++;
      break;
    }
    if (optName === '-C' && eqIdx < 0 && tokens[idx + 1]) {
      gitCwd = resolveDir(unquotePathWord(tokens[idx + 1]), gitCwd) || gitCwd;
      idx += 2;
      continue;
    }
    if (optName === '-C' && eqIdx > 0) {
      const rawDir = unquotePathWord(splitSource.slice(eqIdx + 1));
      if (rawDir) gitCwd = resolveDir(rawDir, gitCwd) || gitCwd;
      idx++;
      continue;
    }
    if (optName.startsWith('-C') && optName.length > 2 && eqIdx < 0) {
      const rawDir = unquotePathWord(splitSource.slice(2));
      if (rawDir) gitCwd = resolveDir(rawDir, gitCwd) || gitCwd;
      idx++;
      continue;
    }
    if (optName === '--work-tree' && eqIdx < 0 && tokens[idx + 1]) {
      workTree = resolveDir(unquotePathWord(tokens[idx + 1]), gitCwd) || workTree;
      idx += 2;
      continue;
    }
    if (optName === '--work-tree' && eqIdx > 0) {
      const rawDir = unquotePathWord(splitSource.slice(eqIdx + 1));
      if (rawDir) workTree = resolveDir(rawDir, gitCwd) || workTree;
      idx++;
      continue;
    }
    idx += eqIdx < 0 && GIT_OPTIONS_WITH_VALUE.has(optName) ? 2 : 1;
  }
  const subcommand = idx < tokens.length ? unquotePathWord(tokens[idx]) : '';
  const rest = idx < tokens.length ? tokens.slice(idx + 1).map((t) => unquotePathWord(t)) : [];
  return { gitCwd, workTree, subcommand, rest };
}
