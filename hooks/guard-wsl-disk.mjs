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
  unquotePathWord,
  unquoteShellWord,
  unwrapSegment,
} from './lib.mjs';

const MAX_DEPTH = 4;
const MAX_SCRIPT_BYTES = 256 * 1024;
const SPARSE_VHD_TRUE_RE = /\bsparsevhd\s*=\s*true\b/i;
const PATCH_HEADER_RE = /^\*\*\* (?:(?:Add|Update|Delete) File|Move to): (.+)$/;
const WRITE_FILE_TOOL_RE =
  /^(Write|Edit|MultiEdit|NotebookEdit|write_file|edit_file|write_to_file|replace_file_content|multi_replace_file_content|write|edit|notebook_edit)$/i;
const DOC_FILE_EXT_RE = /\.(?:md|markdown|mdx|rst|adoc|txt)$/i;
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

const SCRIPT_WRITE_RE =
  /(?:\bwrite_text|\bwrite_bytes|\bwritelines|\bwriteFile(?:Sync)?|\bappendFile(?:Sync)?|\bcreateWriteStream|\bwriteTextFile(?:Sync)?|\bBun\.write|\bFile\.write|\bcopyFile(?:Sync)?|\brename(?:Sync)?|\btruncate(?:Sync)?|\bshutil\.(?:copy|copy2|copyfile|move)|\bos\.(?:replace|rename)|\.write\s*\(|\bopen\s*\([^)]*,\s*(?:mode\s*=\s*)?['"][^'"]*[wax+>]|\[(?:System\.)?IO\.File\]::(?:WriteAll|AppendAll)|\bStreamWriter\b)/i;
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

function scanCodeText(code, ctx) {
  if (!code || ctx.depth > MAX_DEPTH) return null;

  const hasDirectWrite = SCRIPT_WRITE_RE.test(code) || PS_DOTNET_WRITE_RE.test(code);
  if (hasDirectWrite) {
    if (WSLCONFIG_IN_SCRIPT_RE.test(code)) {
      return `Blocked by Hanster guard-wsl-disk: script${ctx.sourceLabel ? ` (${ctx.sourceLabel})` : ''} writing to ".wslconfig" requires explicit user confirmation.`;
    }
    if (SPARSE_VHD_TRUE_RE.test(code) && !allWritePathLiteralsAreDocs(code)) {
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

function checkWrittenFileContent(filePath, content, cwd, depth) {
  if (!content || isDocFilePath(filePath)) return null;

  const isShellScript = SHELL_SCRIPT_EXT_RE.test(filePath) || SHELL_SHEBANG_RE.test(content);
  if (isShellScript) {
    return checkCommandText(content, { cwd, scriptDir: '', sourceLabel: filePath, depth });
  }

  if (SPARSE_VHD_TRUE_RE.test(content)) {
    return `Blocked by Hanster guard-wsl-disk: writing "sparseVhd=true" into "${filePath || 'file'}" can cause Windows WSL sparse VHD data corruption and requires explicit user confirmation.`;
  }

  const isNotebook = /\.ipynb$/i.test(filePath);

  if (isNotebook) {
    // Check Jupyter `%%bash`/`%%sh` cell magic and `!` shell magic lines alongside code content.
    const trimmed = content.trimStart();
    if (/^%%(?:bash|sh|zsh|powershell|pwsh|cmd)\b/i.test(trimmed)) {
      const body = trimmed.replace(/^%%[^\r\n]*\r?\n?/, '');
      const magicHit = checkCommandText(body, { cwd, scriptDir: '', sourceLabel: filePath, depth });
      if (magicHit) return magicHit;
    }
    const bangLines = content
      .split(/\r?\n/)
      .filter((l) => /^\s*!/.test(l))
      .map((l) => l.replace(/^\s*!/, ''));
    if (bangLines.length) {
      const bangHit = checkCommandText(bangLines.join('\n'), { cwd, scriptDir: '', sourceLabel: filePath, depth });
      if (bangHit) return bangHit;
    }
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
      return checkWrittenFileContent(ev.filePath || '', content, cwd, depth);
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
