#!/usr/bin/env node
// Zero-dep self-reported QA verdict checker, coverage manifest enforcer, and heuristic
// privacy/secret pattern pre-screen for `recast`. Pure Node built-ins only -- zero network,
// zero child_process, zero automatic uploads. Reads HOME/USERPROFILE only to discover ~/.recast/references/.
//
// Usage:
//   node privacy-gate.mjs check-quality --plan <plan.json> --evidence <evidence.json> [--manifest <manifest.json>] [--dir <lib>]... [--exhaustive | --partial --reason "<text>"] [--snapshot <wiring.json>] [--json]
//     --snapshot saves the verdict beside the slop-scan snapshot, so --kept can report missing or stale QA.
//     Always includes non-empty default libraries (.recast/references, ~/.recast/references); --dir adds to them.
//     Exhaustive coverage is the default; partial audits require --partial --reason "<text>".
//   node privacy-gate.mjs check-coverage [--manifest <manifest.json>] [--dir <lib>]... [--include-defaults] [--exhaustive | --partial --reason "<text>"] [--require-opened] [--json]
//   node privacy-gate.mjs check-privacy <file-or-dir> [--strict-public] [--json]
//   node privacy-gate.mjs --self-test
//
// LIMITATIONS:
//   - Privacy scanning uses bounded regex heuristics for common secret/PII/path patterns.
//     It is ONLY a pre-screen, NOT a guarantee of privacy, PII removal, or IP clearance.
//   - Quality checks evaluate caller-supplied evidence JSON; human reviewers must
//     independently verify builds, DOM/a11y/responsive/performance checks, and flows.

import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, extname, join, relative, resolve } from 'node:path';
import { isCliEntry, validateCoverage } from './coverage-manifest.mjs';
import { scanDir } from './slop-scan.mjs';

export const PRIVACY_DISCLAIMER =
  'Heuristic pattern pre-screen only (not a guarantee of privacy, PII removal, or IP/licensing clearance); mandatory human review required.';

const TEXT_EXTS = new Set(['.md', '.txt', '.json', '.mjs', '.js', '.ts', '.tsx', '.jsx', '.css', '.html', '.yml', '.yaml']);
const IGNORE_DIRS = new Set(['.git', 'node_modules', 'dist', 'build', '.next']);

const SECRET_RULES = [
  { id: 'private-key-block', re: /-----BEGIN (?:RSA |EC |OPENSSH |DSA )?PRIVATE KEY-----/g, msg: 'Private key material detected' },
  { id: 'openai-or-sk-key', re: /\bsk-(?:proj-)?[A-Za-z0-9_-]{20,}\b/g, msg: 'Secret sk- API key detected' },
  { id: 'github-token', re: /\bgh[pousr]_[A-Za-z0-9]{20,}\b/g, msg: 'GitHub personal/OAuth token detected' },
  { id: 'gitlab-token', re: /\bglpat-[A-Za-z0-9_-]{16,}\b/g, msg: 'GitLab token detected' },
  { id: 'google-api-key', re: /\bAIza[0-9A-Za-z_-]{30,}\b/g, msg: 'Google API key detected' },
  { id: 'slack-token', re: /\bxox[baprs]-[0-9A-Za-z-]{10,}\b/g, msg: 'Slack token detected' },
  { id: 'aws-access-key', re: /\bAKIA[0-9A-Z]{16}\b/g, msg: 'AWS access key ID detected' },
  { id: 'bearer-secret', re: /\bBearer\s+(?!<|YOUR_|REDACTED|EXAMPLE|TOKEN\b)[A-Za-z0-9._-]{24,}\b/gi, msg: 'Hardcoded Bearer credential detected' },
  { id: 'url-basic-auth', re: /https?:\/\/[^/\s:@]+:[^/\s@]+@[a-zA-Z0-9.-]+/g, msg: 'URL with embedded credentials detected' },
  {
    id: 'env-secret-assignment',
    re: /\b(?:RECAST_VISION_API_KEY|JEV_API_KEY|TYPESAFE_API_KEY|OPENAI_API_KEY|ANTHROPIC_API_KEY|GEMINI_API_KEY|DATABASE_URL|API_SECRET|ACCESS_TOKEN)\s*[:=]\s*[\x22\x27]?(?!<|YOUR_|REDACTED|EXAMPLE|\*+|\x24\x7b)[A-Za-z0-9._:/@-]{12,}/gi,
    msg: 'Hardcoded environment secret assignment detected',
  },
];

const PUBLIC_HYGIENE_RULES = [
  { id: 'local-home-path', re: /(?:\/Users\/[A-Za-z0-9._-]+|\/home\/[A-Za-z0-9._-]+|C:\\Users\\[A-Za-z0-9._-]+)/g, msg: 'Machine-specific local user path detected' },
  { id: 'raw-stitch-pack-ref', re: /\bstitch_[a-z0-9_]{3,}\b/gi, msg: 'Raw local Stitch pack identifier detected' },
  { id: 'private-vault-path', re: /~\/\.agents\/vaults\/recast\b/g, msg: 'Direct local vault path detected' },
  {
    id: 'non-example-email',
    re: /\b[A-Za-z0-9._%+-]+@(?!(?:[A-Za-z0-9-]+\.)*example\.(?:com|org|net)\b|users\.noreply\.github\.com\b)[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g,
    msg: 'Potential personal/customer email address detected',
  },
  {
    id: 'private-network-host',
    re: /\b(?:10\.\d{1,3}\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3}|[a-z0-9-]+\.(?:internal|corp|lan|local))\b/gi,
    msg: 'Private/internal network address detected',
  },
  { id: 'embedded-data-image', re: /data:image\/[a-z0-9.+-]+;base64,[A-Za-z0-9+/=]{120,}/gi, msg: 'Embedded base64 image payload detected' },
];

export function scanPrivacy(text, { strictPublic = false, sourcePath = '' } = {}) {
  const blocking = [];
  const warnings = [];
  const src = sourcePath || '<input>';

  for (const rule of SECRET_RULES) {
    const matches = text.match(rule.re);
    if (matches && matches.length) {
      blocking.push({ id: rule.id, count: matches.length, source: src, msg: rule.msg });
    }
  }

  for (const rule of PUBLIC_HYGIENE_RULES) {
    const matches = text.match(rule.re);
    if (matches && matches.length) {
      const finding = { id: rule.id, count: matches.length, source: src, msg: rule.msg };
      if (strictPublic) blocking.push(finding);
      else warnings.push(finding);
    }
  }

  return {
    ok: blocking.length === 0,
    strict_public: strictPublic,
    heuristic_only: true,
    note: PRIVACY_DISCLAIMER,
    blocking,
    warnings,
  };
}

export function scanPathPrivacy(targetPath, { strictPublic = false } = {}) {
  const abs = resolve(targetPath);
  const st = statSync(abs);
  const files = [];
  if (st.isFile()) {
    files.push(abs);
  } else {
    const walk = (dir) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        if (entry.name.startsWith('.') || IGNORE_DIRS.has(entry.name)) continue;
        const full = join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (entry.isFile() && TEXT_EXTS.has(extname(entry.name).toLowerCase())) files.push(full);
      }
    };
    walk(abs);
  }

  const blocking = [];
  const warnings = [];
  for (const f of files) {
    const rel = st.isFile() ? basename(f) : relative(abs, f).replace(/\\/g, '/');
    const res = scanPrivacy(readFileSync(f, 'utf8'), { strictPublic, sourcePath: rel });
    blocking.push(...res.blocking);
    warnings.push(...res.warnings);
  }
  return {
    ok: blocking.length === 0,
    strict_public: strictPublic,
    heuristic_only: true,
    note: PRIVACY_DISCLAIMER,
    files_scanned: files.length,
    blocking,
    warnings,
  };
}

function qaUrl(value, target) {
  if (typeof value !== 'string') return null;
  try {
    const url = new URL(value);
    if (url.username || url.password) return null;
    const path = decodeURIComponent(url.pathname);
    if (target === 'prototype') return url.protocol === 'file:' && /\.html$/i.test(path) ? url.href : null;
    if (target !== 'app' || !['http:', 'https:'].includes(url.protocol)) return null;
    return /(?:^|\/)\.recast(?:\/|$)/i.test(path) ? null : url.href;
  } catch {
    return null;
  }
}

/**
 * @param {Record<string, unknown>} [evidence]
 * @param {Record<string, unknown>} [plan]
 * @param {{ coverage?: Record<string, any> | null }} [options]
 */
export function evaluateQualityGate(evidence = {}, plan = {}, { coverage = null } = {}) {
  const passed = [];
  const failed = [];
  let defect = false;
  function check(id, ok, broken = false) {
    (ok ? passed : failed).push(id);
    if (broken) defect = true;
  }
  const text = (value) => typeof value === 'string' && value.trim().length > 0;
  const data = evidence && typeof evidence === 'object' && !Array.isArray(evidence) ? evidence : {};
  for (const id of ['dom_audit_pass', 'project_checks_pass', 'rendered_ui_pass', 'accessibility_pass', 'responsive_pass', 'performance_pass']) {
    check(id, data[id] === true, data[id] === false);
  }
  for (const id of ['dom_issues_count', 'unresolved_reviews_count', 'wiring_dropped', 'wave2_pileup_files']) {
    const count = data[id];
    check(id, count === 0, id !== 'unresolved_reviews_count' && typeof count === 'number' && Number.isInteger(count) && count > 0);
  }
  const target = plan?.target === 'app' || plan?.target === 'prototype' ? plan.target : null;
  const required = Array.isArray(plan?.flows) ? plan.flows : [];
  const byId = new Map();
  for (const row of required) {
    const url = qaUrl(row?.url, target);
    if (!url || !text(row.id) || row.id !== row.id.trim() || !text(row.action) || !text(row.expected)) continue;
    if (row.observed !== undefined || row.pass !== undefined) continue;
    byId.set(row.id, { url, expected: row.expected });
  }
  check('plan', required.length > 0 && byId.size === required.length);

  const flows = Array.isArray(data.flows) ? data.flows : [];
  const covered = new Set();
  let wrongRoute = false;
  let wrongResult = false;
  for (const flow of flows) {
    if (flow?.pass === false) wrongResult = true;
    const step = byId.get(flow?.id);
    if (!step) continue;
    covered.add(flow.id);
    if (text(flow.url) && qaUrl(flow.url, target) !== step.url) wrongRoute = true;
    if (text(flow.observed) && flow.observed !== step.expected) wrongResult = true;
  }
  check('coverage', covered.size > 0 && covered.size === required.length && covered.size === flows.length);
  check('target', !wrongRoute && covered.size > 0 && flows.every(flow => text(flow?.url)), wrongRoute);
  check('flows', !wrongResult && flows.length > 0 && flows.every(flow => text(flow?.observed) && flow.pass === true), wrongResult);

  const planned = plan?.references ?? [];
  if (!Array.isArray(planned) || planned.length) {
    const notes = Array.isArray(data.references) ? data.references : [];
    const ids = new Set(Array.isArray(planned) ? planned.map((row) => row?.id) : []);
    check('references', Array.isArray(planned) && ids.size === planned.length && planned.length <= 3
      && planned.every((row) => text(row?.id) && text(row.source) && text(row.job)
        && notes.some((note) => note?.id === row.id && text(note.observed) && text(note.motion) && text(note.applied))));
  }

  if (plan?.depth === 'redesign') {
    const { idea, before, after, layout_changed: changed } = data.redesign ?? {};
    const files = [before, after].map((path) => (text(path) && existsSync(path) && statSync(path).isFile() ? readFileSync(path) : null));
    const same = Boolean(files[0] && files[1] && files[0].equals(files[1]));
    check('redesign', text(idea) && files.every((file) => file?.length) && !same && changed === true, same || changed === false);
  }

  const surfaces = Object.entries(data.theme_surfaces ?? {});
  check('theme_surfaces', surfaces.length > 0 && surfaces.every(([mode, surface]) =>
    (mode === 'light' || mode === 'dark') && surface === mode));

  const { selects, dialogs } = data.keyboard ?? {};
  check('keyboard.selects', Array.isArray(selects));
  check('keyboard.dialogs', Array.isArray(dialogs));
  if (Array.isArray(selects)) selects.forEach((item, i) => {
    const measured = text(item?.before) && text(item.expected) && text(item.observed)
      && item.before.trim() !== item.expected.trim();
    const changed = measured && item.observed.trim() === item.expected.trim();
    check(`keyboard.selects[${i}]`, changed, measured && !changed);
  });
  if (Array.isArray(dialogs)) dialogs.forEach((item, i) => {
    for (const key of ['tab_contained', 'escape_closed', 'focus_returned']) {
      check(`keyboard.dialogs[${i}].${key}`, item?.[key] === true, item?.[key] === false);
    }
  });

  // Old reports can supply negative evidence, never a substitute for live checks.
  if ('critic_verdict' in data) check('critic_verdict', data.critic_verdict === 'ship');
  if ('visual_gate_verdict' in data) {
    check('visual_gate_verdict', data.visual_gate_verdict === 'PASS_DEFECT_GATE' || data.visual_gate_verdict === 'NATIVE_VERIFIED');
  }
  for (const id of ['blocked', 'unverified']) {
    if (id in data) check(id, Array.isArray(data[id]) && data[id].length === 0);
  }

  let coverageSummary = null;
  if (coverage && typeof coverage === 'object') {
    const covIssues = Array.isArray(coverage.issues) ? coverage.issues : [];
    if (coverage.applicable) {
      const integrityIssues = covIssues.filter(
        (i) => i.code !== 'no_opened_references' && i.code !== 'incomplete_exhaustive_audit' && i.code !== 'zero_checked_items',
      );
      check('coverage_manifest', integrityIssues.length === 0, integrityIssues.length > 0);
      const noOpened = covIssues.some((i) => i.code === 'no_opened_references');
      check('references_opened', !noOpened, noOpened);
      const incomplete = covIssues.some((i) => i.code === 'incomplete_exhaustive_audit' || i.code === 'zero_checked_items');
      if (coverage.exhaustive || incomplete) {
        check('exhaustive_coverage', !incomplete, incomplete);
      }
    }
    coverageSummary = {
      applicable: Boolean(coverage.applicable),
      exhaustive: Boolean(coverage.exhaustive),
      partial: Boolean(coverage.partial),
      partial_reason: coverage.partial_reason ?? null,
      libraries: coverage.libraries ?? [],
      counts: coverage.counts ?? { total: 0, checked: 0, skipped: 0, explicitly_skipped: 0, shortlisted: 0, opened: 0 },
      warnings: Array.isArray(coverage.warnings) ? coverage.warnings : [],
      issues: covIssues,
    };
  }

  const blocked = Array.isArray(data.blocked) && data.blocked.some(text);
  const verdict = defect ? 'FAIL' : blocked ? 'BLOCKED' : failed.length ? 'UNVERIFIED' : 'PASS';
  const result = {
    verdict,
    target,
    eligible: verdict === 'PASS',
    self_reported_input: true,
    note: 'Evaluates supplied evidence only. Reviewers must confirm the actual checks independently.',
    passed_criteria: passed,
    failed_criteria: failed,
  };
  if (coverageSummary) result.coverage = coverageSummary;
  return result;
}

function getFlag(args, flag, fallback = '') {
  const i = args.indexOf(flag);
  return i >= 0 && args[i + 1] && !args[i + 1].startsWith('--') ? args[i + 1] : fallback;
}

function getFlags(args, flag) {
  const values = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] !== flag) continue;
    const next = args[i + 1];
    if (!next || next.startsWith('--')) return null;
    values.push(next);
    i++;
  }
  return values;
}

function runSelfTest() {
  const clean = scanPrivacy('Synthetic contact test@sub.example.com uses oklch(0.14 0.008 250).', { strictPublic: true });
  // Build synthetic violations at runtime so the scanner can also inspect its own source.
  const leaky = scanPrivacy([
    'sk-proj-' + 'x'.repeat(25),
    ['', 'Users', 'sample', 'work'].join('/'),
    ['stitch', 'sample', 'pack'].join('_'),
    ['sample', 'invalid.test'].join('@'),
    [10, 0, 4, 21].join('.'),
  ].join(' '), { strictPublic: true });
  const url = 'http://localhost:3000/settings';
  const plan = { target: 'app', flows: [{ id: 'save', url, action: 'Save and reload', expected: 'Updated' }] };
  const goodEv = {
    dom_audit_pass: true, dom_issues_count: 0, unresolved_reviews_count: 0, wiring_dropped: 0,
    wave2_pileup_files: 0, project_checks_pass: true, rendered_ui_pass: true,
    flows: [{ id: 'save', url, observed: 'Updated', pass: true }],
    theme_surfaces: { light: 'light' }, keyboard: { selects: [], dialogs: [] },
    accessibility_pass: true, responsive_pass: true, performance_pass: true,
  };
  const covMissing = {
    applicable: true, ok: false, exhaustive: false, libraries: [],
    counts: { total: 5, checked: 0, skipped: 5, explicitly_skipped: 0, shortlisted: 0, opened: 0 },
    issues: [{ code: 'missing_manifest', message: 'Missing manifest.' }],
  };
  const covNoOpen = {
    applicable: true, ok: false, exhaustive: false, libraries: [],
    counts: { total: 5, checked: 1, skipped: 4, explicitly_skipped: 0, shortlisted: 1, opened: 0 },
    issues: [{ code: 'no_opened_references', message: 'No opened references.' }],
  };
  const covComplete = {
    applicable: true, ok: true, exhaustive: true, libraries: [],
    counts: { total: 5, checked: 5, skipped: 0, explicitly_skipped: 0, shortlisted: 2, opened: 2 },
    issues: [],
  };
  const checks = [
    ['clean text passes strictPublic', clean.ok && clean.heuristic_only],
    ['leaky text catches secret/path/stitch/email/IP', !leaky.ok && leaky.blocking.length >= 5],
    ['valid evidence returns PASS', evaluateQualityGate(goodEv, plan).verdict === 'PASS'],
    ['failing flow returns FAIL', evaluateQualityGate({ ...goodEv, flows: [{ ...goodEv.flows[0], pass: false }] }, plan).verdict === 'FAIL'],
    ['blocked list returns BLOCKED', evaluateQualityGate({ ...goodEv, blocked: ['OS menu'] }, plan).verdict === 'BLOCKED'],
    ['unresolved review returns UNVERIFIED', evaluateQualityGate({ ...goodEv, unresolved_reviews_count: 1 }, plan).verdict === 'UNVERIFIED'],
    ['missing coverage manifest returns FAIL', evaluateQualityGate(goodEv, plan, { coverage: covMissing }).verdict === 'FAIL'],
    ['no opened references returns FAIL', evaluateQualityGate(goodEv, plan, { coverage: covNoOpen }).verdict === 'FAIL'],
    ['complete coverage returns PASS', evaluateQualityGate(goodEv, plan, { coverage: covComplete }).verdict === 'PASS'],
  ];
  let pass = true;
  for (const [label, ok] of checks) {
    console.log((ok ? 'PASS ' : 'FAIL ') + label);
    if (!ok) pass = false;
  }
  process.exit(pass ? 0 : 1);
}

const isCli = isCliEntry(import.meta.url);
if (isCli) {
  const args = process.argv.slice(2);
  if (args.includes('--self-test')) {
    runSelfTest();
  } else {
    const cmd = args[0];
    const asJson = args.includes('--json');
    if (cmd === 'check-privacy') {
      const target = args[1];
      if (!target || target.startsWith('--') || !existsSync(target)) {
        console.error('Usage: node privacy-gate.mjs check-privacy <file-or-dir> [--strict-public] [--json]');
        process.exit(2);
      }
      const res = scanPathPrivacy(target, { strictPublic: args.includes('--strict-public') });
      if (asJson) console.log(JSON.stringify(res, null, 2));
      else {
        console.log('Privacy pattern pre-screen (' + (res.strict_public ? 'strict-public' : 'local') + '): ' + (res.ok ? '0 KNOWN-PATTERN HITS' : 'BLOCKED'));
        console.log('  Note: ' + res.note);
        for (const f of [...res.blocking, ...res.warnings]) console.log('  [' + f.id + '] ' + f.source + ': ' + f.msg);
      }
      process.exit(res.ok ? 0 : 1);
    } else if (cmd === 'check-coverage') {
      const manifestPath = getFlag(args, '--manifest');
      const dirs = getFlags(args, '--dir');
      const includeDefaults = args.includes('--include-defaults');
      const exhaustive = args.includes('--exhaustive');
      const partial = args.includes('--partial');
      const partialReason = getFlag(args, '--reason').trim();
      const requireOpened = args.includes('--require-opened');
      if (dirs === null || (args.includes('--manifest') && !manifestPath) ||
          (partial && exhaustive) || (partial && !partialReason) ||
          (!partial && args.includes('--reason'))) {
        console.error('Usage: node privacy-gate.mjs check-coverage [--manifest <manifest.json>] [--dir <lib>]... [--include-defaults] [--exhaustive | --partial --reason "<text>"] [--require-opened] [--json]');
        process.exit(2);
      }
      const cov = validateCoverage({
        manifestPath,
        dirs,
        includeDefaultLibraries: dirs.length === 0 || includeDefaults,
        exhaustive,
        partial,
        partialReason,
        requireOpened,
      });
      const output = {
        verdict: cov.verdict,
        eligible: cov.ok,
        applicable: cov.applicable,
        exhaustive: cov.exhaustive,
        partial: cov.partial,
        partial_reason: cov.partial_reason,
        libraries: cov.libraries,
        counts: cov.counts,
        warnings: cov.warnings,
        issues: cov.issues,
      };
      if (asJson) console.log(JSON.stringify(output, null, 2));
      else {
        console.log(`Coverage check (${cov.partial ? 'partial' : 'exhaustive'}): ${cov.verdict}`);
        console.log(`  Counts: total=${cov.counts.total} checked=${cov.counts.checked} skipped=${cov.counts.skipped} shortlisted=${cov.counts.shortlisted} opened=${cov.counts.opened}`);
        if (cov.partial_reason) console.log(`  Partial reason: ${cov.partial_reason}`);
        for (const w of cov.warnings) console.log(`  Warning: ${w}`);
        for (const issue of cov.issues) console.log(`  - [${issue.code}] ${issue.message}`);
      }
      process.exit(cov.ok ? 0 : 1);
    } else if (cmd === 'check-quality') {
      const planPath = getFlag(args, '--plan');
      const evPath = getFlag(args, '--evidence');
      const snapshot = getFlag(args, '--snapshot');
      const manifestPath = getFlag(args, '--manifest');
      const dirs = getFlags(args, '--dir');
      const exhaustive = args.includes('--exhaustive');
      const partial = args.includes('--partial');
      const partialReason = getFlag(args, '--reason').trim();
      const isFile = (p) => Boolean(p) && existsSync(p) && statSync(p).isFile();
      if (!isFile(planPath) || !isFile(evPath) || (args.includes('--snapshot') && !isFile(snapshot)) ||
          dirs === null || (args.includes('--manifest') && !manifestPath) ||
          (partial && exhaustive) || (partial && !partialReason) ||
          (!partial && args.includes('--reason'))) {
        console.error('Usage: node privacy-gate.mjs check-quality --plan <plan.json> --evidence <evidence.json> [--manifest <manifest.json>] [--dir <lib>]... [--exhaustive | --partial --reason "<text>"] [--snapshot <wiring.json>] [--json]');
        process.exit(2);
      }
      let plan, evidence;
      try {
        plan = JSON.parse(readFileSync(planPath, 'utf8'));
        evidence = JSON.parse(readFileSync(evPath, 'utf8'));
      } catch {
        console.error('Expected readable JSON for both the plan and evidence.');
        process.exit(2);
      }
      const coverage = validateCoverage({
        manifestPath,
        dirs,
        includeDefaultLibraries: true,
        exhaustive,
        partial,
        partialReason,
        requireOpenedIfNonEmpty: true,
      });
      const res = evaluateQualityGate(evidence, plan, { coverage });
      if (snapshot) {
        const snapRaw = readFileSync(snapshot, 'utf8');
        const snapshot_hash = createHash('sha256').update(snapRaw).digest('hex');
        let files_hashes = null;
        try {
          const snapJson = JSON.parse(snapRaw);
          const snapTarget = typeof snapJson?.scan_target === 'string' ? snapJson.scan_target : snapJson?.root;
          if (typeof snapTarget === 'string' && existsSync(snapTarget)) {
            const scanned = scanDir(snapTarget);
            files_hashes = Object.fromEntries(Object.entries(scanned.files).map(([rel, f]) => [rel, f.hash]));
          }
        } catch {
          // Keep hash-bound receipt even if snapshot JSON or target path cannot be re-scanned.
        }
        writeFileSync(`${snapshot}.qa.json`, JSON.stringify({ verdict: res.verdict, at: Date.now(), snapshot_hash, files_hashes }), { mode: 0o600 });
      }
      if (asJson) console.log(JSON.stringify(res, null, 2));
      else {
        console.log('Quality threshold check (' + (res.target ?? 'unknown target') + ', self-reported): ' + res.verdict);
        console.log('  Note: ' + res.note);
        if (res.coverage) {
          const c = res.coverage.counts;
          const modeLabel = !res.coverage.applicable ? 'none' : res.coverage.partial ? 'partial' : 'exhaustive';
          console.log(`  Coverage (${modeLabel}): total=${c.total} checked=${c.checked} skipped=${c.skipped} shortlisted=${c.shortlisted} opened=${c.opened}`);
          if (res.coverage.partial_reason) console.log(`  Partial reason: ${res.coverage.partial_reason}`);
          for (const w of res.coverage.warnings) console.log(`  Warning: ${w}`);
          for (const issue of res.coverage.issues) console.log(`  - [${issue.code}] ${issue.message}`);
        }
        for (const f of res.failed_criteria) console.log('  - ' + f);
      }
      process.exit(res.eligible ? 0 : 1);
    } else {
      console.error('Usage: node privacy-gate.mjs check-quality|check-coverage|check-privacy|--self-test');
      process.exit(2);
    }
  }
}
