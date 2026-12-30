#!/usr/bin/env node
// Read-only quota checker and model-routing recommender for Hanster Suite.
// Zero dependencies; never writes files or config and never executes agent CLIs.
import { accessSync, closeSync, constants, existsSync, fstatSync, openSync, readdirSync, readSync, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';

export const WORK_TYPES = ['explore', 'routine', 'complex', 'review'];
export const THRESHOLDS = { fiveHourUsedPercent: 80, weeklyUsedPercent: 90 };

const DEFAULT_MAX_FILES = 30;
const DEFAULT_TAIL_BYTES = 256 * 1024;
const MAX_WALK_DEPTH = 8;

function walkJsonlFiles(dir, out = [], depth = 0) {
  if (depth > MAX_WALK_DEPTH || !existsSync(dir)) return out;
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const ent of entries) {
    const full = join(dir, ent.name);
    if (ent.isDirectory()) {
      walkJsonlFiles(full, out, depth + 1);
    } else if (ent.isFile() && ent.name.endsWith('.jsonl')) {
      try {
        const st = statSync(full);
        out.push({ path: full, mtimeMs: st.mtimeMs });
      } catch {
        // Ignore files that vanish or cannot be stat'd.
      }
    }
  }
  return out;
}

function readFileTail(filePath, maxBytes) {
  let fd;
  try {
    fd = openSync(filePath, 'r');
    const size = fstatSync(fd).size;
    if (size <= 0) return '';
    const start = Math.max(0, size - maxBytes);
    const buf = Buffer.allocUnsafe(size - start);
    const bytesRead = readSync(fd, buf, 0, buf.length, start);
    const text = buf.subarray(0, bytesRead).toString('utf8');
    if (start > 0) {
      const firstNewline = text.indexOf('\n');
      return firstNewline >= 0 ? text.slice(firstNewline + 1) : '';
    }
    return text;
  } catch {
    return '';
  } finally {
    if (fd !== undefined) {
      try { closeSync(fd); } catch { /* ignore */ }
    }
  }
}

function parseWindow(raw, nowMs) {
  if (!raw || typeof raw !== 'object') return null;
  const rawUsed = Number(raw.used_percent);
  if (!Number.isFinite(rawUsed)) return null;
  const resetsAt = typeof raw.resets_at === 'number' && Number.isFinite(raw.resets_at) ? raw.resets_at : null;
  const expired = resetsAt !== null && resetsAt * 1000 <= nowMs;
  const usedPercent = expired ? 0 : rawUsed;
  const resetsAtIso = resetsAt !== null ? new Date(resetsAt * 1000).toISOString() : null;
  return { usedPercent, resetsAt, resetsAtIso, expired };
}

function parseTimestampMs(raw, fallbackMs) {
  if (typeof raw === 'number' && Number.isFinite(raw)) return raw;
  if (typeof raw === 'string') {
    const ms = Date.parse(raw);
    if (Number.isFinite(ms)) return ms;
  }
  return fallbackMs;
}

export function readCodexQuota(homeDir = homedir(), { nowMs = Date.now(), maxFiles = DEFAULT_MAX_FILES, tailBytes = DEFAULT_TAIL_BYTES } = {}) {
  const codexDir = join(homeDir, '.codex');
  const files = [
    ...walkJsonlFiles(join(codexDir, 'sessions')),
    ...walkJsonlFiles(join(codexDir, 'archived_sessions')),
  ]
    .sort((a, b) => b.mtimeMs - a.mtimeMs)
    .slice(0, maxFiles);

  let best = null;
  let bestTsMs = -Infinity;

  for (const file of files) {
    const tail = readFileTail(file.path, tailBytes);
    if (!tail) continue;
    for (const rawLine of tail.split('\n')) {
      const line = rawLine.trim();
      if (!line || !line.includes('rate_limits')) continue;
      let obj;
      try {
        obj = JSON.parse(line);
      } catch {
        continue;
      }
      const payload = obj?.payload;
      if (!payload || payload.type !== 'token_count') continue;
      const rl = payload.rate_limits;
      if (!rl || typeof rl !== 'object') continue;
      if (rl.limit_id !== 'codex') continue;
      if (!rl.primary || typeof rl.primary !== 'object') continue;

      const tsMs = parseTimestampMs(obj.timestamp, file.mtimeMs);
      if (tsMs >= bestTsMs) {
        bestTsMs = tsMs;
        best = {
          sourceFile: file.path,
          timestamp: typeof obj.timestamp === 'string' ? obj.timestamp : new Date(tsMs).toISOString(),
          rl,
        };
      }
    }
  }

  if (!best) {
    return { status: 'unknown', sourceFile: null, timestamp: null, fiveHour: null, weekly: null };
  }

  const fiveHour = parseWindow(best.rl.primary, nowMs);
  const weekly = parseWindow(best.rl.secondary, nowMs);
  if (!fiveHour) {
    return { status: 'unknown', sourceFile: null, timestamp: null, fiveHour: null, weekly: null };
  }

  return {
    status: 'ok',
    sourceFile: best.sourceFile,
    timestamp: best.timestamp,
    fiveHour,
    weekly,
  };
}

function isExecutableFile(filePath, platform) {
  try {
    if (!statSync(filePath).isFile()) return false;
    if (platform !== 'win32') accessSync(filePath, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function findInPath(binName, { pathEnv, platform, pathExt }) {
  if (!pathEnv) return null;
  const sep = platform === 'win32' ? ';' : delimiter;
  const dirs = String(pathEnv).split(sep).filter(Boolean);
  const exts = platform === 'win32'
    ? ['', ...String(pathExt || '.EXE;.CMD;.BAT').split(';').filter(Boolean)]
    : [''];

  for (const dir of dirs) {
    for (const ext of exts) {
      const candidate = join(dir, `${binName}${ext}`);
      if (isExecutableFile(candidate, platform)) return candidate;
    }
  }
  return null;
}

export function detectTools({
  pathEnv = process.env.PATH || '',
  homeDir = homedir(),
  platform = process.platform,
  pathExt = process.env.PATHEXT || '.EXE;.CMD;.BAT',
} = {}) {
  const codex = findInPath('codex', { pathEnv, platform, pathExt });
  const claude = findInPath('claude', { pathEnv, platform, pathExt });
  const agy = findInPath('agy', { pathEnv, platform, pathExt });
  const hasAgyDir = existsSync(join(homeDir, '.gemini', 'antigravity'));

  return {
    codex,
    claude,
    agy,
    antigravity: Boolean(agy) || hasAgyDir,
  };
}

function evaluateCodexQuota(codexQuota) {
  if (!codexQuota || codexQuota.status !== 'ok' || !codexQuota.fiveHour || typeof codexQuota.fiveHour.usedPercent !== 'number') {
    return { state: 'unknown', lowReasons: [], summary: 'unknown' };
  }
  const fiveHourPct = codexQuota.fiveHour.usedPercent;
  const weeklyPct = typeof codexQuota.weekly?.usedPercent === 'number' ? codexQuota.weekly.usedPercent : null;
  const lowReasons = [];
  if (fiveHourPct >= THRESHOLDS.fiveHourUsedPercent) {
    lowReasons.push(`5-hour ${fiveHourPct}% >= ${THRESHOLDS.fiveHourUsedPercent}%`);
  }
  if (weeklyPct !== null && weeklyPct >= THRESHOLDS.weeklyUsedPercent) {
    lowReasons.push(`weekly ${weeklyPct}% >= ${THRESHOLDS.weeklyUsedPercent}%`);
  }
  const summary = weeklyPct !== null ? `5-hour ${fiveHourPct}%, weekly ${weeklyPct}%` : `5-hour ${fiveHourPct}%`;
  return { state: lowReasons.length ? 'low' : 'healthy', lowReasons, summary };
}

export function recommend({ workType = 'routine', tools = {}, codexQuota = { status: 'unknown' } } = {}) {
  const wt = WORK_TYPES.includes(workType) ? workType : 'routine';
  const quota = evaluateCodexQuota(codexQuota);
  const hasNeon = Boolean(tools.antigravity || tools.agy);
  const hasCodex = Boolean(tools.codex);
  const hasClaude = Boolean(tools.claude);

  if (wt === 'explore') {
    if (hasNeon) {
      return {
        subscription: 'antigravity',
        model: 'Helium (or Neon)',
        effort: 'low',
        fallback: false,
        codexQuotaState: quota.state,
        reason: 'Fast low-effort read/exploration avoids over-thinking and keeps heavy quotas free.',
      };
    }
    if (hasCodex && (!hasClaude || quota.state !== 'low')) {
      const extra = quota.state === 'low'
        ? ` Codex quota is low (${quota.lowReasons.join(', ')}); wait for reset if needed.`
        : quota.state === 'unknown'
          ? ' Codex quota is unknown.'
          : ` Codex quota is healthy (${quota.summary}).`;
      return {
        subscription: 'codex',
        model: 'Codex default',
        effort: 'low',
        fallback: true,
        codexQuotaState: quota.state,
        reason: `Antigravity not detected; falling back to Codex at low effort for exploration.${extra}`,
      };
    }
    if (hasClaude) {
      const extra = hasCodex && quota.state === 'low'
        ? ` and Codex quota is low (${quota.lowReasons.join(', ')})`
        : '';
      return {
        subscription: 'claude',
        model: 'Claude Sonnet',
        effort: 'low',
        fallback: true,
        codexQuotaState: quota.state,
        reason: `Antigravity not detected${extra}; falling back to Claude Sonnet at low effort (check /usage first).`,
      };
    }
    return {
      subscription: 'none',
      model: null,
      effort: null,
      fallback: true,
      codexQuotaState: quota.state,
      reason: 'No supported tool detected in PATH (codex, claude, agy) or ~/.gemini/antigravity.',
    };
  }

  if (wt === 'routine') {
    if (hasNeon) {
      return {
        subscription: 'antigravity',
        model: 'Neon (or Orchestrator)',
        effort: 'medium',
        fallback: false,
        codexQuotaState: quota.state,
        reason: 'Medium effort keeps routine builds sharp without over-complicating; preserves Codex and Claude quotas.',
      };
    }
    if (hasCodex && (!hasClaude || quota.state !== 'low')) {
      const extra = quota.state === 'low'
        ? ` Codex quota is low (${quota.lowReasons.join(', ')}); wait for reset or drop effort to low.`
        : quota.state === 'unknown'
          ? ' Codex quota is unknown.'
          : ` Codex quota is healthy (${quota.summary}).`;
      return {
        subscription: 'codex',
        model: 'Codex default',
        effort: 'medium',
        fallback: true,
        codexQuotaState: quota.state,
        reason: `Antigravity/Neon not detected; falling back to Codex at medium effort for routine work.${extra}`,
      };
    }
    if (hasClaude) {
      const extra = hasCodex && quota.state === 'low'
        ? ` and Codex quota is low (${quota.lowReasons.join(', ')})`
        : '';
      return {
        subscription: 'claude',
        model: 'Claude Sonnet',
        effort: 'medium',
        fallback: true,
        codexQuotaState: quota.state,
        reason: `Antigravity/Neon not detected${extra}; falling back to Claude Code (check /usage first).`,
      };
    }
    return {
      subscription: 'none',
      model: null,
      effort: null,
      fallback: true,
      codexQuotaState: quota.state,
      reason: 'No supported tool detected in PATH (codex, claude, agy) or ~/.gemini/antigravity.',
    };
  }

  // complex or review
  if (hasCodex && quota.state === 'healthy') {
    return {
      subscription: 'codex',
      model: 'Codex strongest model',
      effort: 'xhigh',
      fallback: false,
      codexQuotaState: quota.state,
      reason: `Codex quota is healthy (${quota.summary}); use Codex strongest model at xhigh for ${wt} work.`,
    };
  }

  if (hasNeon) {
    let reason;
    if (!hasCodex) {
      reason = 'Codex is not installed; falling back to Neon high automatically.';
    } else if (quota.state === 'low') {
      reason = `Codex quota is low (${quota.lowReasons.join(', ')}); falling back to Neon high automatically.`;
    } else {
      reason = 'Codex quota is unknown (no recent codex rate_limits data); falling back to Neon high rather than spending heavy quota blindly.';
    }
    return {
      subscription: 'antigravity',
      model: 'Neon',
      effort: 'high',
      fallback: true,
      codexQuotaState: quota.state,
      reason,
    };
  }

  if (hasClaude && (!hasCodex || quota.state === 'low')) {
    const reason = !hasCodex
      ? 'Antigravity/Neon and Codex are not detected; falling back to Claude Code (check /usage first; use opusplan or a pinned-model subagent for heavy work).'
      : `Antigravity/Neon not detected and Codex quota is low (${quota.lowReasons.join(', ')}); falling back to Claude Code (check /usage first).`;
    return {
      subscription: 'claude',
      model: 'Claude Opus (or opusplan)',
      effort: 'high',
      fallback: true,
      codexQuotaState: quota.state,
      reason,
    };
  }

  if (hasCodex) {
    if (quota.state === 'low') {
      return {
        subscription: 'codex',
        model: 'Codex strongest model',
        effort: 'high',
        fallback: true,
        codexQuotaState: quota.state,
        reason: `Antigravity/Neon not detected and Codex quota is low (${quota.lowReasons.join(', ')}); wait for reset or lower effort from xhigh.`,
      };
    }
    return {
      subscription: 'codex',
      model: 'Codex strongest model',
      effort: 'xhigh',
      fallback: true,
      codexQuotaState: quota.state,
      reason: hasClaude
        ? 'Antigravity/Neon not detected and Codex quota is unknown; check Codex limits before heavy xhigh work (or check /usage in Claude Code).'
        : 'Antigravity/Neon not detected and Codex quota is unknown; check Codex limits before starting heavy xhigh work.',
    };
  }

  return {
    subscription: 'none',
    model: null,
    effort: null,
    fallback: true,
    codexQuotaState: quota.state,
    reason: 'No supported tool detected in PATH (codex, claude, agy) or ~/.gemini/antigravity.',
  };
}

function formatWindow(label, win) {
  if (!win) return `${label} unknown`;
  const resetText = win.resetsAtIso
    ? (win.expired ? `reset (expired ${win.resetsAtIso})` : `resets ${win.resetsAtIso}`)
    : 'reset time unknown';
  return `${label} ${win.usedPercent}% used (${resetText})`;
}

function formatLocalTimestamp(raw) {
  if (!raw) return null;
  const d = new Date(raw);
  if (!Number.isFinite(d.getTime())) return String(raw);
  const pad = (n) => String(n).padStart(2, '0');
  const offsetMin = -d.getTimezoneOffset();
  const sign = offsetMin >= 0 ? '+' : '-';
  const absMin = Math.abs(offsetMin);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())} ${sign}${pad(Math.floor(absMin / 60))}:${pad(absMin % 60)}`;
}

export function formatReport(report) {
  const { workType, tools, quotas, recommendation } = report;
  const toolParts = [
    `antigravity=${tools.antigravity ? 'available' : 'missing'}`,
    `codex=${tools.codex ? 'installed' : 'missing'}`,
    `claude=${tools.claude ? 'installed' : 'missing'}`,
  ];
  const snapshotText = quotas.codex.timestamp ? `, snapshot from ${formatLocalTimestamp(quotas.codex.timestamp)}` : '';
  const codexLine = quotas.codex.status === 'ok'
    ? `${formatWindow('5-hour', quotas.codex.fiveHour)}, ${formatWindow('weekly', quotas.codex.weekly)}${snapshotText}`
    : 'unknown (no recent codex rate_limits entry found)';
  const recLabel = recommendation.subscription === 'none'
    ? 'none (no supported tool detected)'
    : `${recommendation.subscription} — ${recommendation.model} (effort: ${recommendation.effort})`;

  return [
    `Work type: ${workType}`,
    `Tools: ${toolParts.join(', ')}`,
    `Codex quota: ${codexLine}`,
    `Claude quota: ${quotas.claude}`,
    `Antigravity/Neon: ${quotas.antigravity}`,
    `Recommendation: ${recLabel}`,
    `Reason: ${recommendation.reason}`,
    'Mid-task rule: change effort or start a fresh session; never switch model mid-session.',
  ].join('\n');
}

export function parseCliArgs(argv) {
  let workType = 'routine';
  let json = false;
  let homeDir = homedir();
  let help = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--json') {
      json = true;
    } else if (arg === '-h' || arg === '--help') {
      help = true;
    } else if (arg === '--home' && argv[i + 1]) {
      homeDir = argv[++i];
    } else if (arg.startsWith('--home=')) {
      homeDir = arg.slice('--home='.length) || homeDir;
    } else if (arg === '--work-type' && argv[i + 1]) {
      workType = argv[++i];
    } else if (arg.startsWith('--work-type=')) {
      workType = arg.slice('--work-type='.length) || workType;
    } else if (!arg.startsWith('-') && WORK_TYPES.includes(arg)) {
      workType = arg;
    }
  }

  if (!WORK_TYPES.includes(workType)) workType = 'routine';
  return { workType, json, homeDir, help };
}

export function runModelRouter({ workType = 'routine', homeDir = homedir(), pathEnv = process.env.PATH || '', nowMs = Date.now() } = {}) {
  const tools = detectTools({ pathEnv, homeDir });
  const codexQuota = readCodexQuota(homeDir, { nowMs });
  const recommendation = recommend({ workType, tools, codexQuota });
  return {
    workType: WORK_TYPES.includes(workType) ? workType : 'routine',
    tools,
    quotas: {
      codex: codexQuota,
      claude: 'check /usage',
      antigravity: tools.antigravity ? 'available' : 'not detected',
    },
    recommendation,
  };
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

const isCli = Boolean(process.argv[1]) && realPath(process.argv[1]) === realPath(import.meta.filename);
if (isCli) {
  const opts = parseCliArgs(process.argv.slice(2));
  if (opts.help) {
    console.log('Usage: node <ask-hanster-dir>/scripts/model-router.mjs [explore|routine|complex|review] [--work-type <type>] [--json] [--home <dir>]');
    process.exit(0);
  }
  const report = runModelRouter({ workType: opts.workType, homeDir: opts.homeDir });
  if (opts.json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(formatReport(report));
  }
}
