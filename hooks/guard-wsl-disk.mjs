#!/usr/bin/env node
// PreToolUse guardrail: asks (Claude Code) or blocks (other agents) before changing WSL sparse mode,
// writing .wslconfig, writing sparseVhd=true anywhere, or formatting/clearing disks and partitions.
import { resolve } from 'node:path';
import {
  emitAllow,
  emitAsk,
  findShellCArg,
  isShellTool,
  parseEvent,
  readHookPayload,
  splitShellSegments,
  tokenizeShellWords,
  unquotePathWord,
  unquoteShellWord,
  unwrapCommandTokens,
} from './lib.mjs';

const MAX_DEPTH = 4;
const SPARSE_VHD_TRUE_RE = /\bsparsevhd\s*=\s*true\b/i;
const PATCH_PATH_RE = /^\*\*\* (?:(?:Add|Update|Delete) File|Move to): (.+)$/gm;
const PATCH_ADD_SPARSE_RE = /^\+(?!\+\+)[^\n]*\bsparsevhd\s*=\s*true\b/im;
const WRITE_FILE_TOOL_RE =
  /^(Write|Edit|MultiEdit|write_file|edit_file|write_to_file|replace_file_content|multi_replace_file_content)$/i;

const SHELL_WRAPPERS = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh', 'fish']);
const SSH_OPT_WITH_VALUE = new Set([
  '-B', '-b', '-c', '-D', '-E', '-e', '-F', '-I', '-i', '-J',
  '-L', '-l', '-m', '-O', '-o', '-p', '-Q', '-R', '-S', '-W', '-w',
]);
const PS_OPT_WITH_VALUE = new Set([
  '-executionpolicy', '-ep', '-windowstyle', '-w', '-inputformat', '-if',
  '-outputformat', '-of', '-workingdirectory', '-wd', '-configurationname',
  '-config', '-settingsfile', '-custompipename',
]);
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
const COPY_MOVE_CMDS = new Set([
  'copy-item', 'cpi', 'copy', 'cp', 'move-item', 'mi', 'move', 'mv', 'rename-item', 'rni', 'ren', 'scp', 'rsync', 'install',
]);
const PS_COPY_OPT_WITH_VALUE = new Set(['-filter', '-include', '-exclude', '-credential', '-container', '-fromsession', '-tosession']);
const POSIX_COPY_OPT_WITH_VALUE = new Set(['-S', '--suffix', '--backup', '--preserve', '--reflink', '--sparse', '-m', '-o', '-g']);
const INTERPRETERS = new Set(['python', 'python3', 'node', 'bun', 'deno', 'ruby', 'perl']);
const DISK_CMDS = new Set(['format-volume', 'diskpart', 'clear-disk', 'remove-partition']);
const NULL_DEVICES = new Set(['/dev/null', 'nul', 'nul:']);

const SCRIPT_WRITE_RE =
  /(?:\bwrite_text|\bwrite_bytes|\bwritelines|\bwriteFile(?:Sync)?|\bappendFile(?:Sync)?|\bcreateWriteStream|\bwriteTextFile(?:Sync)?|\bBun\.write|\bFile\.write|\bcopyFile(?:Sync)?|\brename(?:Sync)?|\btruncate(?:Sync)?|\bshutil\.(?:copy|copy2|copyfile|move)|\bos\.(?:replace|rename)|\.write\s*\(|\bopen\s*\([^)]*,\s*(?:mode\s*=\s*)?['"][^'"]*[wax+>]|\[(?:System\.)?IO\.File\]::(?:WriteAll|AppendAll)|\bStreamWriter\b)/i;
const WSLCONFIG_IN_SCRIPT_RE = /(?:^|['"`\\/\s])\.wslconfig(?=['"`\s),;]|$)/i;
const HOME_DIR_DEST_RE = /^(?:~|\$HOME|\$\{HOME\}|\$env:USERPROFILE|%USERPROFILE%)[\\/]?$/i;

const PS_DOTNET_WRITE_RE = /(?:\[(?:System\.)?IO\.File\]::(?:WriteAll|AppendAll)|\bStreamWriter\b)/i;

function normalizeCmdName(raw) {
  if (!raw) return '';
  const cleaned = unquotePathWord(String(raw)).replace(/^\\+/, '');
  const base = cleaned.split(/[\\/]/).pop() || '';
  return base.replace(/\.(?:exe|com|cmd|bat)$/i, '').toLowerCase();
}

export function isWslConfigPath(rawPath) {
  if (!rawPath) return false;
  let cleaned = String(rawPath).trim().replace(/^['"]|['"]$/g, '');
  if (!cleaned) return false;
  // Handle scp/rsync `host:path` while preserving Windows drive letters like `C:\...`.
  const remoteMatch = cleaned.match(/^[A-Za-z0-9_.@-]{2,}:(.+)$/);
  if (remoteMatch) cleaned = remoteMatch[1];
  const base = cleaned.split(/[\\/]/).pop() || '';
  return /^\.wslconfig$/i.test(base);
}

function isNullDevice(target) {
  return NULL_DEVICES.has(String(target || '').trim().toLowerCase());
}

// Scan raw tokens (before unwrapCommandTokens drops redirects) for unquoted output redirections `>`, `>>`, `>|`.
function extractOutputRedirectTargets(rawTokens) {
  const targets = [];
  for (let i = 0; i < rawTokens.length; i++) {
    const tok = rawTokens[i];
    let inSingle = false;
    let inDouble = false;
    let escaped = false;
    for (let j = 0; j < tok.length; j++) {
      const ch = tok[j];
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
      if (!inSingle && !inDouble && ch === '>') {
        let end = j + 1;
        if (tok[end] === '>' || tok[end] === '|') end++;
        // Ignore fd duplications/closings like `2>&1`, `>&2`, `>&-`.
        if (tok[end] === '&' && (end + 1 >= tok.length || /^[\d-]$/.test(tok[end + 1]))) {
          j = end;
          continue;
        }
        const attached = tok.slice(end);
        if (attached) {
          targets.push(unquotePathWord(attached));
        } else if (i + 1 < rawTokens.length) {
          targets.push(unquotePathWord(rawTokens[++i]));
        }
        break;
      }
    }
  }
  return targets;
}

function extractSshCommand(args) {
  let i = 0;
  while (i < args.length) {
    const a = unquoteShellWord(args[i]);
    if (a === '--') {
      i++;
      break;
    }
    if (!a.startsWith('-') || a === '-') break;
    if (SSH_OPT_WITH_VALUE.has(a)) {
      i += 2;
      continue;
    }
    i++;
  }
  // args[i] is `[user@]host`; everything after it is the remote command.
  const rest = args.slice(i + 1);
  if (!rest.length) return '';
  return rest.length === 1 ? unquoteShellWord(rest[0]) : rest.join(' ');
}

function extractPowerShellCommand(args) {
  for (let i = 0; i < args.length; i++) {
    const a = unquoteShellWord(args[i]).toLowerCase();
    if (/^[-/](?:e|ec|enc|encodedcommand)$/.test(a)) {
      const b64 = args[i + 1] ? unquoteShellWord(args[i + 1]) : '';
      if (!b64) return '';
      try {
        return Buffer.from(b64, 'base64').toString('utf16le');
      } catch {
        return '';
      }
    }
    if (/^[-/](?:c|co|com|comm|comma|comman|command)$/.test(a)) {
      const rest = args.slice(i + 1);
      if (!rest.length) return '';
      return rest.length === 1 ? unquoteShellWord(rest[0]) : rest.join(' ');
    }
    if (/^[-/](?:f|file)$/.test(a)) return '';
    if (PS_OPT_WITH_VALUE.has(a)) {
      i++;
      continue;
    }
    if (a.startsWith('-') || a.startsWith('/')) continue;
    const rest = args.slice(i);
    return rest.length === 1 ? unquoteShellWord(rest[0]) : rest.join(' ');
  }
  return '';
}

function extractCmdCommand(args) {
  for (let i = 0; i < args.length; i++) {
    const a = unquoteShellWord(args[i]).toLowerCase();
    if (a === '/c' || a === '/k' || a === '-c') {
      const rest = args.slice(i + 1);
      if (!rest.length) return '';
      return rest.length === 1 ? unquoteShellWord(rest[0]) : rest.join(' ');
    }
  }
  return '';
}

function extractWslInnerCommand(args) {
  for (let i = 0; i < args.length; i++) {
    const a = unquoteShellWord(args[i]).toLowerCase();
    if (a === '--' || a === '-e' || a === '--exec') {
      const rest = args.slice(i + 1);
      return rest.length ? rest.join(' ') : '';
    }
    if (WSL_NON_EXEC_FLAGS.has(a)) return '';
    if (WSL_OPT_WITH_VALUE.has(a)) {
      i++;
      continue;
    }
    if (a.startsWith('-')) continue;
    const rest = args.slice(i);
    return rest.length ? rest.join(' ') : '';
  }
  return '';
}

function hasInPlaceFlag(cmd, args) {
  let afterDash = false;
  for (let i = 0; i < args.length; i++) {
    const a = unquoteShellWord(args[i]);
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
    }
  }
  return false;
}

function stripPsParamPrefix(arg) {
  return arg.replace(/^-(?:LiteralPath|FilePath|Path|Destination|Dest|NewName):/i, '');
}

function copyMoveTargetsWslConfig(cmd, args) {
  const isPs = /^(?:copy-item|cpi|copy|move-item|mi|move|rename-item|rni|ren)$/.test(cmd);
  let explicitDest = '';
  let targetDir = '';
  const positionals = [];
  let afterDash = false;

  for (let i = 0; i < args.length; i++) {
    const raw = unquotePathWord(args[i]);
    const lower = raw.toLowerCase();
    if (!afterDash && raw === '--') {
      afterDash = true;
      continue;
    }
    if (!afterDash) {
      if (isPs && /^-(?:destination|dest|newname):(.+)$/i.test(raw)) {
        explicitDest = raw.slice(raw.indexOf(':') + 1);
        continue;
      }
      if (isPs && /^-(?:destination|dest|newname)$/i.test(lower) && args[i + 1]) {
        explicitDest = unquotePathWord(args[++i]);
        continue;
      }
      if (isPs && /^-(?:literalpath|path):(.+)$/i.test(raw)) {
        positionals.push(raw.slice(raw.indexOf(':') + 1));
        continue;
      }
      if (isPs && /^-(?:literalpath|path)$/i.test(lower) && args[i + 1]) {
        positionals.push(unquotePathWord(args[++i]));
        continue;
      }
      if (isPs && PS_COPY_OPT_WITH_VALUE.has(lower)) {
        i++;
        continue;
      }
      if (!isPs && (raw === '-t' || raw === '--target-directory') && args[i + 1]) {
        targetDir = unquotePathWord(args[++i]);
        continue;
      }
      if (!isPs && raw.startsWith('--target-directory=')) {
        targetDir = raw.slice('--target-directory='.length);
        continue;
      }
      if (!isPs && POSIX_COPY_OPT_WITH_VALUE.has(raw)) {
        i++;
        continue;
      }
      if (raw.startsWith('-')) continue;
    }
    positionals.push(raw);
  }

  if (explicitDest) {
    return isWslConfigPath(explicitDest) || (HOME_DIR_DEST_RE.test(explicitDest) && positionals.some(isWslConfigPath));
  }
  if (targetDir) return positionals.some(isWslConfigPath);
  if (positionals.length >= 2) {
    const dest = positionals[positionals.length - 1];
    if (isWslConfigPath(dest)) return true;
    if (HOME_DIR_DEST_RE.test(dest) && positionals.slice(0, -1).some(isWslConfigPath)) return true;
  }
  return false;
}

function analyzeShellCommand(command, depth = 0) {
  if (!command || depth > MAX_DEPTH) return { reason: null, hasWrite: false };
  let hasWrite = false;

  for (const seg of splitShellSegments(command)) {
    const rawTokens = tokenizeShellWords(seg);
    if (!rawTokens.length) continue;

    // 1. Check output redirections before unwrapCommandTokens drops them.
    for (const target of extractOutputRedirectTargets(rawTokens)) {
      if (isWslConfigPath(target)) {
        return {
          reason: `Blocked by Hanster guard-wsl-disk: redirecting output to "${target}" modifies WSL config and requires explicit user confirmation.`,
          hasWrite: true,
        };
      }
      if (!isNullDevice(target)) hasWrite = true;
    }

    const tokens = unwrapCommandTokens(rawTokens);
    if (!tokens.length) continue;
    const cmd = normalizeCmdName(tokens[0]);
    const args = tokens.slice(1);

    // 2. Unwrap nested shells / ssh / PowerShell / cmd / eval / wsl exec.
    if (SHELL_WRAPPERS.has(cmd)) {
      const codeArg = findShellCArg(args);
      if (codeArg) {
        const nested = analyzeShellCommand(unquoteShellWord(codeArg), depth + 1);
        if (nested.reason) return nested;
        if (nested.hasWrite) hasWrite = true;
        continue;
      }
    }
    if (cmd === 'ssh') {
      const nestedCmd = extractSshCommand(args);
      if (nestedCmd) {
        const nested = analyzeShellCommand(nestedCmd, depth + 1);
        if (nested.reason) return nested;
        if (nested.hasWrite) hasWrite = true;
        continue;
      }
    }
    if (cmd === 'powershell' || cmd === 'pwsh') {
      const nestedCmd = extractPowerShellCommand(args);
      if (nestedCmd) {
        const nested = analyzeShellCommand(nestedCmd, depth + 1);
        if (nested.reason) return nested;
        if (nested.hasWrite) hasWrite = true;
        continue;
      }
    }
    if (cmd === 'cmd') {
      const nestedCmd = extractCmdCommand(args);
      if (nestedCmd) {
        const nested = analyzeShellCommand(nestedCmd, depth + 1);
        if (nested.reason) return nested;
        if (nested.hasWrite) hasWrite = true;
        continue;
      }
    }
    if (cmd === 'eval' || cmd === 'invoke-expression' || cmd === 'iex') {
      const evalArgs = cmd !== 'eval' && args[0] && /^-c(?:ommand)?$/i.test(unquoteShellWord(args[0])) ? args.slice(1) : args;
      const nestedCmd = evalArgs.length === 1 ? unquoteShellWord(evalArgs[0]) : evalArgs.join(' ');
      if (nestedCmd) {
        const nested = analyzeShellCommand(nestedCmd, depth + 1);
        if (nested.reason) return nested;
        if (nested.hasWrite) hasWrite = true;
        continue;
      }
    }

    // 3. WSL sparse mode changes (`wsl --set-sparse` / `wsl --manage ... --set-sparse`).
    if (cmd === 'wsl') {
      if (args.some((a) => /^--set-sparse(?:=.*)?$/i.test(unquoteShellWord(a)))) {
        return {
          reason: 'Blocked by Hanster guard-wsl-disk: changing WSL sparse VHD mode ("wsl ... --set-sparse") requires explicit user confirmation.',
          hasWrite: true,
        };
      }
      const inner = extractWslInnerCommand(args);
      if (inner) {
        const nested = analyzeShellCommand(inner, depth + 1);
        if (nested.reason) return nested;
        if (nested.hasWrite) hasWrite = true;
      }
      continue;
    }

    // 4. Disk formatting & destructive partition commands.
    if (/^mkfs(?:\.[a-z0-9_+-]+)?$/i.test(cmd) || cmd === 'mke2fs') {
      return {
        reason: `Blocked by Hanster guard-wsl-disk: disk formatting command "${cmd}" requires explicit user confirmation.`,
        hasWrite: true,
      };
    }
    if (DISK_CMDS.has(cmd)) {
      return {
        reason: `Blocked by Hanster guard-wsl-disk: disk/partition command "${tokens[0]}" requires explicit user confirmation.`,
        hasWrite: true,
      };
    }
    if (cmd === 'format' && args.some((a) => /^[a-z]:$/i.test(unquotePathWord(a)))) {
      return {
        reason: 'Blocked by Hanster guard-wsl-disk: Windows "format <drive>:" command requires explicit user confirmation.',
        hasWrite: true,
      };
    }

    // 5. PowerShell content writers (`Set-Content`, `Add-Content`, `Out-File`, etc.).
    if (PS_CONTENT_WRITERS.has(cmd)) {
      hasWrite = true;
      for (const rawArg of args) {
        const candidate = stripPsParamPrefix(unquotePathWord(rawArg));
        if (isWslConfigPath(candidate)) {
          return {
            reason: `Blocked by Hanster guard-wsl-disk: "${tokens[0]}" targeting "${candidate}" modifies WSL config and requires explicit user confirmation.`,
            hasWrite: true,
          };
        }
      }
      continue;
    }

    // 6. `tee` / `Tee-Object`.
    if (cmd === 'tee' || cmd === 'tee-object') {
      hasWrite = true;
      for (const rawArg of args) {
        const candidate = stripPsParamPrefix(unquotePathWord(rawArg));
        if (isWslConfigPath(candidate)) {
          return {
            reason: `Blocked by Hanster guard-wsl-disk: "${tokens[0]}" writing to "${candidate}" modifies WSL config and requires explicit user confirmation.`,
            hasWrite: true,
          };
        }
      }
      continue;
    }

    // 7. In-place editors (`sed -i`, `perl -i`, `ruby -i`).
    if ((cmd === 'sed' || cmd === 'perl' || cmd === 'ruby') && hasInPlaceFlag(cmd, args)) {
      hasWrite = true;
      if (args.some((a) => isWslConfigPath(unquotePathWord(a)))) {
        return {
          reason: `Blocked by Hanster guard-wsl-disk: in-place "${cmd} -i" targeting ".wslconfig" requires explicit user confirmation.`,
          hasWrite: true,
        };
      }
    }

    // 8. `Copy-Item` / `Move-Item` / `cp` / `mv` / `scp` / `rsync` / `install` onto `.wslconfig`.
    if (COPY_MOVE_CMDS.has(cmd) && copyMoveTargetsWslConfig(cmd, args)) {
      return {
        reason: `Blocked by Hanster guard-wsl-disk: "${tokens[0]}" overwrites ".wslconfig" and requires explicit user confirmation.`,
        hasWrite: true,
      };
    }

    // 9. `dd of=.../.wslconfig` and `truncate ... .wslconfig`.
    if (cmd === 'dd') {
      for (const rawArg of args) {
        const arg = unquotePathWord(rawArg);
        if (/^of=/i.test(arg)) {
          const target = arg.slice(3);
          if (!isNullDevice(target)) hasWrite = true;
          if (isWslConfigPath(target)) {
            return {
              reason: `Blocked by Hanster guard-wsl-disk: "dd of=${target}" modifies WSL config and requires explicit user confirmation.`,
              hasWrite: true,
            };
          }
        }
      }
    }
    if (cmd === 'truncate' && args.some((a) => isWslConfigPath(unquotePathWord(a)))) {
      return {
        reason: 'Blocked by Hanster guard-wsl-disk: "truncate" targeting ".wslconfig" requires explicit user confirmation.',
        hasWrite: true,
      };
    }

    // 10. Inline script writes (python/node/bun/deno/ruby/perl) and PowerShell .NET File writes.
    if (INTERPRETERS.has(cmd) && SCRIPT_WRITE_RE.test(seg)) {
      hasWrite = true;
      if (WSLCONFIG_IN_SCRIPT_RE.test(seg)) {
        return {
          reason: `Blocked by Hanster guard-wsl-disk: inline "${cmd}" script writing to ".wslconfig" requires explicit user confirmation.`,
          hasWrite: true,
        };
      }
    }
    if (PS_DOTNET_WRITE_RE.test(seg)) {
      hasWrite = true;
      if (WSLCONFIG_IN_SCRIPT_RE.test(seg)) {
        return {
          reason: 'Blocked by Hanster guard-wsl-disk: .NET file write targeting ".wslconfig" requires explicit user confirmation.',
          hasWrite: true,
        };
      }
    }
  }

  // Catch multi-line script heredocs and PowerShell .NET calls split on `(...)` by splitShellSegments.
  if (/\b(?:python3?|node|bun|deno|ruby|perl)\b/i.test(command) && SCRIPT_WRITE_RE.test(command)) {
    hasWrite = true;
    if (WSLCONFIG_IN_SCRIPT_RE.test(command)) {
      return {
        reason: 'Blocked by Hanster guard-wsl-disk: script writing to ".wslconfig" requires explicit user confirmation.',
        hasWrite: true,
      };
    }
  }
  if (PS_DOTNET_WRITE_RE.test(command)) {
    hasWrite = true;
    if (WSLCONFIG_IN_SCRIPT_RE.test(command)) {
      return {
        reason: 'Blocked by Hanster guard-wsl-disk: .NET file write targeting ".wslconfig" requires explicit user confirmation.',
        hasWrite: true,
      };
    }
  }

  // Flag any command that writes `sparseVhd=true` anywhere (while allowing read-only grep/Select-String/cat).
  if (hasWrite && SPARSE_VHD_TRUE_RE.test(command)) {
    return {
      reason: 'Blocked by Hanster guard-wsl-disk: writing "sparseVhd=true" can cause Windows WSL sparse VHD data corruption and requires explicit user confirmation.',
      hasWrite: true,
    };
  }

  return { reason: null, hasWrite };
}

export function checkWslDiskEvent(ev, _env = process.env, depth = 0) {
  if (!ev || depth > MAX_DEPTH) return null;

  if (ev.toolName === 'apply_patch' && ev.command) {
    const target = [...ev.command.matchAll(PATCH_PATH_RE)].map((m) => m[1].trim()).find(isWslConfigPath);
    if (target) {
      return `Blocked by Hanster guard-wsl-disk: patching "${target}" modifies WSL config and requires explicit user confirmation.`;
    }
    if (PATCH_ADD_SPARSE_RE.test(ev.command)) {
      return 'Blocked by Hanster guard-wsl-disk: patching "sparseVhd=true" requires explicit user confirmation.';
    }
    return null;
  }

  if (WRITE_FILE_TOOL_RE.test(ev.toolName) && isWslConfigPath(ev.filePath)) {
    return `Blocked by Hanster guard-wsl-disk: editing "${ev.filePath}" modifies WSL config and requires explicit user confirmation.`;
  }

  if (isShellTool(ev.toolName) && ev.command) {
    return analyzeShellCommand(ev.command, depth).reason;
  }

  return null;
}

const isCli = process.argv[1] && resolve(process.argv[1]) === resolve(import.meta.filename);
if (isCli) {
  try {
    const ev = parseEvent(readHookPayload());
    const reason = checkWslDiskEvent(ev);
    if (reason) emitAsk(ev, reason);
    else emitAllow();
  } catch {
    emitAllow();
  }
}
