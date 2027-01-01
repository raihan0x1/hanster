#!/usr/bin/env node
// PreToolUse guardrail: asks (Claude Code) or blocks (other agents) before headless agent CLI runs,
// live-guard probes, or unapproved headless batch runs.
// A script or input it cannot read stops only when the command itself shows an agent run; otherwise it passes.
// Fails closed on malformed stdin.
import { readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { planBatch, planSummary } from '../scripts/headless-batch.mjs';
import {
  analyzeShellCommand,
  denyInsteadOfAsk,
  detectExplicitClient,
  emitAllow,
  emitAsk,
  emitDeny,
  emitFailClosedUnknownClient,
  extractCodeCalls,
  extractStringLiterals,
  findRuntimeScriptArg,
  findShellCArg,
  isMainModule,
  isShellTool,
  normalizeBinName,
  parseEvent,
  unquotePathWord,
  unquoteShellWord,
  unwrapSegment,
} from './lib.mjs';

const MAX_SCRIPT_BYTES = 256 * 1024;
const MAX_UNREAD_BYTES = 2 * 1024 * 1024;
const MAX_DEPTH = 3;

const AGENT_CLIS = new Set(['claude', 'codex', 'agy', 'opencode']);
const SHELL_BINS = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh', 'fish']);
const CMD_BINS = new Set(['cmd']);
const POWERSHELL_BINS = new Set(['pwsh', 'powershell']);
const CODE_RUNTIMES = new Set(['node', 'bun', 'deno', 'tsx', 'python', 'python3', 'ruby', 'perl']);

const CODE_EXT_RE = /\.(?:[cm]?[jt]s|[jt]sx|py|rb|pl)$/i;

const HELP_OR_VERSION_RE = /^(?:--help|-h|--version|-V)$/;
const AGY_SAFE_SUBCOMMANDS = new Set([
  'plugin', 'mcp', 'config', 'auth', 'login', 'logout', 'update', 'status', 'doctor', 'help', 'version',
]);
const CODEX_HEADLESS_SUBS = new Set(['e', 'ex', 'exe', 'exec']);
const OPENCODE_HEADLESS_SUBS = new Set(['ru', 'run']);
const CODEX_VALUE_FLAGS = new Set([
  '-c', '--config', '-m', '--model', '-p', '--profile', '-C', '--cd', '-s', '--sandbox',
  '-a', '--ask-for-approval', '--add-dir', '--local-provider', '-i', '--image', '--output-schema', '--color',
]);
const OPENCODE_VALUE_FLAGS = new Set([
  '-m', '--model', '-c', '--config', '-d', '--dir', '--cwd', '--port', '--hostname', '--log-level',
]);
const AGENT_MENTION_RE = /\b(?:claude|codex|agy|opencode|probe-live-guards\.mjs|headless-batch\.mjs)\b/i;
// An agent CLI next to its headless flag or subcommand, in shell text or as quoted argv items.
// `orca agent launch --agent claude --prompt ...` opens a visible session, so `--agent <name>` does not count.
const AGENT_RUN_RE = new RegExp(
  '(?<![\\w.@-])(?<!--agent[ =])(?:' +
    '(?:claude|agy)(?=[\\s"\'`,])[^\\n;|&]{0,400}?[\\s"\'`](?:-[a-z]*p|--print|--prompt)(?![\\w-])|' +
    'codex(?=[\\s"\'`,])[^\\n;|&]{0,400}?[\\s"\'`]exec(?![\\w-])|' +
    'opencode(?=[\\s"\'`,])[^\\n;|&]{0,400}?[\\s"\'`]run(?![\\w-])' +
    ')|\\bprobe-live-guards\\.mjs\\b',
  'i'
);
// An agent CLI by name or binary path, but not a config path such as ~/.claude/.
const AGENT_NAME_RE = /(?<![\w.@-])(?:claude|codex|agy|opencode)(?![\w/-])/i;
const ALLOW_SPECIAL = Symbol('allow-special');

function reasonForHeadless(detail, sourceLabel) {
  const where = sourceLabel ? ` (via ${sourceLabel})` : '';
  return (
    `Blocked by Hanster guard-headless-agents: headless agent run "${detail}"${where} requires explicit user confirmation (Stop Point). ` +
    'Prefer a visible Orca session (`orca agent launch` or an Orca chat/terminal tab the user can watch), ' +
    'or use the approved batch runner (`node scripts/headless-batch.mjs plan|run ...`) with hard caps.'
  );
}

function reasonForUnverifiedScript(label, problem, sourceLabel) {
  const where = sourceLabel ? ` (via ${sourceLabel})` : '';
  return (
    `Blocked by Hanster guard-headless-agents: script or dynamic input "${label}"${where} cannot be safely verified (${problem}) ` +
    'and requires explicit user confirmation (Stop Point). Prefer a visible Orca session (`orca agent launch`) or inspect the script directly.'
  );
}

function reasonForDepthExceeded(sourceLabel) {
  const where = sourceLabel ? ` (at ${sourceLabel})` : '';
  return (
    `Blocked by Hanster guard-headless-agents: nested command/script chain${where} exceeds maximum inspection depth (${MAX_DEPTH}) ` +
    'and requires explicit user confirmation (Stop Point). Prefer a visible Orca session (`orca agent launch`) or inspect the script chain manually.'
  );
}

function reasonForProbe(sourceLabel) {
  const where = sourceLabel ? ` (via ${sourceLabel})` : '';
  return (
    `Blocked by Hanster guard-headless-agents: running tests/probe-live-guards.mjs${where} launches real logged-in agent CLIs ` +
    'and requires explicit user confirmation (Stop Point). Use a visible Orca session (`orca agent launch`) or run it manually with ' +
    '`--live` and `HANSTER_LIVE_PROBE_APPROVED=1`.'
  );
}

function reasonForBatchRun(plan, sourceLabel) {
  const where = sourceLabel ? ` (via ${sourceLabel})` : '';
  return (
    `Blocked by Hanster guard-headless-agents: headless batch run${where} (${planSummary(plan)}) requires explicit user confirmation (Stop Point). ` +
    'Prefer a visible Orca session (`orca agent launch` or an Orca chat/terminal tab the user can watch) if interactivity works.'
  );
}

function reasonForInvalidBatchRun(err, sourceLabel) {
  const where = sourceLabel ? ` (via ${sourceLabel})` : '';
  return (
    `Blocked by Hanster guard-headless-agents: headless batch run${where} has an invalid or unreadable plan (${err.message}) ` +
    'and requires explicit user confirmation (Stop Point). Verify caps with `node scripts/headless-batch.mjs plan ...` ' +
    'or use a visible Orca session (`orca agent launch`).'
  );
}

function reasonForMalformedInput(detail) {
  const extra = detail ? ` (${detail})` : '';
  return (
    `Blocked by Hanster guard-headless-agents: empty or malformed hook input${extra} — failing closed to protect against unapproved headless runs. ` +
    'Confirm explicitly or use a visible Orca session (`orca agent launch`).'
  );
}

function normalizePackageBin(raw) {
  const clean = String(raw || '').trim();
  const atIdx = clean.lastIndexOf('@');
  const withoutVer = atIdx > 0 ? clean.slice(0, atIdx) : clean;
  const lower = withoutVer.toLowerCase();
  if (lower === '@anthropic-ai/claude-code' || lower === 'claude-code' || lower === 'claude') return 'claude';
  if (lower === '@openai/codex' || lower === 'codex') return 'codex';
  if (lower === 'agy' || lower === 'antigravity') return 'agy';
  if (lower === 'opencode' || lower === 'opencode-ai') return 'opencode';
  return normalizeBinName(withoutVer);
}

function isPrintOrPromptFlag(arg) {
  if (arg === '--print' || arg.startsWith('--print=')) return true;
  if (arg === '--prompt' || arg.startsWith('--prompt=')) return true;
  // Single-dash short-flag cluster containing `p` (e.g. -p, -dp, -pd, -p=hi).
  return /^-[^-]*p/.test(arg);
}

function checkAgentCli(cmd, rawArgs) {
  if (!AGENT_CLIS.has(cmd)) return null;
  const args = rawArgs.map(unquoteShellWord);

  if (cmd === 'claude' || cmd === 'agy') {
    let hasPrint = false;
    let firstPositional = '';
    for (const arg of args) {
      if (arg === '--') break;
      if (HELP_OR_VERSION_RE.test(arg)) return null;
      if (isPrintOrPromptFlag(arg)) {
        hasPrint = true;
      } else if (!hasPrint && !arg.startsWith('-') && !firstPositional) {
        firstPositional = arg;
      }
    }
    if (!hasPrint) return null;
    if (cmd === 'agy' && AGY_SAFE_SUBCOMMANDS.has(firstPositional)) return null;
    return `${cmd} -p`;
  }

  const valueFlags = cmd === 'codex' ? CODEX_VALUE_FLAGS : OPENCODE_VALUE_FLAGS;
  const targetSubs = cmd === 'codex' ? CODEX_HEADLESS_SUBS : OPENCODE_HEADLESS_SUBS;
  const canonicalSub = cmd === 'codex' ? 'exec' : 'run';
  let subIdx = -1;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--') break;
    if (HELP_OR_VERSION_RE.test(arg)) return null;
    if (arg.startsWith('-')) {
      if (!arg.includes('=') && valueFlags.has(arg)) i++;
      continue;
    }
    subIdx = i;
    break;
  }
  if (subIdx < 0 || !targetSubs.has(args[subIdx])) return null;
  for (let i = subIdx + 1; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--') break;
    if (HELP_OR_VERSION_RE.test(arg)) return null;
  }
  return `${cmd} ${canonicalSub}`;
}

function hasHeadlessArgs(rawArgs, headHint = '') {
  const args = rawArgs.map(unquoteShellWord);
  let hasFlag = false;
  let firstPos = '';
  for (const arg of args) {
    if (arg === '--') break;
    if (HELP_OR_VERSION_RE.test(arg)) return false;
    if (isPrintOrPromptFlag(arg)) {
      hasFlag = true;
    } else if (!arg.startsWith('-') && !firstPos) {
      firstPos = arg;
    }
  }
  if (hasFlag) return true;
  if (firstPos === 'exec' || firstPos === 'run') return true;
  if (/codex/i.test(headHint) && CODEX_HEADLESS_SUBS.has(firstPos)) return true;
  if (/opencode/i.test(headHint) && OPENCODE_HEADLESS_SUBS.has(firstPos)) return true;
  return false;
}

function checkDynamicHead(seg, showsAgentRun) {
  const { dynamicHead, rawCmd, rawArgs, sourceLabel } = seg;
  if (!dynamicHead.isDynamic) return null;

  const namesAgent =
    /claude|codex|agy|opencode/i.test(rawCmd) || AGENT_NAME_RE.test(dynamicHead.assignedRhs || '');
  if (namesAgent && hasHeadlessArgs(rawArgs, rawCmd)) {
    return reasonForHeadless(`${rawCmd} (dynamic command)`, sourceLabel);
  }
  if (showsAgentRun()) {
    return reasonForUnverifiedScript(rawCmd, 'dynamic command next to a headless agent run', sourceLabel);
  }
  return null;
}

function isSpecialScriptBasename(rawPath) {
  const base = basename(String(rawPath || '').replace(/\\/g, '/')).toLowerCase();
  return base === 'probe-live-guards.mjs' || base === 'headless-batch.mjs';
}

function checkSpecialScript(rawPath, extraArgs, currentDir, sourceLabel) {
  const base = basename(String(rawPath || '').replace(/\\/g, '/')).toLowerCase();
  if (base === 'probe-live-guards.mjs') return reasonForProbe(sourceLabel);
  if (base === 'headless-batch.mjs') {
    const unquoted = extraArgs.map(unquoteShellWord);
    const mode = unquoted[0] || '';
    if (!mode || mode === '--help' || mode === '-h' || mode === 'plan') return ALLOW_SPECIAL;
    if (mode === 'run' || unquoted.includes('run')) {
      const runIdx = mode === 'run' ? 0 : unquoted.indexOf('run');
      const batchArgs = extraArgs.slice(runIdx + 1).map((a) => unquotePathWord(a));
      try {
        const plan = planBatch(batchArgs, currentDir);
        return reasonForBatchRun(plan, sourceLabel);
      } catch (err) {
        return reasonForInvalidBatchRun(err, sourceLabel);
      }
    }
    return ALLOW_SPECIAL;
  }
  return null;
}

function shouldSkipAnalyzedScript({ kind, rawPath }) {
  if (kind === 'direct-path' && AGENT_CLIS.has(normalizePackageBin(rawPath))) return true;
  if (
    (kind === 'runtime' || kind === 'direct-path' || kind === 'shell' || kind === 'powershell') &&
    isSpecialScriptBasename(rawPath)
  ) {
    return true;
  }
  return false;
}

function resolveRuntimeCwd(baseCwd, rtCwd) {
  if (!rtCwd) return baseCwd;
  return resolve(baseCwd, rtCwd.replace(/^(~|\$HOME|\$\{HOME\})(?=[\\/]|$)/, homedir()));
}

function checkCodeArgv(rawBin, rawArgs, ctx) {
  const unwrapped = unwrapSegment([rawBin, ...rawArgs]);
  if (!unwrapped) return null;
  const cmd = normalizePackageBin(unwrapped.rawCmd);
  const args = unwrapped.rawArgs;
  const detected = checkAgentCli(cmd, args);
  if (detected) return reasonForHeadless(detected, ctx.sourceLabel);
  const directSpecial = checkSpecialScript(unwrapped.rawCmd, args, ctx.cwd, ctx.sourceLabel);
  if (directSpecial && directSpecial !== ALLOW_SPECIAL) return directSpecial;
  if (CODE_RUNTIMES.has(cmd)) {
    const rt = findRuntimeScriptArg(cmd, args);
    const rtCwd = resolveRuntimeCwd(ctx.cwd, rt?.cwd);
    if (rt?.kind === 'file') {
      const sp = checkSpecialScript(rt.file, rt.rest, rtCwd, ctx.sourceLabel);
      if (sp && sp !== ALLOW_SPECIAL) return sp;
    } else if (rt?.kind === 'test-runner') {
      for (const entry of rt.files) {
        const sp = checkSpecialScript(entry.file, [], rtCwd, ctx.sourceLabel);
        if (sp && sp !== ALLOW_SPECIAL) return sp;
      }
    }
  }
  if (SHELL_BINS.has(cmd)) {
    const cArg = findShellCArg(args);
    if (cArg) return checkCommandText(cArg, { ...ctx, fromEvalOrC: true, depth: ctx.depth + 1 });
  }
  if (POWERSHELL_BINS.has(cmd) || CMD_BINS.has(cmd)) {
    const joined = [rawBin, ...rawArgs].join(' ');
    return checkCommandText(joined, { ...ctx, depth: ctx.depth + 1 });
  }
  return null;
}

const RUBY_MULTIARG_CALLS = new Set([
  'spawn', 'popen', 'capture2', 'capture2e', 'capture3', 'popen2', 'popen2e', 'popen3',
]);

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

function scanCodeText(code, ctx) {
  if (!code) return null;
  if (ctx.depth > MAX_DEPTH) return AGENT_RUN_RE.test(code) ? reasonForDepthExceeded(ctx.sourceLabel) : null;
  for (const { name, body } of extractCodeCalls(code, ctx.codeOpts)) {
    if (/\bprobe-live-guards\.mjs\b/.test(body)) {
      return reasonForProbe(ctx.sourceLabel);
    }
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
        const cmd = strs[0].replace(/^\s*\|\s*|\s*\|\s*$/g, '').trim();
        if (cmd) {
          const hit = checkCommandText(cmd, { ...ctx, depth: ctx.depth + 1 });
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

function checkSegmentSpecialScript(seg) {
  const direct = checkSpecialScript(seg.rawCmd, seg.rawArgs, seg.cwd, seg.sourceLabel);
  if (direct) return direct;

  let effectiveCwd = seg.cwd;
  if (CODE_RUNTIMES.has(seg.cmd)) {
    const rt = findRuntimeScriptArg(seg.cmd, seg.rawArgs);
    effectiveCwd = resolveRuntimeCwd(seg.cwd, rt?.cwd);
    if (rt?.kind === 'file') {
      const sp = checkSpecialScript(rt.file, rt.rest, effectiveCwd, seg.sourceLabel);
      if (sp) return sp;
    } else if (rt?.kind === 'test-runner') {
      for (const entry of rt.files) {
        const sp = checkSpecialScript(entry.file, [], effectiveCwd, seg.sourceLabel);
        if (sp) return sp;
      }
    }
  }

  for (const script of seg.scripts || []) {
    if (script.path) {
      const sp = checkSpecialScript(script.path, script.extraArgs || [], effectiveCwd, seg.sourceLabel);
      if (sp) return sp;
    }
  }

  if (SHELL_BINS.has(seg.cmd) || POWERSHELL_BINS.has(seg.cmd)) {
    for (let i = 0; i < seg.rawArgs.length; i++) {
      const arg = unquotePathWord(seg.rawArgs[i]);
      if (isSpecialScriptBasename(arg)) {
        const sp = checkSpecialScript(arg, seg.rawArgs.slice(i + 1), seg.cwd, seg.sourceLabel);
        if (sp) return sp;
      }
    }
  }

  return null;
}

// Scripts the analyzer leaves unread (edited in this command, too large, nested too deep, or named the way
// `node dir` and `python3 dir` allow) may still be on disk.
function checkUnreadScript(script, ctx) {
  const base = resolve(ctx.cwd, script.path || unquotePathWord(script.rawPath));
  let path = '';
  let content = '';
  for (const candidate of [base, `${base}.js`, join(base, 'index.js'), join(base, '__main__.py')]) {
    try {
      const st = statSync(candidate);
      if (!st.isFile() || st.size > MAX_UNREAD_BYTES) continue;
      content = readFileSync(candidate, 'utf8');
      path = candidate;
      break;
    } catch {
      // Missing, unreadable, or not a real path: nothing to inspect.
    }
  }
  if (!path || content.includes('\0')) return null;
  if (!script.isCode && !CODE_EXT_RE.test(path)) {
    return AGENT_RUN_RE.test(content) ? reasonForUnverifiedScript(script.rawPath, script.reason, script.sourceLabel) : null;
  }
  return scanCodeText(content, {
    ...ctx,
    scriptDir: dirname(path),
    sourceLabel: script.rawPath,
    codeOpts: codeCallOptions('', path, content),
  });
}

function checkCommandText(command, ctx) {
  if (!command) return null;
  if (ctx.depth > MAX_DEPTH) {
    return AGENT_RUN_RE.test(command) ? reasonForDepthExceeded(ctx.sourceLabel) : null;
  }

  const analysis = analyzeShellCommand(command, {
    cwd: ctx.cwd,
    maxDepth: MAX_DEPTH,
    maxScriptBytes: MAX_SCRIPT_BYTES,
    scriptDir: ctx.scriptDir,
    sourceLabel: ctx.sourceLabel,
    depth: ctx.depth,
    fromEvalOrC: ctx.fromEvalOrC,
    shouldSkipScript: shouldSkipAnalyzedScript,
  });
  const shellTexts = [command, ...analysis.scripts.filter((s) => s.content && !s.isCode).map((s) => s.content)];
  const showsAgentRun = () => shellTexts.some((text) => AGENT_RUN_RE.test(text));

  for (const seg of analysis.segments) {
    const effectiveCmd = normalizePackageBin(seg.rawCmd);
    const detected = checkAgentCli(effectiveCmd, seg.rawArgs);
    if (detected) return reasonForHeadless(detected, seg.sourceLabel);

    const dynamicHit = checkDynamicHead(seg, showsAgentRun);
    if (dynamicHit) return dynamicHit;

    const special = checkSegmentSpecialScript(seg);
    if (special && special !== ALLOW_SPECIAL) return special;

    if (seg.pipedText && AGENT_MENTION_RE.test(seg.pipedText)) {
      return reasonForHeadless(`piped command to ${seg.cmd}`, seg.sourceLabel);
    }
    for (const hsText of seg.hereStringTexts) {
      if (AGENT_MENTION_RE.test(hsText)) {
        return reasonForHeadless(`${seg.cmd} <<<`, seg.sourceLabel);
      }
    }

    if (seg.inlineCode && !seg.inlineCode.hasCmdSubst) {
      const hit = scanCodeText(seg.inlineCode.code, {
        ...ctx,
        cwd: seg.cwd,
        sourceLabel: seg.sourceLabel,
        depth: seg.depth + 1,
        codeOpts: codeCallOptions(seg.inlineCode.runtime, '', seg.inlineCode.code),
      });
      if (hit) return hit;
    }

    for (const script of seg.scripts) {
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

  for (const hd of analysis.heredocs) {
    if (!hd.isNonExec && hd.isCode) {
      const hit = scanCodeText(hd.body, {
        ...ctx,
        cwd: ctx.cwd,
        sourceLabel: hd.targetFile || 'heredoc',
        depth: hd.depth + 1,
        codeOpts: codeCallOptions(hd.cmd, hd.targetFile, hd.body),
      });
      if (hit) return hit;
    }
  }

  for (const script of analysis.scripts) {
    if (script.verified) continue;
    const hit = checkUnreadScript(script, ctx);
    if (hit) return hit;
  }

  const [item] = analysis.unverified;
  if (!item || !showsAgentRun()) return null;
  return item.kind === 'too-deep'
    ? reasonForDepthExceeded(item.sourceLabel)
    : reasonForUnverifiedScript(item.label, item.reason, item.sourceLabel);
}

export function checkHeadlessAgentsEvent(ev, _env = process.env, depth = 0) {
  if (!ev || !isShellTool(ev.toolName) || !ev.command) return null;
  if (depth > MAX_DEPTH) return reasonForDepthExceeded('');
  return checkCommandText(ev.command, {
    cwd: ev.cwd || process.cwd(),
    scriptDir: '',
    sourceLabel: '',
    fromEvalOrC: false,
    depth,
  });
}

function emitFailClosed(raw, reason) {
  const explicit = detectExplicitClient();
  const rawLooksAgy = /"(?:toolCall|conversationId|workspacePaths|artifactDirectoryPath)"/.test(raw);
  const rawLooksCodex =
    /"codex_thread_id"/.test(raw) || /"transcript_path"\s*:\s*"[^"]*[\\/]\.codex[\\/]/.test(raw);

  if (explicit === 'antigravity' || (!explicit && rawLooksAgy)) {
    emitDeny(true, denyInsteadOfAsk(reason));
    return;
  }
  if (explicit === 'codex' || (!explicit && rawLooksCodex)) {
    emitDeny(false, denyInsteadOfAsk(reason));
    return;
  }
  if (explicit === 'claude') {
    emitAsk({ isAntigravity: false, isCodex: false }, reason);
    return;
  }
  emitFailClosedUnknownClient(reason);
}

if (isMainModule(import.meta.url)) {
  let raw = '';
  try {
    raw = readFileSync(0, 'utf8');
  } catch {
    raw = '';
  }
  try {
    const trimmed = raw.trim();
    if (!trimmed) {
      emitFailClosed(raw, reasonForMalformedInput('empty stdin'));
    } else {
      let payload;
      try {
        payload = JSON.parse(trimmed);
      } catch {
        payload = null;
      }
      if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
        emitFailClosed(raw, reasonForMalformedInput('invalid JSON payload'));
      } else {
        const ev = parseEvent(payload);
        if (!ev) {
          emitFailClosed(raw, reasonForMalformedInput('unrecognized event payload'));
        } else {
          const reason = checkHeadlessAgentsEvent(ev);
          if (reason) emitAsk(ev, reason);
          else emitAllow();
        }
      }
    }
  } catch (err) {
    emitFailClosed(raw, reasonForMalformedInput(`internal error: ${err?.message || 'unknown'}`));
  }
}
