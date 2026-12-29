#!/usr/bin/env node
// Runs an approved batch of headless Claude sessions, one at a time, under hard session, cost and time limits.
// `plan` prints the numbers and starts nothing. guard-headless-agents shows the same numbers before `run` is approved.
import { spawn } from 'node:child_process';
import { accessSync, constants, mkdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { delimiter, join, resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';

const USAGE = `Usage: node scripts/headless-batch.mjs <plan|run> --batch <file.json> --max-sessions <n> --max-cost-usd <usd> --timeout-min <minutes> [--approved]

  plan   Check the batch and print sessions, estimated cost and hard caps. Starts nothing.
  run    Same check, then start the sessions one by one. Requires interactive "yes" on a TTY,
         or --approved for non-TTY runs (after explicit user confirmation via the guard hook).

All four cap/batch options are required. --timeout-min applies to each session.
Batch file: { "sessions": [{ "prompt": "...", "estimateUsd": 0.5, "budgetUsd": 1,
  "name"?, "model"?, "cwd"?, "allowedTools"?: ["Read"], "permissionMode"?: "acceptEdits|plan|dontAsk" }] }
"agent" may only be "claude": Codex and Antigravity report no dollar cost, so no cost cap could be enforced.
Results are written next to the batch file, in <file.json>.results/.`;

const OPTIONS = { '--batch': 'batch', '--max-sessions': 'maxSessions', '--max-cost-usd': 'maxCostUsd', '--timeout-min': 'timeoutMin' };
const SESSION_KEYS = new Set(['agent', 'prompt', 'estimateUsd', 'budgetUsd', 'name', 'model', 'cwd', 'allowedTools', 'permissionMode']);
const PERMISSION_MODES = new Set(['acceptEdits', 'plan', 'dontAsk']);
const MAX_TIMEOUT_MIN = 24 * 60;
const MAX_BATCH_BYTES = 5 * 1024 * 1024;
const MAX_OUTPUT_BYTES = 20 * 1024 * 1024;
const KILL_GRACE_MS = 2000;
// Rejected on every platform because Windows starts claude.cmd through cmd.exe.
const UNSAFE_ARG_RE = /["%!^&|<>\r\n]|^-/;

const usd = (n) => `$${n.toFixed(2)}`;

function positive(value, label) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) throw new Error(`${label} must be a number above 0.`);
  return value;
}

function parseSession(raw, i) {
  const label = `sessions[${i}]`;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error(`${label} must be an object.`);
  for (const key of Object.keys(raw)) if (!SESSION_KEYS.has(key)) throw new Error(`${label} has an unknown field "${key}".`);
  const agent = raw.agent ?? 'claude';
  if (agent !== 'claude') {
    throw new Error(`${label}: "${agent}" does not report a dollar cost, so no hard cost cap can be enforced. Run it in a visible Orca session instead.`);
  }
  if (typeof raw.prompt !== 'string' || !raw.prompt.trim()) throw new Error(`${label}.prompt is required.`);
  for (const key of ['name', 'model', 'cwd']) {
    if (raw[key] !== undefined && (typeof raw[key] !== 'string' || !raw[key])) throw new Error(`${label}.${key} must be a non-empty string.`);
  }
  const allowedTools = raw.allowedTools ?? [];
  if (!Array.isArray(allowedTools) || allowedTools.some((t) => typeof t !== 'string' || !t)) {
    throw new Error(`${label}.allowedTools must be a list of tool names.`);
  }
  for (const value of [raw.model, ...allowedTools]) {
    if (value !== undefined && UNSAFE_ARG_RE.test(value)) throw new Error(`${label} has an unsafe model or tool value.`);
  }
  if (raw.permissionMode !== undefined && !PERMISSION_MODES.has(raw.permissionMode)) {
    throw new Error(`${label}.permissionMode must be one of ${[...PERMISSION_MODES].join(', ')}.`);
  }
  const estimateUsd = positive(raw.estimateUsd, `${label}.estimateUsd`);
  const budgetUsd = positive(raw.budgetUsd, `${label}.budgetUsd`);
  if (estimateUsd > budgetUsd) throw new Error(`${label}.estimateUsd is above its budgetUsd.`);
  return {
    name: (raw.name ?? `session-${i + 1}`).replace(/[^\w.-]+/g, '-').slice(0, 60),
    prompt: raw.prompt,
    model: raw.model,
    cwd: raw.cwd ?? '.',
    allowedTools,
    permissionMode: raw.permissionMode,
    estimateUsd,
    budgetUsd,
  };
}

// Throws on anything missing or invalid, so neither the hook nor the runner can go on with a partial limit.
export function planBatch(args, cwd = process.cwd()) {
  const raw = {};
  let approved = false;
  for (let i = 0; i < args.length; i++) {
    const token = args[i];
    if (token === '--approved') {
      if (approved) throw new Error('--approved was given twice.');
      approved = true;
      continue;
    }
    const eq = token.indexOf('=');
    const flag = eq > 0 ? token.slice(0, eq) : token;
    const key = OPTIONS[flag];
    if (!key) throw new Error(`Unknown option: ${token}`);
    if (key in raw) throw new Error(`${flag} was given twice.`);
    const value = eq > 0 ? token.slice(eq + 1) : args[++i];
    if (value === undefined || value === '') throw new Error(`${flag} needs a value.`);
    raw[key] = value;
  }
  for (const [flag, key] of Object.entries(OPTIONS)) if (!(key in raw)) throw new Error(`${flag} is required.`);
  const number = (key, flag) => positive(/^\d+(\.\d+)?$/.test(raw[key]) ? Number(raw[key]) : NaN, flag);
  const maxSessions = number('maxSessions', '--max-sessions');
  if (!Number.isInteger(maxSessions)) throw new Error('--max-sessions must be a whole number.');
  const maxCostUsd = number('maxCostUsd', '--max-cost-usd');
  const timeoutMin = number('timeoutMin', '--timeout-min');
  if (timeoutMin > MAX_TIMEOUT_MIN) throw new Error(`--timeout-min must be at most ${MAX_TIMEOUT_MIN}.`);

  const batchFile = resolve(cwd, raw.batch);
  let data;
  try {
    const st = statSync(batchFile);
    if (!st.isFile()) throw new Error('not a regular file');
    if (st.size > MAX_BATCH_BYTES) throw new Error(`batch file exceeds ${MAX_BATCH_BYTES} bytes`);
    data = JSON.parse(readFileSync(batchFile, 'utf8'));
  } catch (err) {
    throw new Error(`Cannot read batch file: ${err.message}`);
  }
  if (!Array.isArray(data?.sessions) || !data.sessions.length) throw new Error('The batch file needs a non-empty "sessions" list.');
  const sessions = data.sessions.map(parseSession);
  if (sessions.length > maxSessions) throw new Error(`The batch has ${sessions.length} sessions, above --max-sessions ${maxSessions}.`);
  for (const s of sessions) {
    s.cwd = resolve(cwd, s.cwd);
    if (!statSync(s.cwd, { throwIfNoEntry: false })?.isDirectory()) throw new Error(`Folder for ${s.name} does not exist: ${s.cwd}`);
  }
  const sum = (key) => Math.round(sessions.reduce((n, s) => n + s[key], 0) * 1e6) / 1e6;
  const budgetUsd = sum('budgetUsd');
  if (budgetUsd > maxCostUsd) throw new Error(`Session budgets add up to ${usd(budgetUsd)}, above --max-cost-usd ${usd(maxCostUsd)}.`);
  return { batchFile, sessions, maxSessions, maxCostUsd, timeoutMin, estimateUsd: sum('estimateUsd'), approved };
}

export function planSummary(plan) {
  return [
    `${plan.sessions.length} headless Claude session(s), one at a time`,
    `estimated cost ${usd(plan.estimateUsd)}`,
    `hard caps: ${plan.maxSessions} session(s), ${usd(plan.maxCostUsd)} total, ${plan.timeoutMin} min per session`,
  ].join('; ');
}

function planDetails(plan) {
  return [
    planSummary(plan),
    ...plan.sessions.map(
      (s) =>
        `  ${s.name}: model ${s.model ?? 'default'}, estimate ${usd(s.estimateUsd)}, cap ${usd(s.budgetUsd)}, ` +
        `permissions ${s.permissionMode ?? 'default'}, tools ${s.allowedTools.join(' ') || 'default'}, in ${s.cwd}`
    ),
    'Costs are the dollar figures Claude Code reports. It checks its cap between model calls, so the last call can go slightly over.',
  ].join('\n');
}

function resolveClaude(env) {
  const names = process.platform === 'win32' ? ['claude.exe', 'claude.cmd'] : ['claude'];
  for (const dir of (env.PATH ?? env.Path ?? '').split(delimiter).filter(Boolean)) {
    for (const name of names) {
      const file = join(dir, name);
      if (!statSync(file, { throwIfNoEntry: false })?.isFile()) continue;
      if (process.platform !== 'win32') {
        try {
          accessSync(file, constants.X_OK);
        } catch {
          continue;
        }
      }
      return file;
    }
  }
  throw new Error('claude is not on PATH.');
}

function killTree(child, signal) {
  if (!child?.pid) return;
  try {
    if (process.platform === 'win32') spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' }).on('error', () => {});
    else process.kill(-child.pid, signal);
  } catch {
    // The group is already gone.
  }
}

function runSession(bin, session, budgetUsd, timeoutMs, env, onStart) {
  const args = ['-p', '--output-format', 'json', '--max-budget-usd', String(budgetUsd)];
  if (session.model) args.push('--model', session.model);
  if (session.permissionMode) args.push('--permission-mode', session.permissionMode);
  if (session.allowedTools.length) args.push(`--allowedTools=${session.allowedTools.join(',')}`);
  const viaCmd = bin.endsWith('.cmd');
  return new Promise((done) => {
    // The prompt goes through stdin, so it can never be read as an option. The process group lets a timeout stop everything.
    const child = spawn(viaCmd ? `"${bin}"` : bin, viaCmd ? args.map((a) => `"${a}"`) : args, {
      cwd: session.cwd,
      env,
      shell: viaCmd,
      detached: process.platform !== 'win32',
      stdio: ['pipe', 'pipe', 'inherit'],
    });
    onStart(child);
    const chunks = [];
    let size = 0;
    let stopped = '';
    let settled = false;
    const timers = [];
    const finish = (code) => {
      if (settled) return;
      settled = true;
      timers.forEach(clearTimeout);
      child.stdout.destroy();
      done({ code, stopped, stdout: Buffer.concat(chunks).toString('utf8') });
    };
    const stop = (why) => {
      if (stopped) return;
      stopped = why;
      killTree(child, 'SIGTERM');
      timers.push(setTimeout(() => {
        killTree(child, 'SIGKILL');
        timers.push(setTimeout(() => finish(null), 1000));
      }, KILL_GRACE_MS));
    };
    timers.push(setTimeout(() => stop('timed out'), timeoutMs));
    child.stdout.on('data', (d) => {
      size += d.length;
      if (size > MAX_OUTPUT_BYTES) stop('wrote too much output');
      else chunks.push(d);
    });
    child.stdin.on('error', () => {});
    child.on('error', (err) => {
      stopped ||= `could not start: ${err.message}`;
      finish(null);
    });
    // Anything the session left running could keep spending.
    child.on('exit', () => killTree(child, 'SIGKILL'));
    child.on('close', finish);
    child.stdin.end(session.prompt);
  });
}

function parseResult(stdout) {
  try {
    const data = JSON.parse(stdout);
    const result = Array.isArray(data) ? data.findLast((e) => e?.type === 'result') : data;
    const cost = result?.total_cost_usd;
    return typeof cost === 'number' && Number.isFinite(cost) && cost >= 0 ? result : null;
  } catch {
    return null;
  }
}

export async function runBatch(plan, { env = process.env, log = console.log, onStart = () => {} } = {}) {
  const bin = resolveClaude(env);
  const outDir = `${plan.batchFile}.results`;
  mkdirSync(outDir, { recursive: true });
  let spentUsd = 0;
  let started = 0;
  let failed = 0;
  let halted = '';
  for (const [i, session] of plan.sessions.entries()) {
    const budget = Math.floor(Math.min(session.budgetUsd, plan.maxCostUsd - spentUsd) * 1e4) / 1e4;
    if (budget <= 0) {
      halted = `the ${usd(plan.maxCostUsd)} cost cap is used up`;
      break;
    }
    log(`[${i + 1}/${plan.sessions.length}] ${session.name}: started, cap ${usd(budget)}`);
    started++;
    let res;
    try {
      res = await runSession(bin, session, budget, plan.timeoutMin * 60_000, env, onStart);
    } finally {
      onStart(null);
    }
    writeFileSync(join(outDir, `${String(i + 1).padStart(2, '0')}-${session.name}.json`), res.stdout);
    const result = parseResult(res.stdout);
    const subtypeFailed = typeof result?.subtype === 'string' && result.subtype !== 'success';
    const ok = Boolean(result) && !res.stopped && res.code === 0 && !result.is_error && !subtypeFailed;
    if (!ok) failed++;
    if (result) spentUsd += result.total_cost_usd;
    const state = ok ? 'done' : `FAILED (${res.stopped || result?.subtype || `exit ${res.code}`})`;
    log(`[${i + 1}/${plan.sessions.length}] ${session.name}: ${state}, cost ${result ? usd(result.total_cost_usd) : 'unknown'}, total ${usd(spentUsd)}`);
    if (!result) {
      halted = `${session.name} reported no cost, so the cap can no longer be enforced`;
      break;
    }
    if (spentUsd > plan.maxCostUsd + 1e-6) {
      halted = `the ${usd(plan.maxCostUsd)} cost cap is exceeded (${session.name} spent ${usd(result.total_cost_usd)}, total ${usd(spentUsd)})`;
      break;
    }
    if (result.total_cost_usd > budget + 1e-6) {
      halted =
        spentUsd >= plan.maxCostUsd - 1e-6
          ? `the ${usd(plan.maxCostUsd)} cost cap is used up (${session.name} exceeded its ${usd(budget)} per-session budget)`
          : `${session.name} spent ${usd(result.total_cost_usd)}, exceeding its ${usd(budget)} per-session budget; refusing further sessions so the ${usd(plan.maxCostUsd)} cost cap cannot be exceeded`;
      break;
    }
  }
  const skipped = plan.sessions.length - started;
  if (halted) log(`Stopped: ${halted}. ${skipped} session(s) not started.`);
  log(`Results: ${outDir}`);
  return { ok: !failed && !halted, started, skipped, failed, spentUsd, halted };
}

async function main(argv) {
  const [mode, ...args] = argv;
  if (!mode || mode === '--help' || mode === '-h') {
    console.log(USAGE);
    return mode ? 0 : 2;
  }
  if (mode !== 'plan' && mode !== 'run') throw new Error(`Unknown command: ${mode}`);
  const plan = planBatch(args);
  console.log(planDetails(plan));
  if (mode === 'plan') return 0;
  // Interactive TTY prompts unless --approved was passed; non-TTY runs MUST pass --approved explicitly.
  if (process.stdin.isTTY) {
    if (!plan.approved) {
      const rl = createInterface({ input: process.stdin, output: process.stdout });
      const answer = await rl.question('Start these sessions? Type yes: ');
      rl.close();
      if (answer.trim().toLowerCase() !== 'yes') {
        console.log('Nothing started.');
        return 1;
      }
    }
  } else if (!plan.approved) {
    console.error('headless-batch: non-TTY `run` requires --approved (obtain explicit user approval first). Nothing started.');
    return 2;
  }
  let current = null;
  for (const [signal, code] of [['SIGINT', 130], ['SIGTERM', 143], ['SIGHUP', 129]]) {
    process.on(signal, () => {
      if (current) killTree(current, 'SIGKILL');
      process.exit(code);
    });
  }
  const res = await runBatch(plan, { onStart: (child) => (current = child) });
  return res.ok ? 0 : 1;
}

const isCli = (() => {
  try {
    return Boolean(process.argv[1]) && realpathSync(process.argv[1]) === realpathSync(import.meta.filename);
  } catch {
    return false;
  }
})();
if (isCli) {
  try {
    process.exitCode = await main(process.argv.slice(2));
  } catch (err) {
    console.error(`headless-batch: ${err.message}\nNothing more was started. See --help.`);
    process.exitCode = 2;
  }
}
