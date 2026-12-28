#!/usr/bin/env node
// PreToolUse guardrail: blocks reading or printing dotenv files, SSH private keys, and credential files.
// Safe template files (.env.example, .env.sample, .env.template, .env.dist) remain allowed.
import { basename, resolve } from 'node:path';
import {
  emitAllow,
  emitDeny,
  findShellCArg,
  isFileTool,
  isShellTool,
  parseEvent,
  readHookPayload,
  SHELL_WORD_RE,
  splitShellSegments,
  unquoteShellWord,
  unwrapCommandTokens,
} from './lib.mjs';

const SAFE_ENV_NAMES = /^\.env(?:\..+)?\.(example|sample|template|dist|schema)$/i;
const SAFE_SSH_FILES = /(^|[\\/])\.ssh[\\/](config|known_hosts|authorized_keys|.*\.pub)$/i;
const SENSITIVE_BASENAMES = [
  /^\.env(\..+)?$/i,
  /^id_(rsa|ed25519|ecdsa|dsa)$/i,
  /^credentials\.json$/i,
  /^service[-_]?account.*\.json$/i,
  /^\.netrc$/i,
  /^\.npmrc$/i,
  /^\.pypirc$/i,
  /\.(pem|p12|pfx|key)$/i,
  /^oauth_creds\.json$/i,
  /^antigravity-oauth-token$/i,
  /^\.credentials\.json$/i,
];
const SENSITIVE_PATHS = [
  /(^|[\\/])\.ssh([\\/]|$)/i,
  /(^|[\\/])\.aws[\\/]credentials\b/i,
  /(^|[\\/])\.gnupg([\\/]|$)/i,
  // Path-scoped because a bare auth.json is often a harmless locale file.
  /(^|[\\/])\.codex[\\/](.*[\\/])?auth\.json$/i,
  /(^|[\\/])opencode[\\/](auth|service)\.json$/i,
];

export function isSensitiveFilePath(rawPath) {
  if (!rawPath) return false;
  const cleaned = String(rawPath).trim().replace(/^['"]|['"]$/g, '');
  if (!cleaned || /\s/.test(cleaned)) return false;
  if (SAFE_SSH_FILES.test(cleaned)) return false;
  const base = basename(cleaned);
  if (SAFE_ENV_NAMES.test(base)) return false;
  if (SENSITIVE_BASENAMES.some((re) => re.test(base))) return true;
  if (SENSITIVE_PATHS.some((re) => re.test(cleaned))) return true;
  return false;
}

const READ_COMMAND_RE =
  /\b(cat|head|tail|less|more|bat|sed|awk|grep|rg|strings|xxd|base64|jq|yq|nl|tac|od|hexdump|dd|cut|sort|diff|cp|scp|curl|tar|zip|rsync|pbcopy|xclip|source|\.)\b/;
const RTK_READ_RE = /(?:^|[\s;|&(/'"`\\])rtk['"]?\s+(?:-[A-Za-z0-9_=-]+\s+)*(?:read|smart|json|log)\b/;
const KEYCHAIN_DUMP_RE = /\bsecurity\s+find-(?:generic|internet)-password\b[\s\S]*?(?:\s-w\b|-w\s)/;
const TOKEN_RE = /(?:'[^']*'|"[^"]*"|[^\s|;&()<>`]+)/g;
const SAFE_METADATA_ONLY_RE = /^\s*(ls|stat|test|\[)\b/;

// A jq field such as `.licenseInfo.key` looks like a private key file, but a jq filter cannot open files.
// Only the filter word itself is dropped, so every file argument, redirect, and other command is still checked.
const JQ_OPTION_VALUES = { '--arg': 2, '--argjson': 2, '--slurpfile': 2, '--rawfile': 2, '--indent': 1, '--library-path': 1, '-L': 1 };
const EXCLUDE_ATTACHED_RE = /^--(?:exclude|exclude-dir|exclude-pattern|ignore|ignore-dir|ignore-pattern)=/;
const EXCLUDE_FLAG_RE = /^--(?:exclude|exclude-dir|exclude-pattern|ignore|ignore-dir|ignore-pattern)$/;
const EXCLUDE_SPACE_FLAG_COMMANDS = new Set([
  'rsync', 'tar', 'gtar', 'grep', 'egrep', 'fgrep', 'ggrep', 'diff', 'gdiff',
  'ls', 'gls', 'tree', 'du', 'fd', 'rclone', 'ag', 'ack',
]);
const INTERPRETER_COMMANDS = new Set([
  'sh', 'bash', 'zsh', 'dash', 'ksh', 'fish', 'python', 'python3', 'node', 'bun', 'deno', 'ruby', 'perl', 'eval', 'exec',
]);
const INLINE_KEY_PROP_RUNTIMES = new Set(['node', 'bun', 'deno', 'python', 'python3']);
const RUNTIME_OPTION_VALUES = new Set([
  '-r', '--require', '--preload', '--import', '--conditions', '--input-type', '--loader', '--experimental-loader',
  '-C', '--cwd', '--config', '--env-file', '--env-file-if-exists', '--ext', '-m', '-W', '-X',
  '-c', '--cert', '--import-map', '--lock',
]);
const DENO_EVAL_VALUE_FLAGS = new Set(['-c', '--config', '--cert', '--import-map', '--lock', '--ext', '--env-file']);
const DENO_EVAL_BOOL_FLAGS = new Set(['-p', '--print', '-q', '--quiet', '--no-check', '--no-config', '--no-lock', '--no-remote', '--no-npm', '--cached-only', '--v8-flags']);

// Outside single quotes the shell can still evaluate `$(...)`, backticks, or unquoted `<(...)`/`>(...)`.
function hasShellExpansion(word) {
  let inSingle = false;
  let inDouble = false;
  let escaped = false;
  for (let i = 0; i < word.length; i++) {
    const ch = word[i];
    const next = word[i + 1];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (ch === '\\' && !inSingle) {
      escaped = true;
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
    if (!inSingle) {
      if (ch === '`' || (ch === '$' && (next === '(' || /[A-Za-z0-9_@*#?$!{-]/.test(next || '')))) return true;
      if (!inDouble && ch === '$' && next === "'") return true;
      if (!inDouble && (ch === '<' || ch === '>' || ch === '=') && next === '(') return true;
    }
  }
  return false;
}

function findJqFilter(words) {
  const [name, ...args] = unwrapCommandTokens(words);
  if (name === 'gh') {
    const i = args.findIndex((w) => /^(--jq|-q)$/.test(w));
    return i >= 0 ? args[i + 1] : args.find((w) => w.startsWith('--jq='));
  }
  if (name !== 'jq' || args.some((w) => /^(--from-file|-[A-Za-z]*f[A-Za-z]*)$/.test(w))) return undefined;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--') return args[i + 1];
    if (!args[i].startsWith('-')) return args[i];
    i += JQ_OPTION_VALUES[args[i]] || 0;
  }
  return undefined;
}

function dropJqFilters(command) {
  return splitShellSegments(command)
    .map((segment) => {
      const words = segment.match(SHELL_WORD_RE) || [];
      const filter = findJqFilter(words);
      if (!filter || hasShellExpansion(filter)) return segment;
      words.splice(words.indexOf(filter), 1);
      return words.join(' ');
    })
    .join('\n');
}

// Pattern-only exclude/ignore flags (never --exclude-from / --ignore-file, which read the file) do not open secrets.
function dropExcludeFlags(command) {
  return splitShellSegments(command)
    .map((segment) => {
      const words = segment.match(SHELL_WORD_RE) || [];
      const [cmdName] = unwrapCommandTokens(words);
      if (!cmdName || INTERPRETER_COMMANDS.has(cmdName)) return segment;
      const kept = [];
      let afterDoubleDash = false;
      let changed = false;
      for (let i = 0; i < words.length; i++) {
        const w = words[i];
        const unquoted = unquoteShellWord(w);
        if (unquoted === '--') {
          afterDoubleDash = true;
          kept.push(w);
          continue;
        }
        if (!afterDoubleDash && !hasShellExpansion(w)) {
          if (EXCLUDE_ATTACHED_RE.test(unquoted)) {
            changed = true;
            continue;
          }
          if (
            EXCLUDE_SPACE_FLAG_COMMANDS.has(cmdName) &&
            EXCLUDE_FLAG_RE.test(unquoted) &&
            i + 1 < words.length &&
            !/^(\d*|&)[<>]/.test(words[i + 1]) &&
            !hasShellExpansion(words[i + 1])
          ) {
            changed = true;
            i++;
            continue;
          }
        }
        kept.push(w);
      }
      return changed ? kept.join(' ') : segment;
    })
    .join('\n');
}

// The first plain word of a grep is text to look for, not a file: `grep '\.pem' docs/` opens no certificate.
// It is dropped only when nothing could turn it into a file: known options, no expansion that could add an option,
// and only neighbours that cannot open or run the text grep prints. Everything else in the command is still checked.
// In `rg -r X` the dropped word is a replacement text, which names no file either.
const GREP_COMMANDS = new Set(['grep', 'egrep', 'fgrep', 'rg']);
const GREP_SWITCH_RE = /^(?:-[nilcvwoqshHFPaxIrRE]+|-[nihow]*[ABC]\d+|--(?:color|colour)(?:=\w+)?|--(?:include|exclude|exclude-dir)=.+|--(?:line-number|ignore-case|count|recursive|fixed-strings|extended-regexp|files-with-matches|only-matching|word-regexp|no-heading|no-filename|hidden))$/;
const GREP_UNSAFE_COMMAND_RE = /[\x60]|[$=<>]\(|<<|\\\n|(?:^|\s)#.*['"]/m;
const GREP_SAFE_NEIGHBOURS = new Set([...GREP_COMMANDS, 'cd', 'pwd', 'ls', 'echo', 'cat', 'head', 'tail', 'wc', 'sort', 'uniq', 'cut', 'tr', 'git']);

function grepCommandIndex(words) {
  if (words[0] !== 'rtk') return 0;
  return words[1] === 'bypass' || words[1] === 'proxy' ? 2 : 1;
}

function grepPatternIndex(words) {
  let i = grepCommandIndex(words);
  if (!GREP_COMMANDS.has(words[i]) || words.some(hasShellExpansion)) return -1;
  let pattern = -1;
  for (i++; i < words.length; i++) {
    if (isRedirectToken(words[i])) {
      if (pattern < 0) return -1;
      if (isStandaloneRedirect(words[i])) i++;
      continue;
    }
    const bare = words[i].replace(/\\[\s\S]|'[^']*'|"(?:\\.|[^"\\])*"/g, 'q');
    if (/[{<>]|^[*?[~]/.test(bare)) return -1;
    const word = unquoteShellWord(words[i]);
    if (word === '--') return pattern >= 0 ? pattern : isPlainWord(words[i + 1]) ? i + 1 : -1;
    if (word.startsWith('-')) {
      if (/^-[AB]$/.test(word) && /^\d+$/.test(words[i + 1] || '')) i++;
      else if (!GREP_SWITCH_RE.test(word)) return -1;
      continue;
    }
    if (pattern < 0) {
      if (!isPlainWord(words[i])) return -1;
      pattern = i;
    }
  }
  return pattern;
}

function isPlainWord(word) {
  return Boolean(word) && /^(?:'[^']*'|"(?:\\.|[^"\\])*"|[\w./:@%+,-]+)$/.test(word);
}

function dropGrepPatterns(prepared, original) {
  if (GREP_UNSAFE_COMMAND_RE.test(original)) return prepared;
  const segments = splitShellSegments(prepared);
  const parsed = segments.map((segment) => segment.match(SHELL_WORD_RE) || []);
  if (!parsed.every((words) => GREP_SAFE_NEIGHBOURS.has(words[grepCommandIndex(words)]))) return prepared;
  return parsed
    .map((words, idx) => {
      const pattern = grepPatternIndex(words);
      return pattern < 0 ? segments[idx] : words.filter((_, i) => i !== pattern).join(' ');
    })
    .join('\n');
}

// `cat > note.md <<'EOF'` writes text and reads nothing: the quoted delimiter stops the shell from expanding the
// body. Anything less exact, or a later command that could run the file, keeps the body checked.
const WRITE_NOTE_RE = /^cat\s*>>?\s*(['"]?)[^\s'"|;&<>$`()#]+\.(?:md|markdown|txt|rst)\1$/i;
const COULD_RUN_FILE_RE = /\b(?:sh|bash|zsh|source|eval|exec|xargs|python3?|node|ruby|perl|chmod)\b|(?:^|\s)\.\s/;

function dropNoteBody(command) {
  const [header, ...lines] = command.split('\n');
  const tag = header.match(/(?<!<)<<-?\s*(['"])(\w+)\1/);
  if (!tag || !WRITE_NOTE_RE.test(header.replace(tag[0], '').trim())) return command;
  const end = lines.findIndex((line) => line.trim() === tag[2]);
  const after = lines.slice(end + 1).join('\n');
  return end < 0 || COULD_RUN_FILE_RE.test(after) ? command : `${header}\n${after}`;
}

// Inside JS/TS/Python inline code (-e/-c or quoted script heredocs), bare property accesses like `o.Key`,
// `items[0].key`, or `e.key` are not file paths; keep every quoted string literal intact and fail closed on
// ambiguous or unclosed syntax so `readFileSync("server.key")` can never be desynchronized.
const UNQUOTED_KEY_PROP_RE = /(?<![/\\<>.])\b[A-Za-z_$][\w$]*(?:\??\.[A-Za-z_$][\w$]*)*\??\.key\b/gi;
const BRACKET_KEY_PROP_RE = /(?<=[\])])\??\.key\b/gi;

function replaceUnquotedKeyProps(plain) {
  return plain
    .replace(UNQUOTED_KEY_PROP_RE, '__prop__')
    .replace(BRACKET_KEY_PROP_RE, '.__prop__');
}

function stripPythonKeyProps(code) {
  let out = '';
  let plain = '';
  const flush = () => {
    if (!plain) return;
    out += replaceUnquotedKeyProps(plain);
    plain = '';
  };
  for (let i = 0; i < code.length; i++) {
    const ch = code[i];
    if (ch === '#') {
      flush();
      const nl = code.indexOf('\n', i);
      if (nl < 0) {
        out += code.slice(i);
        return out;
      }
      out += code.slice(i, nl + 1);
      i = nl;
      continue;
    }
    if (ch === "'" || ch === '"') {
      // Fail closed on Python f-strings / t-strings containing `{` (PEP 701/750 allow nested quote reuse).
      const prefix = plain.match(/(?:^|[^A-Za-z0-9_])([rRuUbBfFtT]{1,2})$/)?.[1] || '';
      const isFString = /[ft]/i.test(prefix);
      flush();
      const triple = code.slice(i, i + 3) === ch.repeat(3);
      const delim = triple ? ch.repeat(3) : ch;
      let j = i + delim.length;
      let closed = false;
      while (j < code.length) {
        if (code[j] === '\\') {
          if (isFString && code[j + 1] === '{') return code;
          j += 2;
          continue;
        }
        if (isFString && code[j] === '{') return code;
        if (!triple && code[j] === '\n') return code;
        if (triple ? code.startsWith(delim, j) : code[j] === ch) {
          j += delim.length;
          closed = true;
          break;
        }
        j++;
      }
      if (!closed) return code;
      out += code.slice(i, j);
      i = j - 1;
      continue;
    }
    plain += ch;
  }
  flush();
  return out;
}

function stripJsKeyProps(code) {
  let out = '';
  let plain = '';
  const templateBraceStack = [];
  const flush = () => {
    if (!plain) return;
    out += replaceUnquotedKeyProps(plain);
    plain = '';
  };
  const scanTemplateBody = (startIdx) => {
    let j = startIdx;
    while (j < code.length) {
      const c = code[j];
      if (c === '\\') {
        j += 2;
        continue;
      }
      if (c === '`') {
        out += code.slice(startIdx, j + 1);
        return j;
      }
      if (c === '$' && code[j + 1] === '{') {
        out += code.slice(startIdx, j + 2);
        templateBraceStack.push(0);
        return j + 1;
      }
      j++;
    }
    return -1;
  };

  for (let i = 0; i < code.length; i++) {
    const ch = code[i];
    const next = code[i + 1];
    if (ch === '/' && next === '/') {
      flush();
      const nl = code.indexOf('\n', i);
      if (nl < 0) {
        out += code.slice(i);
        return templateBraceStack.length === 0 ? out : code;
      }
      out += code.slice(i, nl + 1);
      i = nl;
      continue;
    }
    if (ch === '/' && next === '*') {
      flush();
      const end = code.indexOf('*/', i + 2);
      if (end < 0) return code;
      out += code.slice(i, end + 2);
      i = end + 1;
      continue;
    }
    // Fail closed if `/` could open a regex containing quotes, escapes, `/*`, `[...//`, or `{}` inside a template.
    if (ch === '/') {
      const nl = code.indexOf('\n', i + 1);
      const lineEnd = nl < 0 ? code.length : nl;
      const restLine = code.slice(i + 1, lineEnd);
      const bracketIdx = restLine.indexOf('[');
      if (bracketIdx !== -1 && restLine.indexOf('//', bracketIdx) !== -1) return code;
      const nextSlash = code.indexOf('/', i + 1);
      if (nextSlash !== -1 && nextSlash < lineEnd) {
        const between = code.slice(i + 1, nextSlash);
        if (
          /['"`\\]/.test(between) ||
          code[nextSlash + 1] === '*' ||
          (code[nextSlash + 1] === '/' && between.includes('[')) ||
          (templateBraceStack.length > 0 && /[{}]/.test(between))
        ) {
          return code;
        }
      }
      plain += ch;
      continue;
    }
    if (ch === "'" || ch === '"') {
      flush();
      let j = i + 1;
      let closed = false;
      while (j < code.length) {
        if (code[j] === '\\') {
          j += 2;
          continue;
        }
        if (code[j] === '\n') return code;
        if (code[j] === ch) {
          j++;
          closed = true;
          break;
        }
        j++;
      }
      if (!closed) return code;
      out += code.slice(i, j);
      i = j - 1;
      continue;
    }
    if (ch === '`') {
      flush();
      out += '`';
      const resumeIdx = scanTemplateBody(i + 1);
      if (resumeIdx < 0) return code;
      i = resumeIdx;
      continue;
    }
    if (templateBraceStack.length > 0 && ch === '{') {
      templateBraceStack[templateBraceStack.length - 1]++;
      plain += ch;
      continue;
    }
    if (templateBraceStack.length > 0 && ch === '}') {
      const top = templateBraceStack[templateBraceStack.length - 1];
      if (top > 0) {
        templateBraceStack[templateBraceStack.length - 1] = top - 1;
        plain += ch;
      } else {
        flush();
        templateBraceStack.pop();
        out += '}';
        const resumeIdx = scanTemplateBody(i + 1);
        if (resumeIdx < 0) return code;
        i = resumeIdx;
      }
      continue;
    }
    plain += ch;
  }
  if (templateBraceStack.length > 0) return code;
  flush();
  return out;
}

// A CSS class such as ".key{color:red}" inside a script heredoc is styling, not a file. The class name is skipped only
// in front of a complete rule. An empty brace choice (".key{a:b,}") is excluded because a shell expands it to ".key",
// and a string that is sliced or called right after the rule could still become the file name.
const CSS_RULE = String.raw`\{\s*[a-z-]+\s*:(?:[^{}<>|&$\\\x60'",]|(?<!\(),(?!\s*[,)}]))*\}`;
const CSS_KEY_CLASS_RE = new RegExp(
  String.raw`(?<=^|[\s"'\x60,}>+~])\.key(?=${CSS_RULE}(?!["'\x60]+\s*[\[.]))|\.key(?<=${CSS_RULE}\.key)(?=(?:\s+[a-z][\w.-]*)+${CSS_RULE})`,
  'g'
);

function stripScriptText(code, lang) {
  return stripUnquotedKeyProps(code, lang).replace(CSS_KEY_CLASS_RE, '.__class__');
}

function stripUnquotedKeyProps(code, lang) {
  return lang === 'python' ? stripPythonKeyProps(code) : stripJsKeyProps(code);
}

function runtimeLang(cmdName, args = []) {
  if (cmdName === 'python' || cmdName === 'python3') return 'python';
  if (cmdName === 'node' || cmdName === 'bun' || cmdName === 'deno') return 'js';
  if (cmdName === 'ardia' && args[0] === 'browse' && args[1] === 'script') return 'js';
  return null;
}

// Inspects every unquoted heredoc on `line` (script or non-script) so non-script bodies are skipped verbatim.
function inspectLineHeredoc(line) {
  let inSingle = false;
  let inDouble = false;
  let escaped = false;
  let segStart = 0;
  let found = null;
  let heredocCount = 0;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    const next = line[i + 1];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (ch === '\\' && !inSingle) {
      escaped = true;
      continue;
    }
    if (!inSingle && (ch === '`' || (ch === '$' && (next === '(' || next === '{')))) return { bail: true };
    if (!inSingle && !inDouble && ch === '$' && next === "'") return { bail: true };
    if (!inSingle && !inDouble && ch === '(' && next === '(') return { bail: true };
    if (ch === "'" && !inDouble) {
      inSingle = !inSingle;
      continue;
    }
    if (ch === '"' && !inSingle) {
      inDouble = !inDouble;
      continue;
    }
    if (inSingle || inDouble) continue;
    if (ch === '#') {
      if (line.slice(i + 1).includes('<<')) return { bail: true };
      if (i === 0 || /[\s;|&()<>`]/.test(line[i - 1])) break;
    }
    const isRedirect = line[i - 1] === '>' || (ch === '&' && next === '>');
    if (ch === ';' || ch === '(' || ch === ')' || ch === '`' || ((ch === '&' || ch === '|') && !isRedirect)) {
      if (found && found.segEnd === undefined) found.segEnd = i;
      if ((ch === '&' || ch === '|') && next === ch) i++;
      segStart = i + 1;
      continue;
    }
    if (ch === '<' && next === '<' && line[i + 2] !== '<' && line[i - 1] !== '<') {
      heredocCount++;
      const m = line.slice(i).match(/^<<(-?)\s*(?:(['"])([^'"\s]+)\2(?=$|[\s;|&()<>])|([^\s;|&()<>]+))/);
      if (!m) return { bail: true };
      if (!m[2] && /['"\\]/.test(m[4])) return { bail: true };
      found = {
        dash: m[1] === '-',
        quoted: Boolean(m[2]),
        tag: m[2] ? m[3] : m[4],
        opStart: i,
        opEnd: i + m[0].length,
        segStart,
        segEnd: undefined,
      };
      i += m[0].length - 1;
    }
  }
  if (inSingle || inDouble || escaped || heredocCount > 1) return { bail: true };
  if (!found) return null;
  let lang = null;
  if (found.quoted) {
    const segEnd = found.segEnd ?? line.length;
    const ownerSeg = `${line.slice(found.segStart, found.opStart)} ${line.slice(found.opEnd, segEnd)}`.trim();
    const words = ownerSeg.match(SHELL_WORD_RE) || [];
    const [cmdName, ...args] = unwrapCommandTokens(words);
    lang = runtimeLang(cmdName, args);
  }
  return { dash: found.dash, tag: found.tag, lang };
}

function sanitizeCodeHeredocs(command) {
  const lines = command.split('\n');
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const hd = inspectLineHeredoc(line);
    if (hd?.bail) {
      out.push(...lines.slice(i));
      break;
    }
    if (hd) {
      const end = lines.findIndex((candidate, idx) =>
        idx > i && (hd.dash ? candidate.replace(/^\t+/, '') === hd.tag : candidate === hd.tag)
      );
      if (end < 0) {
        out.push(...lines.slice(i));
        break;
      }
      out.push(line);
      const body = lines.slice(i + 1, end).join('\n');
      out.push(hd.lang ? stripScriptText(body, hd.lang) : body);
      out.push(lines[end]);
      i = end;
      continue;
    }
    out.push(line);
  }
  return out.join('\n');
}

function isRedirectToken(word) {
  return /^(\d*|&)[<>]/.test(word);
}

function isStandaloneRedirect(word) {
  return /^(\d*|&)[<>]+(?:&!?|[|!])?$/.test(word);
}

function nextNonRedirectIndex(words, startIdx) {
  let idx = startIdx;
  while (idx < words.length && isRedirectToken(words[idx])) {
    idx += isStandaloneRedirect(words[idx]) ? 2 : 1;
  }
  return idx;
}

function isCodeFlag(cmdName, arg) {
  if (cmdName === 'python' || cmdName === 'python3') return arg === '-c';
  if (cmdName === 'node' || cmdName === 'bun') return /^-[ep]+$/.test(arg) || arg === '--eval' || arg === '--print';
  return false;
}

function sanitizeInlineCodeArgs(command) {
  return splitShellSegments(command)
    .map((segment) => {
      const words = segment.match(SHELL_WORD_RE) || [];
      const [cmdName] = unwrapCommandTokens(words);
      if (!cmdName || !INLINE_KEY_PROP_RUNTIMES.has(cmdName)) return segment;
      const lang = runtimeLang(cmdName);
      let cmdIdx = -1;
      for (let i = 0; i < words.length; i++) {
        if (isRedirectToken(words[i])) {
          if (isStandaloneRedirect(words[i])) i++;
          continue;
        }
        if (words[i].replace(/^['"\\]+|['"]+$/g, '').replace(/^.*\//, '') === cmdName) {
          cmdIdx = i;
          break;
        }
      }
      if (cmdIdx < 0) return segment;
      const updated = [...words];
      let changed = false;
      let denoEvalMode = false;
      for (let i = cmdIdx + 1; i < updated.length; i++) {
        if (isRedirectToken(updated[i])) {
          if (isStandaloneRedirect(updated[i])) i++;
          continue;
        }
        const unquoted = unquoteShellWord(updated[i]);
        if (unquoted === '--') break;
        if (cmdName === 'deno' && !denoEvalMode && unquoted === 'eval') {
          denoEvalMode = true;
          continue;
        }
        if (denoEvalMode) {
          if (!unquoted.startsWith('-')) {
            if (!hasShellExpansion(updated[i])) {
              updated[i] = stripUnquotedKeyProps(unquoted, lang);
              changed = true;
            }
            break;
          }
          if (DENO_EVAL_VALUE_FLAGS.has(unquoted)) {
            i = nextNonRedirectIndex(updated, i + 1);
            continue;
          }
          if (DENO_EVAL_BOOL_FLAGS.has(unquoted) || /^--(?:ext|config|cert|import-map|lock|env-file|allow-|unstable)/.test(unquoted)) {
            continue;
          }
          // Fail closed on unknown flags before Deno eval code so a flag's file argument is never stripped.
          break;
        }
        if ((cmdName === 'python' || cmdName === 'python3') && unquoted === '-m') break;
        if (isCodeFlag(cmdName, unquoted)) {
          const codeIdx = nextNonRedirectIndex(updated, i + 1);
          if (codeIdx < updated.length && !hasShellExpansion(updated[codeIdx])) {
            updated[codeIdx] = stripUnquotedKeyProps(unquoteShellWord(updated[codeIdx]), lang);
            changed = true;
          }
          if (cmdName === 'python' || cmdName === 'python3') break;
          i = codeIdx;
          continue;
        }
        if ((cmdName === 'node' || cmdName === 'bun') && /^--(?:eval|print)=/.test(unquoted) && !hasShellExpansion(updated[i])) {
          const eq = unquoted.indexOf('=');
          updated[i] = `${unquoted.slice(0, eq + 1)}${stripUnquotedKeyProps(unquoted.slice(eq + 1), lang)}`;
          changed = true;
          continue;
        }
        if (RUNTIME_OPTION_VALUES.has(unquoted)) {
          i = nextNonRedirectIndex(updated, i + 1);
          continue;
        }
        if (!unquoted.startsWith('-')) break;
      }
      return changed ? updated.join(' ') : segment;
    })
    .join('\n');
}

const CODE_EXT_RE = /\.(?:ts|tsx|js|jsx|mjs|cjs|py|go|rs|rb|java|kt|cs|php|md|txt|ya?ml)$/i;

function expandGlobBraces(pattern, limit = 64) {
  let current = [pattern];
  while (current.length < limit) {
    let changed = false;
    const next = [];
    for (const item of current) {
      const m = item.match(/\{([^{}]+)\}/);
      if (!m) {
        next.push(item);
        continue;
      }
      changed = true;
      const prefix = item.slice(0, m.index);
      const suffix = item.slice(m.index + m[0].length);
      for (const alt of m[1].split(',')) {
        next.push(`${prefix}${alt}${suffix}`);
        if (next.length >= limit) break;
      }
      if (next.length >= limit) break;
    }
    current = next;
    if (!changed) break;
  }
  return current;
}

function findSensitiveGlob(glob) {
  if (!glob || typeof glob !== 'string') return '';
  for (const raw of expandGlobBraces(glob.trim())) {
    const trimmed = raw.trim();
    if (!trimmed || trimmed.startsWith('!')) continue;
    const norm = trimmed.replace(/\[([^\]^!])\]/g, '$1');
    const zeroStar = norm.replace(/(^|[\\/])[*?]+/g, '$1');
    const candidates = [
      norm,
      norm.replace(/[*?]+$/g, ''),
      norm.replace(/[*?]/g, 'x'),
      ...(zeroStar && !CODE_EXT_RE.test(zeroStar) ? [zeroStar, zeroStar.replace(/[*?]+$/g, '')] : []),
    ];
    if (candidates.some((c) => c && isSensitiveFilePath(c))) return trimmed;
  }
  return '';
}

const PATCH_PATH_RE = /^\*\*\* (?:(?:Add|Update|Delete) File|Move to): (.+)$/gm;

export function checkSecretsEvent(ev, depth = 0) {
  if (!ev) return null;
  if (ev.toolName === 'apply_patch') {
    const target = [...ev.command.matchAll(PATCH_PATH_RE)].map((m) => m[1].trim()).find(isSensitiveFilePath);
    return target ? checkSecretsEvent({ ...ev, toolName: 'Edit', command: '', filePath: target }, depth) : null;
  }
  if (isFileTool(ev.toolName)) {
    const sensitive = isSensitiveFilePath(ev.filePath) ? ev.filePath : findSensitiveGlob(ev.globPattern);
    if (sensitive) {
      return `Blocked by Hanster guard-secrets: direct access to sensitive file "${sensitive}" is denied. Inspect safe templates (.env.example) or ask the user to handle secrets directly.`;
    }
  }
  if (isShellTool(ev.toolName) && ev.command) {
    const cmd = ev.command.trim();
    if (KEYCHAIN_DUMP_RE.test(cmd)) {
      return 'Blocked by Hanster guard-secrets: dumping raw macOS Keychain passwords via "security ... -w" is denied.';
    }
    if (SAFE_METADATA_ONLY_RE.test(cmd) && !/[|;&`\n]|\$\(|[<>=]\(/.test(cmd)) return null;
    if (
      depth === 0 &&
      !READ_COMMAND_RE.test(cmd) &&
      !RTK_READ_RE.test(cmd) &&
      !/<[\s]*[^\s]/.test(cmd) &&
      !/\b(python|python3|node|bun|deno|ruby|perl)\b/.test(cmd)
    ) {
      return null;
    }
    let prepared = sanitizeCodeHeredocs(dropNoteBody(cmd));
    if (depth < 2) {
      const remainingSegments = [];
      for (const segment of splitShellSegments(prepared)) {
        const words = segment.match(SHELL_WORD_RE) || [];
        const [cmdName, ...args] = unwrapCommandTokens(words);
        const codeArg = /^(?:sh|bash|zsh)$/.test(cmdName || '') ? findShellCArg(args) : null;
        if (codeArg && !hasShellExpansion(codeArg)) {
          const nestedReason = checkSecretsEvent({ ...ev, command: unquoteShellWord(codeArg) }, depth + 1);
          if (nestedReason) return nestedReason;
          const codeIdx = words.indexOf(codeArg);
          const outerWords = codeIdx >= 0 ? words.filter((_, idx) => idx !== codeIdx) : words;
          remainingSegments.push(outerWords.join(' '));
          continue;
        }
        remainingSegments.push(segment);
      }
      prepared = remainingSegments.join('\n');
    }
    if (depth === 0) prepared = dropGrepPatterns(prepared, cmd);
    const sanitized = sanitizeInlineCodeArgs(dropExcludeFlags(dropJqFilters(prepared)));
    const tokens = sanitized.match(TOKEN_RE) || [];
    for (const tok of tokens) {
      // Also split quoted strings and shell parameter braces so `bash -c "cat .env"` and `${q}server.key${q}` cannot bypass tokenization.
      const subParts = tok.split(/[\s'"()\[\]{},`$]+/).filter(Boolean);
      for (const part of [tok, ...subParts]) {
        const stripped = part.replace(/^<+/, '').replace(/^[^=]+=/, '');
        if (isSensitiveFilePath(stripped)) {
          return `Blocked by Hanster guard-secrets: command accesses sensitive file "${stripped}". Never read or print secrets in tool output.`;
        }
      }
    }
  }
  return null;
}

const isCli = process.argv[1] && resolve(process.argv[1]) === resolve(import.meta.filename);
if (isCli) {
  try {
    const ev = parseEvent(readHookPayload());
    const reason = checkSecretsEvent(ev);
    if (reason) emitDeny(ev.isAntigravity, reason);
    else emitAllow();
  } catch {
    emitAllow();
  }
}
