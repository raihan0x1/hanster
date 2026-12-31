#!/usr/bin/env node
// PreToolUse guardrail: asks (Claude Code) or blocks (other agents) before changing WSL sparse mode,
// writing .wslconfig, writing sparseVhd=true anywhere (outside docs), or formatting/clearing disks and partitions.
import { dirname } from 'node:path';
import {
  analyzeShellCommand,
  emitAllow,
  emitAsk,
  extractCodeCalls,
  extractStringLiterals,
  findShellCArg,
  isMainModule,
  isShellTool,
  normalizeBinName,
  parseEvent,
  readHookPayload,
  scanCodeParenArgs,
  scanCodeStatementTail,
  skipCodeCommentForward,
  skipCodeStringForward,
  skipJsRegexLiteralForward,
  unquotePathWord,
  unquoteShellWord,
  unwrapSegment,
} from './lib.mjs';

const MAX_DEPTH = 4;
const MAX_SCRIPT_BYTES = 256 * 1024;
const SPARSE_VHD_TRUE_RE =
  /(?:^|[^A-Za-z0-9_]|[\\`][nrtfv]|\\x[0-9a-f]{2}|\\u[0-9a-f]{4}|\\u\{[0-9a-f]+\})sparsevhd\s*=\s*true(?=$|[^A-Za-z0-9_])/i;
const PATCH_HEADER_RE = /^\*\*\* (?:(?:Add|Update|Delete) File|Move to): (.+)$/;
const WRITE_FILE_TOOL_RE =
  /^(Write|Edit|MultiEdit|NotebookEdit|write_file|edit_file|write_to_file|replace_file_content|multi_replace_file_content|write|edit|notebook_edit)$/i;
const DOC_FILE_EXT_RE = /\.(?:md|markdown|mdx|rst|adoc|txt)$/i;
const CODE_FILE_EXT_RE = /\.(?:[cm]?jsx?|[cm]?tsx?|py|rb|pl|ipynb)$/i;
const SHELL_SCRIPT_EXT_RE = /\.(?:sh|bash|zsh|ksh|dash|fish|ps1|psm1|cmd|bat)$/i;
const SHELL_SHEBANG_RE = /^#![^\n]*\b(?:sh|bash|zsh|dash|ksh|fish|pwsh|powershell)\b/;

const SHELL_BINS = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh', 'fish']);
const POWERSHELL_BINS = new Set(['pwsh', 'powershell']);
const CMD_BINS = new Set(['cmd']);
const WSL_OPT_WITH_VALUE = new Set(['-d', '--distribution', '-u', '--user', '--cd', '--shell-type']);
const WSL_NON_EXEC_FLAGS = new Set([
  '--manage', '--status', '--list', '-l', '--version', '-v', '--shutdown',
  '--terminate', '-t', '--export', '--import', '--import-in-place',
  '--unregister', '--mount', '--unmount', '--set-default', '-s',
  '--set-version', '--set-default-version', '--update', '--install', '--help',
]);

const PS_CONTENT_WRITERS = new Set([
  'set-content', 'sc', 'add-content', 'ac', 'out-file', 'clear-content', 'clc', 'new-item', 'ni', 'set-item', 'si',
]);
const PS_WRITER_NON_PATH_VALUE_FLAGS = new Set([
  '-value', '-val', '-encoding', '-filter', '-include', '-exclude', '-credential',
  '-stream', '-delimiter', '-width', '-itemtype', '-type', '-inputobject',
]);
const COPY_MOVE_CMDS = new Set([
  'copy-item', 'cpi', 'copy', 'cp', 'move-item', 'mi', 'move', 'mv', 'rename-item', 'rni', 'ren', 'scp', 'rsync', 'install',
]);
const PS_COPY_OPT_WITH_VALUE = new Set(['-filter', '-include', '-exclude', '-credential', '-container', '-fromsession', '-tosession']);
const POSIX_COPY_OPT_WITH_VALUE = new Set(['-S', '--suffix', '--backup', '--preserve', '--reflink', '--sparse', '-m', '-o', '-g']);
const DISK_CMDS = new Set(['format-volume', 'diskpart', 'clear-disk', 'remove-partition']);
const READ_ONLY_SEARCH_CMDS = new Set(['grep', 'egrep', 'fgrep', 'rg', 'select-string', 'sls']);
const NULL_DEVICES = new Set(['/dev/null', 'nul', 'nul:']);
const RUBY_MULTIARG_CALLS = new Set([
  'spawn', 'popen', 'capture2', 'capture2e', 'capture3', 'popen2', 'popen2e', 'popen3',
]);

const WSLCONFIG_IN_SCRIPT_RE = /(?:^|['"`\\/\s])\.wslconfig(?=['"`\s),;]|$)/i;
const HOME_DIR_DEST_RE = /^(?:~|\$HOME|\$\{HOME\}|\$env:USERPROFILE|\$\{env:USERPROFILE\}|%USERPROFILE%)[\\/]?$/i;
const PS_DOTNET_WRITE_RE = /(?:\[(?:System\.)?IO\.File\]::(?:WriteAll|AppendAll)|\bStreamWriter\b)/i;
const AWK_REDIRECT_WSLCONFIG_RE = />{1,2}\s*['"`]?[^'"`\s;})]*\.wslconfig\b/i;
const PS_PARAM_PREFIX_RE = /^-(?:LiteralPath|FilePath|Path|Destination|Dest|NewName):/i;

export function isWslConfigPath(rawPath) {
  if (!rawPath) return false;
  let cleaned = String(rawPath).trim().replace(/^['"]|['"]$/g, '');
  if (!cleaned) return false;
  // Handle scp/rsync `host:path` while preserving Windows drive letters like `C:\...` and `$env:VAR\...`.
  const remoteMatch = cleaned.match(/^(?!\$env:|\$\{env:)[A-Za-z0-9_.@-]{2,}:(.+)$/i);
  if (remoteMatch) cleaned = remoteMatch[1];
  const base = cleaned.split(/[\\/]/).pop() || '';
  return /^\.wslconfig$/i.test(base);
}

function isNullDevice(target) {
  return NULL_DEVICES.has(String(target || '').trim().toLowerCase());
}

function isDocFilePath(rawPath) {
  if (!rawPath) return false;
  const cleaned = unquotePathWord(String(rawPath).trim());
  if (!cleaned || isWslConfigPath(cleaned)) return false;
  return DOC_FILE_EXT_RE.test(cleaned);
}

// Strip PowerShell `-Path:` / `-Destination:` prefixes BEFORE unquoting so unquoted backslashes
// like `-Path:$env:USERPROFILE\.wslconfig` still match unquotePathWord's Windows path check.
function unquotePsParamValue(rawArg) {
  const stripped = String(rawArg || '').replace(PS_PARAM_PREFIX_RE, '');
  return unquotePathWord(stripped);
}

function collectWslConfigVars(text) {
  const vars = new Set();
  if (!text) return vars;
  for (const m of text.matchAll(/(?:^|[;\n&|])\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)=([^\s;|&]+)/g)) {
    const val = unquotePathWord(m[2]);
    if (isWslConfigPath(val) || WSLCONFIG_IN_SCRIPT_RE.test(val)) vars.add(m[1].toLowerCase());
  }
  for (const m of text.matchAll(/(?:^|[;\n&|])\s*\$([A-Za-z_][A-Za-z0-9_]*)\s*=\s*([^\n;|&]+)/g)) {
    const val = unquotePathWord(m[2].trim());
    if (isWslConfigPath(val) || WSLCONFIG_IN_SCRIPT_RE.test(val)) vars.add(m[1].toLowerCase());
  }
  return vars;
}

function matchesWslVar(candidate, wslVars) {
  if (!wslVars || !wslVars.size || !candidate) return false;
  const m = String(candidate).trim().match(/^(?:\$(?:([A-Za-z_][A-Za-z0-9_]*)|\{([A-Za-z_][A-Za-z0-9_]*)\})|%([A-Za-z_][A-Za-z0-9_]*)%)$/);
  if (!m) return false;
  const name = (m[1] || m[2] || m[3] || '').toLowerCase();
  return wslVars.has(name);
}

function isWslConfigTarget(rawToken, wslVars = null) {
  if (!rawToken) return false;
  const candidate = unquotePsParamValue(rawToken);
  if (isWslConfigPath(candidate)) return true;
  if (matchesWslVar(candidate, wslVars)) return true;
  // Subexpressions like `(Join-Path $env:USERPROFILE '.wslconfig')` or `$(echo ~/.wslconfig)`.
  if ((candidate.startsWith('(') || candidate.startsWith('$(')) && WSLCONFIG_IN_SCRIPT_RE.test(candidate)) {
    return true;
  }
  return false;
}

function extractWslInnerCommand(rawArgs) {
  for (let i = 0; i < rawArgs.length; i++) {
    const a = unquoteShellWord(rawArgs[i]).toLowerCase();
    if (a === '--' || a === '-e' || a === '--exec') {
      const rest = rawArgs.slice(i + 1);
      return rest.length ? rest.join(' ') : '';
    }
    if (WSL_NON_EXEC_FLAGS.has(a)) return '';
    if (WSL_OPT_WITH_VALUE.has(a)) {
      i++;
      continue;
    }
    if (a.startsWith('-')) continue;
    const rest = rawArgs.slice(i);
    return rest.length ? rest.join(' ') : '';
  }
  return '';
}

function hasInPlaceFlag(cmd, rawArgs) {
  let afterDash = false;
  for (let i = 0; i < rawArgs.length; i++) {
    const a = unquoteShellWord(rawArgs[i]);
    if (!afterDash && a === '--') {
      afterDash = true;
      continue;
    }
    if (afterDash) break;
    if (cmd === 'sed') {
      if (a === '-e' || a === '-f') {
        i++;
        continue;
      }
      if (/^--in-place(?:=.*)?$/.test(a) || /^-[A-Za-z]*i/.test(a)) return true;
    } else if (cmd === 'perl' || cmd === 'ruby') {
      if (a === '-e' || a === '-E') {
        i++;
        continue;
      }
      if (/^-[A-Za-z]*i/.test(a)) return true;
    } else if (cmd === 'awk') {
      if (a === '-i' && rawArgs[i + 1] && unquoteShellWord(rawArgs[i + 1]).toLowerCase() === 'inplace') return true;
      if (/^-iinplace$/i.test(a) || /^--include=inplace$/i.test(a)) return true;
      if (a === '--include' && rawArgs[i + 1] && unquoteShellWord(rawArgs[i + 1]).toLowerCase() === 'inplace') return true;
    }
  }
  return false;
}

function extractInPlaceTargetFiles(cmd, rawArgs) {
  const files = [];
  let afterDash = false;
  let hasExplicitScript = false;
  let sawFirstPositional = false;
  for (let i = 0; i < rawArgs.length; i++) {
    const raw = rawArgs[i];
    const a = unquoteShellWord(raw);
    if (!afterDash && a === '--') {
      afterDash = true;
      continue;
    }
    if (!afterDash && a.startsWith('-') && a !== '-') {
      if (cmd === 'sed') {
        if (a === '-e' || a === '-f') {
          hasExplicitScript = true;
          i++;
          continue;
        }
        if (/^--(?:expression|file)=/.test(a)) {
          hasExplicitScript = true;
          continue;
        }
        // macOS BSD `sed -i '' 's/a/b/' file` passes an empty backup suffix as the next token.
        if (a === '-i' && rawArgs[i + 1] !== undefined && unquoteShellWord(rawArgs[i + 1]) === '') {
          i++;
          continue;
        }
      } else if (cmd === 'awk') {
        if (a === '-f' || a === '-i' || a === '--include' || a === '-v' || a === '-F') {
          if (a === '-f') hasExplicitScript = true;
          i++;
          continue;
        }
        if (/^--file=/.test(a)) {
          hasExplicitScript = true;
          continue;
        }
      } else if (cmd === 'perl' || cmd === 'ruby') {
        if (a === '-e' || a === '-E') {
          hasExplicitScript = true;
          i++;
          continue;
        }
      }
      continue;
    }
    if (!hasExplicitScript && !sawFirstPositional) {
      sawFirstPositional = true;
      continue;
    }
    files.push(raw);
  }
  return files;
}

function isReadOnlyFilterCmd(cmd, rawArgs) {
  if (READ_ONLY_SEARCH_CMDS.has(cmd)) return true;
  if (cmd === 'sed' || cmd === 'awk') return !hasInPlaceFlag(cmd, rawArgs);
  return false;
}

function extractPsWriterTargets(rawArgs) {
  const explicit = [];
  const positionals = [];
  for (let i = 0; i < rawArgs.length; i++) {
    const raw = rawArgs[i];
    const unq = unquoteShellWord(raw);
    const lower = unq.toLowerCase();
    if (/^-(?:literalpath|filepath|path):(.+)$/i.test(raw)) {
      explicit.push(unquotePsParamValue(raw));
      continue;
    }
    if (/^-(?:literalpath|filepath|path)$/i.test(lower) && rawArgs[i + 1] !== undefined) {
      explicit.push(unquotePathWord(rawArgs[++i]));
      continue;
    }
    if (PS_WRITER_NON_PATH_VALUE_FLAGS.has(lower)) {
      i++;
      continue;
    }
    if (lower.startsWith('-')) continue;
    positionals.push(unquotePathWord(raw));
  }
  if (explicit.length) return explicit;
  return positionals.length ? [positionals[0]] : [];
}

function extractTeeTargets(cmd, rawArgs) {
  const targets = [];
  let afterDash = false;
  for (let i = 0; i < rawArgs.length; i++) {
    const raw = rawArgs[i];
    const unq = unquoteShellWord(raw);
    const lower = unq.toLowerCase();
    if (!afterDash && unq === '--') {
      afterDash = true;
      continue;
    }
    if (!afterDash) {
      if (cmd === 'tee-object') {
        if (/^-(?:filepath|literalpath|path):(.+)$/i.test(raw)) {
          targets.push(unquotePsParamValue(raw));
          continue;
        }
        if (/^-(?:filepath|literalpath|path)$/i.test(lower) && rawArgs[i + 1] !== undefined) {
          targets.push(unquotePathWord(rawArgs[++i]));
          continue;
        }
        if (lower === '-variable' || lower === '-encoding') {
          i++;
          continue;
        }
      }
      if (lower.startsWith('-') && lower !== '-') continue;
    }
    targets.push(unquotePathWord(raw));
  }
  return targets;
}

function copyMoveTargetsWslConfig(cmd, rawArgs, wslVars) {
  const isPs = /^(?:copy-item|cpi|copy|move-item|mi|move|rename-item|rni|ren)$/.test(cmd);
  let explicitDestRaw = '';
  let targetDirRaw = '';
  const positionals = [];
  let afterDash = false;

  for (let i = 0; i < rawArgs.length; i++) {
    const raw = rawArgs[i];
    const unq = unquotePathWord(raw);
    const lower = unq.toLowerCase();
    if (!afterDash && unq === '--') {
      afterDash = true;
      continue;
    }
    if (!afterDash) {
      if (isPs && /^-(?:destination|dest|newname):(.+)$/i.test(raw)) {
        explicitDestRaw = raw;
        continue;
      }
      if (isPs && /^-(?:destination|dest|newname)$/i.test(lower) && rawArgs[i + 1] !== undefined) {
        explicitDestRaw = rawArgs[++i];
        continue;
      }
      if (isPs && /^-(?:literalpath|path):(.+)$/i.test(raw)) {
        positionals.push(raw);
        continue;
      }
      if (isPs && /^-(?:literalpath|path)$/i.test(lower) && rawArgs[i + 1] !== undefined) {
        positionals.push(rawArgs[++i]);
        continue;
      }
      if (isPs && PS_COPY_OPT_WITH_VALUE.has(lower)) {
        i++;
        continue;
      }
      if (!isPs && (unq === '-t' || unq === '--target-directory') && rawArgs[i + 1] !== undefined) {
        targetDirRaw = rawArgs[++i];
        continue;
      }
      if (!isPs && raw.startsWith('--target-directory=')) {
        targetDirRaw = raw.slice('--target-directory='.length);
        continue;
      }
      if (!isPs && POSIX_COPY_OPT_WITH_VALUE.has(unq)) {
        i++;
        continue;
      }
      // Windows `copy /y src dest` uses `/flag` switches.
      if (cmd === 'copy' && /^\/[a-z+-]+$/i.test(unq)) continue;
      if (unq.startsWith('-')) continue;
    }
    positionals.push(raw);
  }

  if (explicitDestRaw) {
    const destVal = unquotePsParamValue(explicitDestRaw);
    return (
      isWslConfigTarget(explicitDestRaw, wslVars) ||
      (HOME_DIR_DEST_RE.test(destVal) && positionals.some((p) => isWslConfigTarget(p, wslVars)))
    );
  }
  if (targetDirRaw) return positionals.some((p) => isWslConfigTarget(p, wslVars));
  if (positionals.length >= 2) {
    const destRaw = positionals[positionals.length - 1];
    const destVal = unquotePsParamValue(destRaw);
    if (isWslConfigTarget(destRaw, wslVars)) return true;
    if (HOME_DIR_DEST_RE.test(destVal) && positionals.slice(0, -1).some((p) => isWslConfigTarget(p, wslVars))) {
      return true;
    }
  }
  return false;
}

function segmentRawText(seg) {
  return [seg.rawToken, ...seg.rawArgs].join(' ');
}

function segmentMentionsSparse(seg) {
  return SPARSE_VHD_TRUE_RE.test(segmentRawText(seg));
}

function upstreamStageIsReadOnlySearch(stageText) {
  const m = String(stageText || '').trim().match(/^['"\\]*([A-Za-z0-9_./\\-]+)/);
  if (!m) return false;
  const base = normalizeBinName(m[1]).replace(/\.com$/i, '');
  if (READ_ONLY_SEARCH_CMDS.has(base)) return true;
  if ((base === 'sed' || base === 'awk') && !/\s-i(?:\b|\S)|\s--in-place\b|\s--include=inplace\b/i.test(stageText)) {
    return true;
  }
  return false;
}

function hasNonSearchSparseUpstream(seg) {
  if (!seg.upstreamStages?.length) return false;
  return seg.upstreamStages.some((st) => SPARSE_VHD_TRUE_RE.test(st) && !upstreamStageIsReadOnlySearch(st));
}

function allWritePathLiteralsAreDocs(code) {
  const literals = extractStringLiterals(code);
  const pathCandidates = [];
  for (const raw of literals) {
    const lit = raw.trim();
    if (!lit || SPARSE_VHD_TRUE_RE.test(lit)) continue;
    if (/^[rwaxbtU+]{1,3}$/.test(lit)) continue;
    if (/^(?:utf-?8|utf-?16(?:le|be)?|ascii|latin1|binary)$/i.test(lit)) continue;
    if (isWslConfigPath(lit)) return false;
    if (/[\\/]/.test(lit) || /\.[a-z0-9]{1,8}$/i.test(lit)) {
      pathCandidates.push(lit);
    }
  }
  return pathCandidates.length > 0 && pathCandidates.every((p) => isDocFilePath(p) || isNullDevice(p));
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

function quoteArgForShell(arg) {
  const s = String(arg ?? '');
  if (!s) return "''";
  if (!/[\s'"\\$`;&|<>()!]/.test(s)) return s;
  if (!s.includes("'")) return `'${s}'`;
  return `"${s.replace(/(["\\$`])/g, '\\$1')}"`;
}

function checkCodeArgv(rawBin, rawArgs, ctx) {
  const unwrapped = unwrapSegment([rawBin, ...rawArgs]);
  if (!unwrapped) return null;
  const cmd = unwrapped.cmd.replace(/\.com$/i, '');
  const args = unwrapped.rawArgs;
  if (SHELL_BINS.has(cmd)) {
    const cArg = findShellCArg(args);
    if (cArg) return checkCommandText(unquoteShellWord(cArg), { ...ctx, depth: ctx.depth + 1 });
  }
  if (POWERSHELL_BINS.has(cmd) || CMD_BINS.has(cmd)) {
    const joined = [rawBin, ...rawArgs].map(quoteArgForShell).join(' ');
    return checkCommandText(joined, { ...ctx, depth: ctx.depth + 1 });
  }
  const joined = [rawBin, ...rawArgs].map(quoteArgForShell).join(' ');
  return checkCommandText(joined, { ...ctx, depth: ctx.depth + 1 });
}

const PATH_DATA_WRITE_CALLS = new Set([
  'writefile', 'writefilesync', 'appendfile', 'appendfilesync',
  'writetextfile', 'writetextfilesync',
  'writealltext', 'writealllines', 'writeallbytes', 'appendalltext', 'appendalllines',
]);
const PATH_ONLY_WRITE_CALLS = new Set(['truncate', 'truncatesync']);
const ALWAYS_DEST_SECOND_ARG_CALLS = new Set(['copyfile', 'copyfilesync', 'cpsync', 'renamesync', 'copy2']);
const RECEIVER_PATH_WRITE_CALLS = new Set(['write_text', 'write_bytes']);
const HANDLE_WRITE_METHOD_CALLS = new Set(['write', 'writesync', 'writelines', 'writeline', 'end', 'puts']);
const DIRECT_FILE_WRITE_RECEIVERS = new Set(['bun', 'file', 'io']);
const FS_RENAME_RECEIVERS = new Set(['fs', 'promises', 'os', 'file', 'fileutils', 'shutil']);
const FS_COPY_MOVE_RECEIVERS = new Set(['fs', 'promises', 'shutil', 'fileutils', 'file']);
const NON_PATH_OPEN_RECEIVERS = new Set(['io', 'fs', 'promises', 'file', 'deno']);
const RELEVANT_WRITE_CALLS = new Set([
  ...PATH_DATA_WRITE_CALLS,
  ...PATH_ONLY_WRITE_CALLS,
  ...ALWAYS_DEST_SECOND_ARG_CALLS,
  ...RECEIVER_PATH_WRITE_CALLS,
  ...HANDLE_WRITE_METHOD_CALLS,
  'rename', 'copy', 'cp', 'move', 'replace',
  'open', 'opensync', 'create', 'createsync', 'createwritestream', 'streamwriter',
  'print', 'say',
]);
const SAFE_DOC_PATH_HELPERS = new Set(['path', 'join', 'resolve', 'pathbuf', 'string', 'os', 'r', 'f', 'b', 'u']);
const OPEN_WRITE_MODE_RE = /^(?:[rbtuUsx]*[wax+][rbtuUsxwax+]*)(?::|$)/;
const OPEN_WRITE_CONST_RE = /\bO_(?:WRONLY|RDWR|CREAT|TRUNC|APPEND)\b/;
const OPEN_WRITE_OPT_OBJ_RE = /\b(?:write|append|create|truncate)\s*:\s*true\b/i;

function splitCallArgs(body, options = {}) {
  const { allowHashComment = true, allowJsRegex = false } = options;
  const args = [];
  let start = 0;
  let paren = 0;
  let bracket = 0;
  let brace = 0;
  for (let i = 0; i < body.length; i++) {
    const c = body[i];
    if (c === "'" || c === '"' || c === '`') {
      i = skipCodeStringForward(body, i);
      continue;
    }
    const commentEnd = skipCodeCommentForward(body, i, allowHashComment);
    if (commentEnd >= 0) {
      i = commentEnd;
      continue;
    }
    if (allowJsRegex && c === '/') {
      const reEnd = skipJsRegexLiteralForward(body, i);
      if (reEnd >= 0) {
        i = reEnd;
        continue;
      }
    }
    if (c === '(') paren++;
    else if (c === ')' && paren > 0) paren--;
    else if (c === '[') bracket++;
    else if (c === ']' && bracket > 0) bracket--;
    else if (c === '{') brace++;
    else if (c === '}' && brace > 0) brace--;
    else if (c === ',' && paren === 0 && bracket === 0 && brace === 0) {
      args.push(body.slice(start, i).trim());
      start = i + 1;
    }
  }
  const tail = body.slice(start).trim();
  if (tail || args.length) args.push(tail);
  return args;
}

function stripStringsFromExpr(expr) {
  let out = '';
  for (let i = 0; i < expr.length; i++) {
    const c = expr[i];
    if (c === "'" || c === '"' || c === '`') {
      i = skipCodeStringForward(expr, i);
      out += ' ';
      continue;
    }
    out += c;
  }
  return out;
}

function exprReferencesVar(expr, varSet) {
  if (!expr || !varSet.size) return false;
  const cleaned = stripStringsFromExpr(expr);
  for (const m of cleaned.matchAll(/\$?([A-Za-z_][A-Za-z0-9_]*)/g)) {
    if (varSet.has(m[1].toLowerCase())) return true;
  }
  return false;
}

function exprTargetsWslConfig(expr, wslPathVars) {
  if (!expr) return false;
  if (WSLCONFIG_IN_SCRIPT_RE.test(expr)) return true;
  for (const lit of extractStringLiterals(expr)) {
    if (isWslConfigPath(lit) || WSLCONFIG_IN_SCRIPT_RE.test(lit)) return true;
  }
  return exprReferencesVar(expr, wslPathVars);
}

function exprIsDocTarget(expr, docPathVars, wslPathVars) {
  if (!expr || exprTargetsWslConfig(expr, wslPathVars)) return false;
  const trimmed = expr.trim();
  const bareVar = trimmed.match(/^\$?([A-Za-z_][A-Za-z0-9_]*)$/);
  if (bareVar) return docPathVars.has(bareVar[1].toLowerCase());
  const cleaned = stripStringsFromExpr(trimmed);
  if (/\|\||\?\?|\?/.test(cleaned)) return false;
  for (const m of cleaned.matchAll(/\$?([A-Za-z_][A-Za-z0-9_]*)/g)) {
    const id = m[1].toLowerCase();
    if (!SAFE_DOC_PATH_HELPERS.has(id) && !docPathVars.has(id)) return false;
  }
  return allWritePathLiteralsAreDocs(trimmed);
}

function exprHasSparseTrue(expr, sparseDataVars) {
  if (!expr) return false;
  if (SPARSE_VHD_TRUE_RE.test(expr)) return true;
  return exprReferencesVar(expr, sparseDataVars);
}

function countPrecedingBackslashes(str, idx) {
  let n = 0;
  for (let k = idx - 1; k >= 0 && str[k] === '\\'; k--) n++;
  return n;
}

function extractReceiverExpr(code, sepIdx, maxSpan = 2048) {
  const floor = Math.max(0, sepIdx - maxSpan);
  let k = sepIdx - 1;
  while (k >= floor && (/\s/.test(code[k]) || code[k] === '?')) k--;
  const end = k + 1;
  while (k >= floor) {
    const c = code[k];
    if (c === ')' || c === ']' || c === '}') {
      const close = c;
      const open = close === ')' ? '(' : close === ']' ? '[' : '{';
      let depth = 1;
      k--;
      while (k >= floor && depth > 0) {
        const ch = code[k];
        if ((ch === "'" || ch === '"' || ch === '`') && countPrecedingBackslashes(code, k) % 2 === 0) {
          const q = ch;
          k--;
          while (k >= floor) {
            if (code[k] === q && countPrecedingBackslashes(code, k) % 2 === 0) break;
            k--;
          }
          k--;
          continue;
        }
        if (ch === close) depth++;
        else if (ch === open) depth--;
        k--;
      }
      continue;
    }
    if (/[A-Za-z0-9_$.:?]/.test(c)) {
      k--;
      continue;
    }
    break;
  }
  return code.slice(k + 1, end).trim();
}

function receiverTailIdent(receiver) {
  if (!receiver) return '';
  const m = receiver.match(/([A-Za-z_][A-Za-z0-9_]*)\s*$/);
  return m ? m[1].toLowerCase() : '';
}

function isWriteModeExpr(modeExpr, writeModeVars) {
  if (!modeExpr) return false;
  if (OPEN_WRITE_CONST_RE.test(modeExpr) || OPEN_WRITE_OPT_OBJ_RE.test(modeExpr)) return true;
  for (const lit of extractStringLiterals(modeExpr)) {
    if (OPEN_WRITE_MODE_RE.test(lit.trim())) return true;
  }
  return writeModeVars ? exprReferencesVar(modeExpr, writeModeVars) : false;
}

function inspectOpenCallArgs(args, receiver = '', writeModeVars = null) {
  if (!args.length && !receiver) return { isWrite: false, targetExpr: '', handleVar: '' };
  const recvTail = receiverTailIdent(receiver);

  // Python `Path(...).open('w')` / `p.open(mode='w')`: path is the receiver, mode is arg 0 or mode=.
  if (receiver && !(recvTail && NON_PATH_OPEN_RECEIVERS.has(recvTail))) {
    let modeExpr = args[0] || '';
    for (const arg of args) {
      const kw = arg.match(/^\s*mode\s*=\s*([\s\S]+)$/);
      if (kw) {
        modeExpr = kw[1].trim();
        break;
      }
    }
    return { isWrite: isWriteModeExpr(modeExpr, writeModeVars), targetExpr: receiver, handleVar: '' };
  }

  // Perl 3-arg `open($fh, '>', path)` / `open FH, '>', path` or 2-arg `open($fh, ">$path")`
  if (args.length >= 2) {
    const a1Strs = extractStringLiterals(args[1]);
    const modeStr = a1Strs.length === 1 ? a1Strs[0].trim() : '';
    const fhMatch =
      args[0].match(/\$([A-Za-z_][A-Za-z0-9_]*)/) ||
      args[0].match(/^\s*([A-Z][A-Z0-9_]*)\s*$/);
    if (args.length >= 3 && /^[+]*>{1,2}/.test(modeStr)) {
      return { isWrite: true, targetExpr: args[2], handleVar: fhMatch ? fhMatch[1].toLowerCase() : '' };
    }
    const perl2 = modeStr.match(/^[+]*>{1,2}(.+)$/);
    if (perl2 && fhMatch) {
      return { isWrite: true, targetExpr: perl2[1].trim(), handleVar: fhMatch[1].toLowerCase() };
    }
  }

  let targetExpr = args[0] || '';
  let modeExpr = args[1] || '';
  for (const arg of args) {
    const fileKw = arg.match(/^\s*file\s*=\s*([\s\S]+)$/);
    if (fileKw) targetExpr = fileKw[1].trim();
    const modeKw = arg.match(/^\s*mode\s*=\s*([\s\S]+)$/);
    if (modeKw) modeExpr = modeKw[1].trim();
  }
  return { isWrite: isWriteModeExpr(modeExpr, writeModeVars), targetExpr, handleVar: '' };
}

function extractChainedOpenTarget(receiver, lexOpts = {}, writeModeVars = null) {
  if (!receiver) return null;
  const bunFileIdx = receiver.search(/(?:^|[^A-Za-z0-9_$])Bun\s*\??\.\s*file\s*\(/);
  if (bunFileIdx >= 0) {
    const parenIdx = receiver.indexOf('(', bunFileIdx);
    const parsed = scanCodeParenArgs(receiver, parenIdx, { maxSpan: 4096, ...lexOpts });
    if (parsed) {
      const args = splitCallArgs(parsed.body, lexOpts);
      return { isWrite: true, targetExpr: args[0] || '' };
    }
  }
  const openIdx = receiver.search(/(?:^|[^A-Za-z0-9_$])(?:open|openSync|createWriteStream|StreamWriter)\s*\(/i);
  if (openIdx < 0) return null;
  const parenIdx = receiver.indexOf('(', openIdx);
  if (parenIdx < 0) return null;
  const parsed = scanCodeParenArgs(receiver, parenIdx, { maxSpan: 4096, ...lexOpts });
  if (!parsed) return null;
  const args = splitCallArgs(parsed.body, lexOpts);
  const nameMatch = receiver.slice(openIdx, parenIdx).match(/([A-Za-z_][A-Za-z0-9_]*)\s*$/);
  const callLower = nameMatch ? nameMatch[1].toLowerCase() : '';
  if (callLower === 'createwritestream' || callLower === 'streamwriter') {
    return { isWrite: true, targetExpr: args[0] || '' };
  }
  const dotIdx = receiver.lastIndexOf('.', openIdx + 1);
  const innerReceiver = dotIdx >= 0 ? extractReceiverExpr(receiver, dotIdx) : '';
  const info = inspectOpenCallArgs(args, innerReceiver, writeModeVars);
  return { isWrite: info.isWrite, targetExpr: info.targetExpr };
}

function readRhsExpr(code, startIdx, lexOpts = {}) {
  const { allowHashComment = true, allowJsRegex = false } = lexOpts;
  let m = startIdx;
  while (m < code.length && /\s/.test(code[m])) m++;
  const exprStart = m;
  let paren = 0;
  let bracket = 0;
  let brace = 0;
  const limit = Math.min(code.length, exprStart + 2000);
  while (m < limit) {
    const c = code[m];
    if (c === "'" || c === '"' || c === '`') {
      m = skipCodeStringForward(code, m) + 1;
      continue;
    }
    const commentEnd = skipCodeCommentForward(code, m, allowHashComment);
    if (commentEnd >= 0) {
      if (code[m] === '/' && code[m + 1] === '*') {
        m = commentEnd + 1;
        continue;
      }
      break;
    }
    if (allowJsRegex && c === '/') {
      const reEnd = skipJsRegexLiteralForward(code, m);
      if (reEnd >= 0) {
        m = reEnd + 1;
        continue;
      }
    }
    if (c === '(') paren++;
    else if (c === ')' && paren > 0) paren--;
    else if (c === '[') bracket++;
    else if (c === ']' && bracket > 0) bracket--;
    else if (c === '{') brace++;
    else if (c === '}' && brace > 0) brace--;
    else if (paren === 0 && bracket === 0 && brace === 0) {
      if (c === ';') break;
      if (c === '\n') {
        const before = code.slice(exprStart, m).trimEnd();
        const lastCh = before[before.length - 1] || '';
        if (lastCh !== '+' && lastCh !== '\\' && lastCh !== ',' && lastCh !== '(' && lastCh !== '[' && lastCh !== '=') {
          break;
        }
      }
    }
    m++;
  }
  return code.slice(exprStart, m).trim();
}

function detectJsLikeCode(code, ctx = {}) {
  const rt = String(ctx.runtime || '').toLowerCase();
  if (rt === 'node' || rt === 'bun' || rt === 'deno' || rt === 'tsx') return true;
  if (rt === 'python' || rt === 'python3' || rt === 'ruby' || rt === 'perl') return false;
  const src = String(ctx.sourceLabel || '').toLowerCase();
  if (/\.(?:[cm]?jsx?|[cm]?tsx?)$/.test(src)) return true;
  if (/\.(?:py|rb|pl|ps1|psm1|sh|bash|zsh|ipynb)$/.test(src)) return false;
  if (ctx.codeOpts?.allowPercentX || ctx.codeOpts?.allowPerlQx || ctx.codeOpts?.allowPerlOpen) return false;
  if (/^#![^\n]*\b(?:node|bun|deno|tsx)\b/.test(code)) return true;
  if (/^#![^\n]*\b(?:python3?|ruby|perl)\b/.test(code)) return false;
  return /\b(?:const|let|var|function|export|require)\b|=>/.test(code);
}

function scanTemplateSegment(code, startIdx) {
  let m = startIdx;
  while (m < code.length) {
    const c = code[m];
    if (c === '\\') {
      m += 2;
      continue;
    }
    if (c === '$' && code[m + 1] === '{') return { kind: 'expr', idx: m + 1 };
    if (c === '`') return { kind: 'end', idx: m };
    m++;
  }
  return { kind: 'end', idx: code.length - 1 };
}

function makeScopeFrame() {
  return {
    declared: new Set(),
    wslPathVars: new Set(),
    docPathVars: new Set(),
    sparseDataVars: new Set(),
    docHandleVars: new Set(),
    nonDocWriteHandleVars: new Set(),
    writeModeVars: new Set(),
  };
}

function makeScopedVarView(frames, key) {
  return {
    get size() {
      for (let idx = frames.length - 1; idx >= 0; idx--) {
        if (frames[idx][key].size > 0) return 1;
      }
      return 0;
    },
    has(v) {
      for (let idx = frames.length - 1; idx >= 0; idx--) {
        const frame = frames[idx];
        if (frame[key].has(v)) return true;
        if (frame.declared.has(v)) return false;
      }
      return false;
    },
  };
}

function scanDirectFileWrites(code, ctx = {}) {
  const isJsLike = detectJsLikeCode(code, ctx);
  const allowHashComment = !isJsLike;
  const allowJsRegex = isJsLike;
  const lexOpts = { allowHashComment, allowJsRegex };

  const frames = [makeScopeFrame()];
  const wslPathVars = makeScopedVarView(frames, 'wslPathVars');
  const docPathVars = makeScopedVarView(frames, 'docPathVars');
  const sparseDataVars = makeScopedVarView(frames, 'sparseDataVars');
  const docHandleVars = makeScopedVarView(frames, 'docHandleVars');
  const nonDocWriteHandleVars = makeScopedVarView(frames, 'nonDocWriteHandleVars');
  const writeModeVars = makeScopedVarView(frames, 'writeModeVars');

  const currentFrame = () => frames[frames.length - 1];
  const findTargetFrame = (v, isNewDecl) => {
    if (isNewDecl) return currentFrame();
    for (let idx = frames.length - 1; idx >= 0; idx--) {
      const f = frames[idx];
      if (
        f.declared.has(v) ||
        f.wslPathVars.has(v) ||
        f.docPathVars.has(v) ||
        f.sparseDataVars.has(v) ||
        f.docHandleVars.has(v) ||
        f.nonDocWriteHandleVars.has(v) ||
        f.writeModeVars.has(v)
      ) {
        return f;
      }
    }
    return currentFrame();
  };

  const clearVarInFrame = (frame, v) => {
    frame.wslPathVars.delete(v);
    frame.docPathVars.delete(v);
    frame.sparseDataVars.delete(v);
    frame.docHandleVars.delete(v);
    frame.nonDocWriteHandleVars.delete(v);
    frame.writeModeVars.delete(v);
  };

  const classifyHandleVar = (varName, targetExpr, frame = currentFrame()) => {
    if (!varName) return;
    frame.declared.add(varName);
    clearVarInFrame(frame, varName);
    if (exprTargetsWslConfig(targetExpr, wslPathVars)) frame.wslPathVars.add(varName);
    else if (exprIsDocTarget(targetExpr, docPathVars, wslPathVars)) frame.docHandleVars.add(varName);
    else frame.nonDocWriteHandleVars.add(varName);
  };

  const checkPathAndData = (targetExpr, dataExprs) => {
    if (exprTargetsWslConfig(targetExpr, wslPathVars)) return 'wslconfig';
    if (dataExprs.some((d) => exprHasSparseTrue(d, sparseDataVars)) && !exprIsDocTarget(targetExpr, docPathVars, wslPathVars)) {
      return 'sparse';
    }
    return null;
  };

  const bindTrailingHandle = (endIdx, targetExpr) => {
    const tail = code.slice(endIdx + 1, endIdx + 80);
    const asMatch = tail.match(/^\s+as\s+([A-Za-z_][A-Za-z0-9_]*)/);
    if (asMatch) classifyHandleVar(asMatch[1].toLowerCase(), targetExpr);
    const rbBlockMatch = tail.match(/^\s*(?:\{|do)\s*\|\s*([A-Za-z_][A-Za-z0-9_]*)\s*\|/);
    if (rbBlockMatch) classifyHandleVar(rbBlockMatch[1].toLowerCase(), targetExpr);
  };

  const inspectParenCall = (lower, receiver, recvTail, parsed) => {
    const args = splitCallArgs(parsed.body, lexOpts);
    if (PATH_DATA_WRITE_CALLS.has(lower)) {
      if ((lower === 'writefile' || lower === 'appendfile') && receiver && recvTail !== 'fs' && recvTail !== 'promises') {
        const handleMatch = receiver.match(/^\$?([A-Za-z_][A-Za-z0-9_]*)$/);
        const handleKey = handleMatch ? handleMatch[1].toLowerCase() : '';
        const isTrackedHandle =
          Boolean(handleKey) &&
          (wslPathVars.has(handleKey) || docHandleVars.has(handleKey) || nonDocWriteHandleVars.has(handleKey));
        if (isTrackedHandle || args.length === 1) {
          if (handleKey && wslPathVars.has(handleKey)) return 'wslconfig';
          if ((!handleKey || !docHandleVars.has(handleKey)) && args.some((a) => exprHasSparseTrue(a, sparseDataVars))) {
            return 'sparse';
          }
          return null;
        }
      }
      return checkPathAndData(args[0] || '', args.slice(1));
    }
    if (lower === 'write' && DIRECT_FILE_WRITE_RECEIVERS.has(recvTail)) {
      return checkPathAndData(args[0] || '', args.slice(1));
    }
    if (lower === 'writesync' && (!receiver || recvTail === 'fs')) {
      const fdMatch = (args[0] || '').trim().match(/^\$?([A-Za-z_][A-Za-z0-9_]*)$/);
      const fdKey = fdMatch ? fdMatch[1].toLowerCase() : '';
      if (fdKey && wslPathVars.has(fdKey)) return 'wslconfig';
      if ((!fdKey || !docHandleVars.has(fdKey)) && args.slice(1).some((a) => exprHasSparseTrue(a, sparseDataVars))) {
        return 'sparse';
      }
      return null;
    }
    if (PATH_ONLY_WRITE_CALLS.has(lower)) {
      return exprTargetsWslConfig(args[0] || '', wslPathVars) ? 'wslconfig' : null;
    }
    if ((lower === 'create' || lower === 'createsync') && recvTail === 'deno') {
      return exprTargetsWslConfig(args[0] || '', wslPathVars) ? 'wslconfig' : null;
    }
    if (ALWAYS_DEST_SECOND_ARG_CALLS.has(lower)) {
      return args.length >= 2 && exprTargetsWslConfig(args[1], wslPathVars) ? 'wslconfig' : null;
    }
    if (lower === 'rename' && (!receiver || FS_RENAME_RECEIVERS.has(recvTail))) {
      return args.length >= 2 && exprTargetsWslConfig(args[1], wslPathVars) ? 'wslconfig' : null;
    }
    if ((lower === 'copy' || lower === 'cp' || lower === 'move') && FS_COPY_MOVE_RECEIVERS.has(recvTail)) {
      return args.length >= 2 && exprTargetsWslConfig(args[1], wslPathVars) ? 'wslconfig' : null;
    }
    if (lower === 'replace') {
      if (recvTail === 'os') {
        return args.length >= 2 && exprTargetsWslConfig(args[1], wslPathVars) ? 'wslconfig' : null;
      }
      if (/Path\s*\(/.test(receiver)) {
        return args.length >= 1 && exprTargetsWslConfig(args[0], wslPathVars) ? 'wslconfig' : null;
      }
      return null;
    }
    if (RECEIVER_PATH_WRITE_CALLS.has(lower)) {
      return checkPathAndData(receiver, args);
    }
    if (lower === 'createwritestream' || lower === 'streamwriter') {
      if (exprTargetsWslConfig(args[0] || '', wslPathVars)) return 'wslconfig';
      bindTrailingHandle(parsed.endIdx, args[0] || '');
      return null;
    }
    if (lower === 'open' || lower === 'opensync') {
      const info = inspectOpenCallArgs(args, receiver, writeModeVars);
      if (info.isWrite) {
        if (exprTargetsWslConfig(info.targetExpr, wslPathVars)) return 'wslconfig';
        if (info.handleVar) classifyHandleVar(info.handleVar, info.targetExpr);
        bindTrailingHandle(parsed.endIdx, info.targetExpr);
      }
      return null;
    }
    if (HANDLE_WRITE_METHOD_CALLS.has(lower) && receiver && recvTail !== 'stdout' && recvTail !== 'stderr') {
      const chained = extractChainedOpenTarget(receiver, lexOpts, writeModeVars);
      if (chained) {
        return checkPathAndData(chained.targetExpr, args);
      }
      const handleMatch = receiver.match(/^\$?([A-Za-z_][A-Za-z0-9_]*)$/);
      const handleKey = handleMatch ? handleMatch[1].toLowerCase() : '';
      if (handleKey && wslPathVars.has(handleKey)) return 'wslconfig';
      if ((!handleKey || !docHandleVars.has(handleKey)) && args.some((a) => exprHasSparseTrue(a, sparseDataVars))) {
        return 'sparse';
      }
    }
    return null;
  };

  const delimStack = [];
  for (let i = 0; i < code.length; i++) {
    const ch = code[i];
    if (ch === "'" || ch === '"') {
      i = skipCodeStringForward(code, i);
      continue;
    }
    if (ch === '`') {
      const seg = scanTemplateSegment(code, i + 1);
      if (seg.kind === 'expr') {
        delimStack.push('template');
        i = seg.idx;
      } else {
        i = seg.idx;
      }
      continue;
    }
    const commentEnd = skipCodeCommentForward(code, i, allowHashComment);
    if (commentEnd >= 0) {
      i = commentEnd;
      continue;
    }
    if (allowJsRegex && ch === '/') {
      const reEnd = skipJsRegexLiteralForward(code, i);
      if (reEnd >= 0) {
        i = reEnd;
        continue;
      }
    }
    if (ch === '(' || ch === '[' || ch === '{') {
      delimStack.push(ch);
      if (ch === '{') frames.push(makeScopeFrame());
      continue;
    }
    if (ch === ')' || ch === ']' || ch === '}') {
      if (ch === '}' && delimStack[delimStack.length - 1] === 'template') {
        delimStack.pop();
        const seg = scanTemplateSegment(code, i + 1);
        if (seg.kind === 'expr') {
          delimStack.push('template');
          i = seg.idx;
        } else {
          i = seg.idx;
        }
        continue;
      }
      const popped = delimStack.pop();
      if (popped === '{' && frames.length > 1) frames.pop();
      continue;
    }

    if (!/[A-Za-z_$]/.test(ch)) continue;
    let j = i + 1;
    while (j < code.length && /[A-Za-z0-9_$]/.test(code[j])) j++;
    const rawIdent = code.slice(i, j);
    const ident = rawIdent.startsWith('$') ? rawIdent.slice(1) : rawIdent;
    const lower = ident.toLowerCase();

    let afterHoriz = j;
    while (afterHoriz < code.length && (code[afterHoriz] === ' ' || code[afterHoriz] === '\t')) afterHoriz++;

    // Statement-level variable declarations and assignments (top-level or inside `{ ... }` blocks such as callbacks/IIFEs).
    const atStmtScope = delimStack.length === 0 || delimStack[delimStack.length - 1] === '{';
    if (ident && atStmtScope) {
      let assignIdx = afterHoriz;
      if (code[assignIdx] === ':' && code[assignIdx + 1] !== ':') {
        let t = assignIdx + 1;
        const tLim = Math.min(code.length, assignIdx + 120);
        while (t < tLim && /[A-Za-z0-9_$.<>[\]|&?, \t]/.test(code[t])) t++;
        if (
          (code[t] === '=' && code[t + 1] !== '=' && code[t + 1] !== '>') ||
          code[t] === ';' ||
          code[t] === '\n' ||
          code[t] === '\r'
        ) {
          assignIdx = t;
        }
      }
      const isPlainAssign = code[assignIdx] === '=' && code[assignIdx + 1] !== '=' && code[assignIdx + 1] !== '>';
      const isPlusAssign = code[assignIdx] === '+' && code[assignIdx + 1] === '=';
      const beforeWord = code.slice(Math.max(0, i - 16), i);
      const declMatch = beforeWord.match(/(?:^|[;\n\r{}\s])((?:const|let|var|my|local|our|export)\s+)?$/);
      const declKw = declMatch?.[1]?.trim().toLowerCase() || '';
      if (
        declKw &&
        (code[assignIdx] === ';' || code[assignIdx] === '\n' || code[assignIdx] === '\r') &&
        !isPlainAssign &&
        !isPlusAssign
      ) {
        const declFrame = declKw === 'var' || declKw === 'our' ? frames[0] : currentFrame();
        declFrame.declared.add(lower);
        clearVarInFrame(declFrame, lower);
        i = j - 1;
        continue;
      }
      if ((isPlainAssign || isPlusAssign) && declMatch && !/[.<>!+\-*/%&|^:]$/.test(beforeWord.trimEnd())) {
        const rhsStart = isPlusAssign ? assignIdx + 2 : assignIdx + 1;
        const rhs = readRhsExpr(code, rhsStart, lexOpts);
        const varKey = lower;
        const isNewDecl = Boolean(declKw) && !isPlusAssign;
        const targetFrame =
          declKw === 'var' || declKw === 'our'
            ? frames[0]
            : findTargetFrame(varKey, isNewDecl);
        if (isNewDecl) targetFrame.declared.add(varKey);
        if (!isPlusAssign) {
          clearVarInFrame(targetFrame, varKey);
        } else {
          targetFrame.docPathVars.delete(varKey);
          targetFrame.docHandleVars.delete(varKey);
        }
        const openHandle = extractChainedOpenTarget(rhs, lexOpts, writeModeVars);
        if (openHandle && openHandle.isWrite) {
          classifyHandleVar(varKey, openHandle.targetExpr, targetFrame);
        } else {
          if (exprTargetsWslConfig(rhs, wslPathVars)) targetFrame.wslPathVars.add(varKey);
          else if (!isPlusAssign && exprIsDocTarget(rhs, docPathVars, wslPathVars)) targetFrame.docPathVars.add(varKey);
          if (exprHasSparseTrue(rhs, sparseDataVars)) targetFrame.sparseDataVars.add(varKey);
          if (isWriteModeExpr(rhs, null)) targetFrame.writeModeVars.add(varKey);
        }
        i = j - 1;
        continue;
      }
    }

    // Fast-path filter: skip receiver extraction and paren scanning for all non-write identifiers.
    if (!RELEVANT_WRITE_CALLS.has(lower)) {
      i = j - 1;
      continue;
    }

    let prev = i - 1;
    while (prev >= 0 && /\s/.test(code[prev])) prev--;
    let receiver = '';
    if (prev >= 0 && code[prev] === '.') {
      receiver = extractReceiverExpr(code, prev);
    } else if (prev >= 1 && ((code[prev] === ':' && code[prev - 1] === ':') || (code[prev] === '>' && code[prev - 1] === '-'))) {
      receiver = extractReceiverExpr(code, prev - 1);
    }
    const recvTail = receiverTailIdent(receiver);

    let afterCall = afterHoriz;
    while (afterCall < code.length && /\s/.test(code[afterCall])) afterCall++;

    if (code[afterCall] === '(') {
      const parsed = scanCodeParenArgs(code, afterCall, { maxSpan: 32768, ...lexOpts });
      if (parsed) {
        const hit = inspectParenCall(lower, receiver, recvTail, parsed);
        if (hit) return hit;
      }
      i = j - 1;
      continue;
    }

    // Paren-free forms: PowerShell StreamWriter, Ruby `File.write`/`File.open`, Perl `open`/`print $fh`.
    if (lower === 'streamwriter' && afterHoriz > j) {
      const tail = scanCodeStatementTail(code, afterHoriz, { maxSpan: 1000, ...lexOpts }).body;
      if (tail && exprTargetsWslConfig(tail, wslPathVars)) return 'wslconfig';
    } else if (
      (lower === 'write' || lower === 'open') &&
      DIRECT_FILE_WRITE_RECEIVERS.has(recvTail) &&
      afterHoriz > j &&
      /^['"`$\[A-Za-z_]/.test(code[afterHoriz] || '')
    ) {
      const tailRes = scanCodeStatementTail(code, afterHoriz, { maxSpan: 1000, ...lexOpts });
      const args = splitCallArgs(tailRes.body, lexOpts);
      if (lower === 'write') {
        const hit = checkPathAndData(args[0] || '', args.slice(1));
        if (hit) return hit;
      } else {
        const info = inspectOpenCallArgs(args, '', writeModeVars);
        if (info.isWrite) {
          if (exprTargetsWslConfig(info.targetExpr, wslPathVars)) return 'wslconfig';
          bindTrailingHandle(tailRes.endIdx, info.targetExpr);
        }
      }
    } else if (
      lower === 'open' &&
      !receiver &&
      afterHoriz > j &&
      /^(?:(?:my\s+)?\$[A-Za-z_]|[A-Z][A-Z0-9_]*\s*,)/.test(code.slice(afterHoriz, afterHoriz + 32))
    ) {
      const args = splitCallArgs(scanCodeStatementTail(code, afterHoriz, { maxSpan: 1000, ...lexOpts }).body, lexOpts);
      const info = inspectOpenCallArgs(args, '', writeModeVars);
      if (info.isWrite) {
        if (exprTargetsWslConfig(info.targetExpr, wslPathVars)) return 'wslconfig';
        if (info.handleVar) classifyHandleVar(info.handleVar, info.targetExpr);
      }
    } else if ((lower === 'print' || lower === 'say') && !receiver && afterHoriz > j) {
      const fhMatch = code
        .slice(afterHoriz, afterHoriz + 64)
        .match(/^(?:\{\s*\$([A-Za-z_][A-Za-z0-9_]*)\s*\}|\$([A-Za-z_][A-Za-z0-9_]*)|([A-Z][A-Z0-9_]*))\s+/);
      if (fhMatch) {
        const fhKey = (fhMatch[1] || fhMatch[2] || fhMatch[3]).toLowerCase();
        const rest = scanCodeStatementTail(code, afterHoriz + fhMatch[0].length, { maxSpan: 1000, ...lexOpts }).body;
        if (wslPathVars.has(fhKey)) return 'wslconfig';
        if (nonDocWriteHandleVars.has(fhKey) && exprHasSparseTrue(rest, sparseDataVars)) return 'sparse';
      }
    }

    i = j - 1;
  }

  return null;
}

function scanCodeText(code, ctx) {
  if (!code || ctx.depth > MAX_DEPTH) return null;

  const directWriteHit = scanDirectFileWrites(code, ctx);
  if (directWriteHit) {
    if (directWriteHit === 'wslconfig') {
      return `Blocked by Hanster guard-wsl-disk: script${ctx.sourceLabel ? ` (${ctx.sourceLabel})` : ''} writing to ".wslconfig" requires explicit user confirmation.`;
    }
    if (directWriteHit === 'sparse') {
      return 'Blocked by Hanster guard-wsl-disk: writing "sparseVhd=true" can cause Windows WSL sparse VHD data corruption and requires explicit user confirmation.';
    }
  }

  for (const { name, body } of extractCodeCalls(code, ctx.codeOpts)) {
    if (name === 'backtick' || name === 'percentX' || name === 'qx') {
      if (body) {
        const hit = checkCommandText(body, { ...ctx, depth: ctx.depth + 1 });
        if (hit) return hit;
      }
      continue;
    }
    if (name === 'perlOpen') {
      const strs = extractStringLiterals(body);
      if (strs.length >= 2 && (strs[0] === '-|' || strs[0] === '|-')) {
        if (strs.length >= 3) {
          const hit = checkCodeArgv(strs[1], strs.slice(2), ctx);
          if (hit) return hit;
        }
        if (strs[1]) {
          const hit = checkCommandText(strs[1], { ...ctx, depth: ctx.depth + 1 });
          if (hit) return hit;
        }
      } else if (strs.length >= 1 && (/\|\s*$/.test(strs[0]) || /^\s*\|/.test(strs[0]))) {
        const cmdStr = strs[0].replace(/^\s*\|\s*|\s*\|\s*$/g, '').trim();
        if (cmdStr) {
          const hit = checkCommandText(cmdStr, { ...ctx, depth: ctx.depth + 1 });
          if (hit) return hit;
        }
      }
      continue;
    }
    if (name === 'exec' || name === 'execSync' || name === 'system') {
      const effectiveBody = body.replace(/^\s*\{[^{}]*\}\s*,\s*/, '');
      const allStrs = extractStringLiterals(effectiveBody);
      if (allStrs.length >= 2 && (name === 'system' || name === 'exec')) {
        const hit = checkCodeArgv(allStrs[0], allStrs.slice(1), ctx);
        if (hit) return hit;
      }
      const firstStr = effectiveBody.match(/^\s*(?:'((?:\\.|[^'\\])*)'|"((?:\\.|[^"\\])*)"|`((?:\\.|[^`\\])*)`)/);
      const cmdStr = firstStr ? (firstStr[1] ?? firstStr[2] ?? firstStr[3] ?? '') : '';
      if (cmdStr) {
        const hit = checkCommandText(cmdStr, { ...ctx, depth: ctx.depth + 1 });
        if (hit) return hit;
      }
      continue;
    }
    if (name === 'Command') {
      const denoCmd = body.match(/^\s*(?:'([^']+)'|"([^"]+)"|`([^`]+)`)\s*,\s*\{[\s\S]*?\bargs\s*:\s*\[([^\]]*)\]/);
      if (denoCmd) {
        const bin = denoCmd[1] ?? denoCmd[2] ?? denoCmd[3] ?? '';
        const argList = extractStringLiterals(denoCmd[4]);
        const hit = checkCodeArgv(bin, argList, ctx);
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
        const hit = checkCodeArgv(parts[0], parts.slice(1), ctx);
        if (hit) return hit;
        if (RUBY_MULTIARG_CALLS.has(name) && parts.length === 2) {
          const restStrs = extractStringLiterals(effectiveBody.slice(arrayArg[0].length));
          if (restStrs.length) {
            const pairHit = checkCodeArgv(parts[0], restStrs, ctx);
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
      const hit = checkCodeArgv(bin, argList, ctx);
      if (hit) return hit;
      continue;
    }
    if (RUBY_MULTIARG_CALLS.has(name)) {
      const allStrs = extractStringLiterals(effectiveBody);
      if (allStrs.length >= 2) {
        const hit = checkCodeArgv(allStrs[0], allStrs.slice(1), ctx);
        if (hit) return hit;
      }
      const firstStr = effectiveBody.match(/^\s*(?:'((?:\\.|[^'\\])*)'|"((?:\\.|[^"\\])*)"|`((?:\\.|[^`\\])*)`)/);
      const cmdStr = firstStr ? (firstStr[1] ?? firstStr[2] ?? firstStr[3] ?? '') : '';
      if (cmdStr) {
        const hit = checkCommandText(cmdStr, { ...ctx, depth: ctx.depth + 1 });
        if (hit) return hit;
      }
      continue;
    }
    const firstStr = effectiveBody.match(/^\s*(?:'((?:\\.|[^'\\])*)'|"((?:\\.|[^"\\])*)"|`((?:\\.|[^`\\])*)`)/);
    if (firstStr && (name === 'run' || name === 'Popen' || name === 'call' || name === 'check_call' || name === 'check_output')) {
      const cmdStr = firstStr[1] ?? firstStr[2] ?? firstStr[3] ?? '';
      if (cmdStr) {
        const hit = checkCommandText(cmdStr, { ...ctx, depth: ctx.depth + 1 });
        if (hit) return hit;
      }
    }
  }
  return null;
}

function checkCommandText(command, ctx) {
  if (!command || ctx.depth > MAX_DEPTH) return null;

  const wslVars = collectWslConfigVars(command);
  const analysis = analyzeShellCommand(command, {
    cwd: ctx.cwd,
    maxDepth: MAX_DEPTH,
    maxScriptBytes: MAX_SCRIPT_BYTES,
    scriptDir: ctx.scriptDir,
    sourceLabel: ctx.sourceLabel,
    depth: ctx.depth,
  });

  // Track non-exec doc heredocs (including extensions like .mdx/.adoc that analyzer.mjs recursed into).
  const nonExecDocHeredocTargets = new Set();
  for (const hd of analysis.heredocs) {
    if ((hd.cmd === 'cat' || hd.cmd === 'tee') && !hd.pipedToExec && isDocFilePath(hd.targetFile)) {
      nonExecDocHeredocTargets.add(hd.targetFile);
    } else if (hd.body) {
      for (const v of collectWslConfigVars(hd.body)) wslVars.add(v);
    }
  }
  for (const script of analysis.scripts || []) {
    if (script.status === 'ok' && script.content) {
      for (const v of collectWslConfigVars(script.content)) wslVars.add(v);
    }
  }

  // Segments are emitted in depth-first pre-order, so a stack of parent depths propagates
  // upstream `sparseVhd=true` pipes across nested wrappers such as `echo "sparseVhd=true" | ssh host "cat > /tmp/x.ini"`.
  const sparseUpstreamDepths = [];

  for (const seg of analysis.segments) {
    if (seg.sourceLabel && nonExecDocHeredocTargets.has(seg.sourceLabel)) continue;

    while (sparseUpstreamDepths.length && sparseUpstreamDepths[sparseUpstreamDepths.length - 1] >= seg.depth) {
      sparseUpstreamDepths.pop();
    }

    for (const [k, v] of seg.assignments || []) {
      const val = unquotePathWord(v);
      if (isWslConfigPath(val) || WSLCONFIG_IN_SCRIPT_RE.test(val)) wslVars.add(k.toLowerCase());
    }
    for (const nested of seg.nestedCommands || []) {
      for (const v of collectWslConfigVars(nested)) wslVars.add(v);
    }

    const cmd = seg.cmd.replace(/\.com$/i, '');
    const rawArgs = seg.rawArgs;
    const upstreamHasSparse = sparseUpstreamDepths.length > 0 || hasNonSearchSparseUpstream(seg);
    if (seg.nestedCommands?.length && upstreamHasSparse) {
      sparseUpstreamDepths.push(seg.depth);
    }

    // 1. Output redirections (`>`, `>>`, `>|`, `&>`).
    const outputFiles = seg.redirections?.outputFiles || [];
    for (const rawTarget of outputFiles) {
      if (isWslConfigTarget(rawTarget, wslVars)) {
        const target = unquotePathWord(rawTarget);
        return `Blocked by Hanster guard-wsl-disk: redirecting output to "${target}" modifies WSL config and requires explicit user confirmation.`;
      }
    }
    const hasNonDocRedirect = outputFiles.some((rawTarget) => {
      const p = unquotePathWord(rawTarget);
      return p && !isNullDevice(p) && !isDocFilePath(p);
    });
    if (hasNonDocRedirect && !isReadOnlyFilterCmd(cmd, rawArgs) && (segmentMentionsSparse(seg) || upstreamHasSparse)) {
      return 'Blocked by Hanster guard-wsl-disk: writing "sparseVhd=true" can cause Windows WSL sparse VHD data corruption and requires explicit user confirmation.';
    }

    // 2. WSL sparse mode changes (`wsl --set-sparse` / `wsl --manage ... --set-sparse`) and inner commands.
    if (cmd === 'wsl') {
      if (rawArgs.some((a) => /^--set-sparse(?:=.*)?$/i.test(unquoteShellWord(a)))) {
        return 'Blocked by Hanster guard-wsl-disk: changing WSL sparse VHD mode ("wsl ... --set-sparse") requires explicit user confirmation.';
      }
      const inner = extractWslInnerCommand(rawArgs);
      if (inner) {
        const nested = checkCommandText(inner, {
          ...ctx,
          cwd: seg.cwd,
          sourceLabel: seg.sourceLabel || 'wsl',
          depth: seg.depth + 1,
        });
        if (nested) return nested;
      }
      continue;
    }

    // 3. Disk formatting & destructive partition commands.
    if (/^mkfs(?:\.[a-z0-9_+-]+)?$/i.test(cmd) || cmd === 'mke2fs') {
      return `Blocked by Hanster guard-wsl-disk: disk formatting command "${cmd}" requires explicit user confirmation.`;
    }
    if (DISK_CMDS.has(cmd)) {
      return `Blocked by Hanster guard-wsl-disk: disk/partition command "${seg.rawCmd}" requires explicit user confirmation.`;
    }
    if (cmd === 'format' && rawArgs.some((a) => /^[a-z]:$/i.test(unquotePathWord(a)))) {
      return 'Blocked by Hanster guard-wsl-disk: Windows "format <drive>:" command requires explicit user confirmation.';
    }

    // 4. PowerShell content writers (`Set-Content`, `Add-Content`, `Out-File`, etc.).
    if (PS_CONTENT_WRITERS.has(cmd)) {
      for (const rawArg of rawArgs) {
        if (isWslConfigTarget(rawArg, wslVars)) {
          const candidate = unquotePsParamValue(rawArg);
          return `Blocked by Hanster guard-wsl-disk: "${seg.rawCmd}" targeting "${candidate}" modifies WSL config and requires explicit user confirmation.`;
        }
      }
      if (segmentMentionsSparse(seg) || upstreamHasSparse) {
        const targets = extractPsWriterTargets(rawArgs);
        const onlySafeTargets = targets.length > 0 && targets.every((t) => isDocFilePath(t) || isNullDevice(t));
        if (!onlySafeTargets) {
          return 'Blocked by Hanster guard-wsl-disk: writing "sparseVhd=true" can cause Windows WSL sparse VHD data corruption and requires explicit user confirmation.';
        }
      }
      continue;
    }

    // 5. `tee` / `Tee-Object`.
    if (cmd === 'tee' || cmd === 'tee-object') {
      for (const rawArg of rawArgs) {
        if (isWslConfigTarget(rawArg, wslVars)) {
          const candidate = unquotePsParamValue(rawArg);
          return `Blocked by Hanster guard-wsl-disk: "${seg.rawCmd}" writing to "${candidate}" modifies WSL config and requires explicit user confirmation.`;
        }
      }
      if (segmentMentionsSparse(seg) || upstreamHasSparse) {
        const targets = extractTeeTargets(cmd, rawArgs);
        const onlySafeTargets = targets.length > 0 && targets.every((t) => isDocFilePath(t) || isNullDevice(t));
        if (!onlySafeTargets) {
          return 'Blocked by Hanster guard-wsl-disk: writing "sparseVhd=true" can cause Windows WSL sparse VHD data corruption and requires explicit user confirmation.';
        }
      }
      continue;
    }

    // 6. In-place editors (`sed -i`, `perl -i`, `ruby -i`, `awk -i inplace`) and awk internal redirections.
    if ((cmd === 'sed' || cmd === 'perl' || cmd === 'ruby' || cmd === 'awk') && hasInPlaceFlag(cmd, rawArgs)) {
      if (rawArgs.some((a) => isWslConfigTarget(a, wslVars))) {
        return `Blocked by Hanster guard-wsl-disk: in-place "${cmd} -i" targeting ".wslconfig" requires explicit user confirmation.`;
      }
      if (segmentMentionsSparse(seg)) {
        const targets = extractInPlaceTargetFiles(cmd, rawArgs).map((t) => unquotePathWord(t));
        const onlySafeTargets = targets.length > 0 && targets.every((t) => isDocFilePath(t) || isNullDevice(t));
        if (!onlySafeTargets) {
          return 'Blocked by Hanster guard-wsl-disk: writing "sparseVhd=true" can cause Windows WSL sparse VHD data corruption and requires explicit user confirmation.';
        }
      }
    }
    if (cmd === 'awk' && rawArgs.some((a) => AWK_REDIRECT_WSLCONFIG_RE.test(unquoteShellWord(a)))) {
      return 'Blocked by Hanster guard-wsl-disk: "awk" writing to ".wslconfig" requires explicit user confirmation.';
    }

    // 7. `Copy-Item` / `Move-Item` / `cp` / `mv` / `scp` / `rsync` / `install` onto `.wslconfig`.
    if (COPY_MOVE_CMDS.has(cmd) && copyMoveTargetsWslConfig(cmd, rawArgs, wslVars)) {
      return `Blocked by Hanster guard-wsl-disk: "${seg.rawCmd}" overwrites ".wslconfig" and requires explicit user confirmation.`;
    }

    // 8. `dd of=...` and `truncate`.
    if (cmd === 'dd') {
      for (const rawArg of rawArgs) {
        if (/^['"]?of=/i.test(rawArg)) {
          const stripped = rawArg.replace(/^(['"]?)of=/i, '$1');
          const target = unquotePathWord(stripped);
          if (isWslConfigTarget(stripped, wslVars)) {
            return `Blocked by Hanster guard-wsl-disk: "dd of=${target}" modifies WSL config and requires explicit user confirmation.`;
          }
          if (target && !isNullDevice(target) && !isDocFilePath(target) && (segmentMentionsSparse(seg) || upstreamHasSparse)) {
            return 'Blocked by Hanster guard-wsl-disk: writing "sparseVhd=true" can cause Windows WSL sparse VHD data corruption and requires explicit user confirmation.';
          }
        }
      }
    }
    if (cmd === 'truncate' && rawArgs.some((a) => isWslConfigTarget(a, wslVars))) {
      return 'Blocked by Hanster guard-wsl-disk: "truncate" targeting ".wslconfig" requires explicit user confirmation.';
    }

    // 9. PowerShell .NET File writes (`[System.IO.File]::WriteAllText(...)`, `StreamWriter`).
    const rawSegText = segmentRawText(seg);
    if (PS_DOTNET_WRITE_RE.test(rawSegText)) {
      if (WSLCONFIG_IN_SCRIPT_RE.test(rawSegText) || [...wslVars].some((v) => new RegExp(`\\$${v}\\b`, 'i').test(rawSegText))) {
        return 'Blocked by Hanster guard-wsl-disk: .NET file write targeting ".wslconfig" requires explicit user confirmation.';
      }
      if (SPARSE_VHD_TRUE_RE.test(rawSegText) && !allWritePathLiteralsAreDocs(rawSegText)) {
        return 'Blocked by Hanster guard-wsl-disk: writing "sparseVhd=true" can cause Windows WSL sparse VHD data corruption and requires explicit user confirmation.';
      }
    }

    // 10. Inline code runtimes (`python -c`, `node -e`, `ruby -e`, `perl -e`, `deno eval`, piped/herestring code).
    if (seg.inlineCode) {
      const hit = scanCodeText(seg.inlineCode.code, {
        ...ctx,
        cwd: seg.cwd,
        runtime: seg.inlineCode.runtime,
        sourceLabel: seg.sourceLabel || `${seg.inlineCode.runtime} inline`,
        depth: seg.depth + 1,
        codeOpts: codeCallOptions(seg.inlineCode.runtime, '', seg.inlineCode.code),
      });
      if (hit) return hit;
    }

    // 11. Local code script files read by the analyzer (`python3 script.py`, `node script.mjs`, `ruby`, `perl`).
    for (const script of seg.scripts || []) {
      if (script.status === 'ok' && script.isCode) {
        const hit = scanCodeText(script.content, {
          ...ctx,
          cwd: seg.cwd,
          runtime: seg.cmd,
          scriptDir: dirname(script.path),
          sourceLabel: script.rawPath,
          depth: script.depth + 1,
          codeOpts: codeCallOptions(seg.cmd, script.path, script.content),
        });
        if (hit) return hit;
      }
    }
  }

  // 12. Inspect heredoc bodies (both code heredocs like `python3 <<'EOF'` and file writes like `cat <<'EOF' > /tmp/wsl.ini`).
  for (const hd of analysis.heredocs) {
    if (isWslConfigPath(hd.targetFile)) {
      return `Blocked by Hanster guard-wsl-disk: heredoc targeting "${hd.targetFile}" modifies WSL config and requires explicit user confirmation.`;
    }
    if ((hd.cmd === 'cat' || hd.cmd === 'tee') && !hd.pipedToExec && isDocFilePath(hd.targetFile)) {
      continue;
    }
    if (hd.isCode) {
      const hit = scanCodeText(hd.body, {
        ...ctx,
        runtime: hd.cmd,
        sourceLabel: hd.targetFile || 'heredoc',
        depth: hd.depth + 1,
        codeOpts: codeCallOptions(hd.cmd, hd.targetFile, hd.body),
      });
      if (hit) return hit;
      continue;
    }
    if (hd.targetFile && !isNullDevice(hd.targetFile) && !isDocFilePath(hd.targetFile) && SPARSE_VHD_TRUE_RE.test(hd.body)) {
      return 'Blocked by Hanster guard-wsl-disk: writing "sparseVhd=true" can cause Windows WSL sparse VHD data corruption and requires explicit user confirmation.';
    }
  }

  return null;
}

function extractWriteContent(ev) {
  const parts = [];
  const pushStr = (v) => {
    if (typeof v === 'string' && v) parts.push(v);
  };
  if (typeof ev.content === 'string') pushStr(ev.content);
  if (typeof ev.writeContent === 'string') pushStr(ev.writeContent);
  const inp = ev.toolInput && typeof ev.toolInput === 'object' ? ev.toolInput : null;
  if (inp) {
    if (/^NotebookEdit$/i.test(ev.toolName) && String(inp.cell_type || '').toLowerCase() === 'markdown') {
      return '';
    }
    pushStr(inp.content);
    pushStr(inp.new_string);
    pushStr(inp.newString);
    pushStr(inp.new_source);
    pushStr(inp.newSource);
    pushStr(inp.Content);
    pushStr(inp.CodeContent);
    pushStr(inp.Replacement);
    pushStr(inp.ReplacementContent);
    if (Array.isArray(inp.edits)) {
      for (const e of inp.edits) {
        if (!e || typeof e !== 'object') continue;
        pushStr(e.new_string);
        pushStr(e.newString);
        pushStr(e.replacement);
        pushStr(e.Replacement);
      }
    }
    if (Array.isArray(inp.Edits)) {
      for (const e of inp.Edits) {
        if (!e || typeof e !== 'object') continue;
        pushStr(e.Replacement);
        pushStr(e.replacement);
      }
    }
    if (Array.isArray(inp.ReplacementChunks)) {
      for (const c of inp.ReplacementChunks) {
        if (!c || typeof c !== 'object') continue;
        pushStr(c.ReplacementContent);
      }
    }
  }
  return parts.join('\n');
}

function checkWrittenFileContent(filePath, content, cwd, depth, isNotebookCellEdit = false) {
  if (!content || isDocFilePath(filePath)) return null;

  const isShellScript = SHELL_SCRIPT_EXT_RE.test(filePath) || SHELL_SHEBANG_RE.test(content);
  if (isShellScript) {
    return checkCommandText(content, { cwd, scriptDir: '', sourceLabel: filePath, depth });
  }

  const isCodeFile = CODE_FILE_EXT_RE.test(filePath);
  if (!isCodeFile && SPARSE_VHD_TRUE_RE.test(content)) {
    return `Blocked by Hanster guard-wsl-disk: writing "sparseVhd=true" into "${filePath || 'file'}" can cause Windows WSL sparse VHD data corruption and requires explicit user confirmation.`;
  }

  const isNotebook = /\.ipynb$/i.test(filePath);

  const checkNotebookCellSource = (cellSource, cellRuntime = 'python') => {
    const trimmed = cellSource.trimStart();
    if (/^%%(?:bash|sh|zsh|powershell|pwsh|cmd)\b/i.test(trimmed)) {
      const body = trimmed.replace(/^%%[^\r\n]*\r?\n?/, '');
      const magicHit = checkCommandText(body, { cwd, scriptDir: '', sourceLabel: filePath, depth });
      if (magicHit) return magicHit;
    }
    const bangLines = cellSource
      .split(/\r?\n/)
      .filter((l) => /^\s*!/.test(l))
      .map((l) => l.replace(/^\s*!/, ''));
    if (bangLines.length) {
      const bangHit = checkCommandText(bangLines.join('\n'), { cwd, scriptDir: '', sourceLabel: filePath, depth });
      if (bangHit) return bangHit;
    }
    return scanCodeText(cellSource, {
      cwd,
      runtime: cellRuntime,
      scriptDir: '',
      sourceLabel: filePath,
      depth,
      codeOpts: codeCallOptions(cellRuntime, filePath, cellSource),
    });
  };

  if (isNotebook) {
    if (!isNotebookCellEdit) {
      const trimmed = content.trimStart();
      if (trimmed.startsWith('{')) {
        let parsedNb = null;
        try {
          parsedNb = JSON.parse(trimmed);
        } catch {
          parsedNb = null;
        }
        if (parsedNb && Array.isArray(parsedNb.cells)) {
          const lang = String(parsedNb.metadata?.kernelspec?.language || parsedNb.metadata?.language_info?.name || '').toLowerCase();
          const nbRuntime = /(?:javascript|typescript|node|deno|bun)/.test(lang) ? 'node' : 'python';
          for (const cell of parsedNb.cells) {
            if (!cell || String(cell.cell_type || '').toLowerCase() === 'markdown') continue;
            const src = Array.isArray(cell.source) ? cell.source.join('') : typeof cell.source === 'string' ? cell.source : '';
            if (!src) continue;
            const hit = checkNotebookCellSource(src, nbRuntime);
            if (hit) return hit;
          }
          return null;
        }
      }
      const looksLikeJsonFragment =
        trimmed.startsWith('{') || /^[\s,]*["[\]{}]|"(?:source|cells|cell_type)"\s*:/.test(content);
      if (looksLikeJsonFragment) {
        const decodedLines = [];
        for (const m of content.matchAll(/"((?:\\.|[^"\\])*)"(\s*:)?/g)) {
          if (m[2]) continue;
          try {
            decodedLines.push(JSON.parse(`"${m[1]}"`));
          } catch {
            decodedLines.push(m[1]);
          }
        }
        if (decodedLines.length) {
          const decodedHit = checkNotebookCellSource(decodedLines.join('\n'));
          if (decodedHit) return decodedHit;
        }
        if (
          (SPARSE_VHD_TRUE_RE.test(content) || WSLCONFIG_IN_SCRIPT_RE.test(content)) &&
          !/"cell_type"\s*:\s*"markdown"/.test(content)
        ) {
          return `Blocked by Hanster guard-wsl-disk: writing WSL config content into "${filePath || 'notebook'}" requires explicit user confirmation.`;
        }
      }
    }
    const cellHit = checkNotebookCellSource(content);
    if (cellHit) return cellHit;
    return null;
  }

  const codeHit = scanCodeText(content, {
    cwd,
    scriptDir: '',
    sourceLabel: filePath,
    depth,
    codeOpts: codeCallOptions('', filePath, content),
  });
  if (codeHit) return codeHit;

  // Catch extensionless scripts or PowerShell/shell snippets written via Write/Edit/MultiEdit.
  if (!/\.[a-z0-9]{1,8}$/i.test(filePath)) {
    return checkCommandText(content, { cwd, scriptDir: '', sourceLabel: filePath, depth });
  }

  return null;
}

function checkApplyPatch(patchText, cwd, depth) {
  let currentFile = '';
  const addedByFile = new Map();
  for (const line of patchText.split(/\r?\n/)) {
    const header = line.match(PATCH_HEADER_RE);
    if (header) {
      const target = header[1].trim();
      if (isWslConfigPath(target)) {
        return `Blocked by Hanster guard-wsl-disk: patching "${target}" modifies WSL config and requires explicit user confirmation.`;
      }
      currentFile = target;
      continue;
    }
    if (line.startsWith('+') && !line.startsWith('+++')) {
      const added = line.slice(1);
      if (!addedByFile.has(currentFile)) addedByFile.set(currentFile, []);
      addedByFile.get(currentFile).push(added);
    }
  }
  for (const [file, lines] of addedByFile) {
    if (isDocFilePath(file)) continue;
    const hit = checkWrittenFileContent(file, lines.join('\n'), cwd, depth);
    if (hit) return hit;
  }
  return null;
}

export function checkWslDiskEvent(ev, _env = process.env, depth = 0) {
  if (!ev || depth > MAX_DEPTH) return null;
  const cwd = ev.cwd || process.cwd();

  if (ev.toolName === 'apply_patch' && ev.command) {
    return checkApplyPatch(ev.command, cwd, depth);
  }

  if (WRITE_FILE_TOOL_RE.test(ev.toolName)) {
    if (isWslConfigPath(ev.filePath)) {
      return `Blocked by Hanster guard-wsl-disk: editing "${ev.filePath}" modifies WSL config and requires explicit user confirmation.`;
    }
    const content = extractWriteContent(ev);
    if (content) {
      const isNotebookCellEdit = /^(?:NotebookEdit|notebook_edit)$/i.test(ev.toolName);
      return checkWrittenFileContent(ev.filePath || '', content, cwd, depth, isNotebookCellEdit);
    }
    return null;
  }

  if (isShellTool(ev.toolName) && ev.command) {
    return checkCommandText(ev.command, { cwd, scriptDir: '', sourceLabel: '', depth });
  }

  return null;
}

if (isMainModule(import.meta.url)) {
  try {
    const ev = parseEvent(readHookPayload());
    const reason = checkWslDiskEvent(ev);
    if (reason) emitAsk(ev, reason);
    else emitAllow();
  } catch {
    emitAllow();
  }
}
