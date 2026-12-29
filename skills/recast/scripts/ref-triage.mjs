#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import {
  appendFileSync, closeSync, constants, copyFileSync, existsSync, lstatSync, mkdirSync,
  openSync, readdirSync, readFileSync, unlinkSync,
} from 'node:fs';
import { basename, dirname, extname, join, relative, sep } from 'node:path';
import { parseArgs } from 'node:util';

import {
  CoverageError, createCoverageManifest, isCliEntry, realPath, recordCoverageEntries, resolveOutputPath,
} from './coverage-manifest.mjs';

const TARGET_HOST = 'api.typesafe.ai';
const ENDPOINT = `https://${TARGET_HOST}/v1/systemone`;
const MAX_IMAGE_BYTES = 10 * 1024 * 1024; // 10 MB per image capture

const usage = `Offline coverage manifests (no network, works on all library file types):
  node ref-triage.mjs manifest --out MANIFEST.json [--dir DIR]... [--include-defaults] [--exhaustive | --partial --reason TEXT] [--json]
  node ref-triage.mjs record --manifest MANIFEST.json [--check ID]... [--check-file LIST]...
    [--skip ID]... [--skip-file LIST]... [--shortlist ID]... [--shortlist-file LIST]...
    [--open ID]... [--open-file LIST]... [--reason TEXT] [--skip-reason TEXT]
    [--exhaustive | --partial --reason TEXT] [--json]
  Default libraries (when --dir is omitted, or with --include-defaults): .recast/references/ and ~/.recast/references/.
  Manifests default to exhaustive=true; partial audits require --partial --reason "<text>".
  --skip and --skip-file require a non-empty --reason (or tab-separated ID<TAB>REASON lines).
  --check and --open record a 12-char SHA-256 prefix of each live file at record time.
  Keep MANIFEST.json outside the read-only library; manifest refuses to overwrite existing files.
  Generating a manifest never marks items checked or opened.

Optional Jev scoring (PNG/JPEG captures only, max 10 MB per image, skips symlinks):
  node ref-triage.mjs --dir DIR --questions QUESTIONS.json --out RESULTS.jsonl [--send]
  Only --send submits images and questions to Jev (${TARGET_HOST}). Obtain permission first.
  Use a separate output outside DIR per surface and rubric. Key via JEV_API_KEY or macOS
  Keychain service typesafe-api-key. Example questions file (named Score or Noul):
  {"fit":{"type":"noul","instructions":"Is the main task visible in the image?"}}`;

class TriageError extends Error {}

function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  const mb = bytes / (1024 * 1024);
  return `${Number.isInteger(mb) ? mb : mb.toFixed(2)} MB`;
}

function keyForRequest() {
  const env = process.env.JEV_API_KEY?.trim();
  if (env) return env;
  if (process.platform === 'darwin') {
    try {
      const key = execFileSync('/usr/bin/security', ['find-generic-password', '-s', 'typesafe-api-key', '-w'],
        { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
      if (key) return key;
    } catch {
      // Never forward Keychain output or its exception.
    }
  }
  throw new TriageError('No Jev key available. Continue with manual triage.');
}

function* captures(root, dir = root) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) yield* captures(root, path);
    else if (entry.isFile() && /\.(jpe?g|png)$/i.test(entry.name)) yield relative(root, path).split(sep).join('/');
  }
}

function pending(root, out) {
  const scored = new Set();
  let separator = '';
  const stat = lstatSync(out, { throwIfNoEntry: false });
  if (stat) {
    if (!stat.isFile() || stat.nlink !== 1) throw new TriageError('Results must be a regular file without links.');
    const previous = readFileSync(out, 'utf8');
    if (previous && !previous.endsWith('\n')) separator = '\n';
    for (const line of previous.split('\n')) {
      if (!line.trim()) continue;
      const { file, scores } = JSON.parse(line);
      if (typeof file !== 'string' || !scores || Array.isArray(scores) || !Object.keys(scores).length ||
          !Object.values(scores).every(Number.isFinite)) {
        throw new TriageError('Invalid results row. Expected file and numeric scores.');
      }
      scored.add(file);
    }
  }
  return { files: [...captures(root)].filter(file => !scored.has(file)), separator };
}

function estimatePending(root, files, questions) {
  const envelopeBytes = Buffer.byteLength(JSON.stringify({
    model: 'jev-latest', state: { image: 'capture-image' }, questions,
    assets: { 'capture-image': { type: 'image', format: 'png', data_base64: '' } },
  }));
  let rawBytes = 0;
  let payloadBytes = 0;
  for (const file of files) {
    const stat = lstatSync(join(root, file));
    if (!stat.isFile()) throw new TriageError('Expected a regular PNG or JPEG capture.');
    if (stat.size > MAX_IMAGE_BYTES) {
      throw new TriageError(`Image exceeds ${formatBytes(MAX_IMAGE_BYTES)} per-image limit: ${file} (${formatBytes(stat.size)}).`);
    }
    rawBytes += stat.size;
    payloadBytes += envelopeBytes + Math.ceil(stat.size / 3) * 4;
  }
  return { rawBytes, payloadBytes };
}

async function score(path, questions, key) {
  const stat = lstatSync(path);
  if (!stat.isFile()) throw new TriageError('Expected a regular PNG or JPEG capture.');
  if (stat.size > MAX_IMAGE_BYTES) {
    throw new TriageError(`Image exceeds ${formatBytes(MAX_IMAGE_BYTES)} per-image limit: ${basename(path)} (${formatBytes(stat.size)}).`);
  }
  const format = extname(path).toLowerCase() === '.png' ? 'png' : 'jpg';
  const data = readFileSync(path);
  if (data.length > MAX_IMAGE_BYTES) {
    throw new TriageError(`Image exceeds ${formatBytes(MAX_IMAGE_BYTES)} per-image limit: ${basename(path)} (${formatBytes(data.length)}).`);
  }
  const signature = format === 'png' ? [137, 80, 78, 71, 13, 10, 26, 10] : [255, 216, 255];
  if (!signature.every((byte, i) => data[i] === byte)) {
    throw new TriageError('Expected a PNG or JPEG capture.');
  }
  const response = await fetch(ENDPOINT, {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(60000),
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json', 'TypeSafe-Danger-Zone-Images': 'true' },
    body: JSON.stringify({
      model: 'jev-latest', state: { image: 'capture-image' }, questions,
      assets: { 'capture-image': { type: 'image', format, data_base64: data.toString('base64') } },
    }),
  });
  if (!response.ok) throw new TriageError(`Jev request failed (HTTP ${response.status}).`);
  const { answers } = await response.json();
  return Object.fromEntries(Object.entries(questions).map(([name, { type }]) => {
    const answer = answers?.[name];
    if (answer?.type !== type || !Number.isFinite(answer[type])) throw new TriageError('Incomplete Jev scores.');
    return [name, answer[type]];
  }));
}

function readIdFiles(filePaths = []) {
  const ids = [];
  for (const filePath of filePaths) {
    const st = lstatSync(filePath, { throwIfNoEntry: false });
    if (!st || !st.isFile() || st.isSymbolicLink()) {
      throw new TriageError(`Expected a readable regular file for item list: ${filePath}`);
    }
    const content = readFileSync(filePath, 'utf8');
    for (const line of content.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (trimmed) ids.push(trimmed);
    }
  }
  return ids;
}

function readSkipFiles(filePaths = [], defaultReason = '') {
  const entries = [];
  for (const filePath of filePaths) {
    const st = lstatSync(filePath, { throwIfNoEntry: false });
    if (!st || !st.isFile() || st.isSymbolicLink()) {
      throw new TriageError(`Expected a readable regular file for skip list: ${filePath}`);
    }
    const content = readFileSync(filePath, 'utf8');
    for (const line of content.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      const tabIdx = trimmed.indexOf('\t');
      if (tabIdx >= 0) {
        const id = trimmed.slice(0, tabIdx).trim();
        const reason = trimmed.slice(tabIdx + 1).trim();
        if (id) entries.push({ id, reason: reason || defaultReason });
      } else {
        entries.push({ id: trimmed, reason: defaultReason });
      }
    }
  }
  return entries;
}

function runManifestCommand(args) {
  const { values } = parseArgs({
    args,
    options: {
      dir: { type: 'string', multiple: true },
      out: { type: 'string' },
      'include-defaults': { type: 'boolean' },
      exhaustive: { type: 'boolean' },
      partial: { type: 'boolean' },
      reason: { type: 'string' },
      json: { type: 'boolean' },
    },
  });
  if (!values.out) throw new TriageError(usage);
  if (values.partial && values.exhaustive) {
    throw new TriageError('Cannot combine --partial and --exhaustive.');
  }
  const reason = values.reason?.trim() ?? '';
  if (values.partial && !reason) {
    throw new TriageError('--partial requires a non-empty --reason.');
  }
  if (!values.partial && values.reason !== undefined) {
    throw new TriageError('--reason on manifest requires --partial.');
  }
  const dirs = values.dir ?? [];
  const { out, manifest } = createCoverageManifest({
    dirs,
    outPath: values.out,
    includeDefault: dirs.length === 0 || Boolean(values['include-defaults']),
    exhaustive: !values.partial,
    partialReason: values.partial ? reason : null,
  });
  const summary = {
    out,
    schema: manifest.schema,
    mode: manifest.mode,
    exhaustive: manifest.exhaustive,
    partial: !manifest.exhaustive,
    partial_reason: manifest.partial_reason,
    libraries: manifest.libraries.map((l) => ({ label: l.label, kind: l.kind, item_count: l.item_count })),
    counts: {
      total: manifest.items.length,
      checked: 0,
      skipped: manifest.items.length,
      shortlisted: 0,
      opened: 0,
    },
  };
  if (values.json) {
    console.log(JSON.stringify(summary, null, 2));
  } else {
    const modeLabel = manifest.exhaustive ? 'exhaustive=true' : `partial (${manifest.partial_reason})`;
    console.log(
      `Wrote coverage manifest (${manifest.items.length} item(s) across ${manifest.libraries.length} library(ies), ${modeLabel}; 0 checked, 0 shortlisted, 0 opened).`
    );
  }
}

function runRecordCommand(args) {
  const { values } = parseArgs({
    args,
    options: {
      manifest: { type: 'string' },
      check: { type: 'string', multiple: true },
      'check-file': { type: 'string', multiple: true },
      skip: { type: 'string', multiple: true },
      'skip-file': { type: 'string', multiple: true },
      shortlist: { type: 'string', multiple: true },
      'shortlist-file': { type: 'string', multiple: true },
      open: { type: 'string', multiple: true },
      'open-file': { type: 'string', multiple: true },
      exhaustive: { type: 'boolean' },
      partial: { type: 'boolean' },
      reason: { type: 'string' },
      'skip-reason': { type: 'string' },
      json: { type: 'boolean' },
    },
  });
  if (!values.manifest) throw new TriageError(usage);
  if (values.partial && values.exhaustive) {
    throw new TriageError('Cannot combine --partial and --exhaustive.');
  }
  const hasPartialFlag = Boolean(values.partial);
  const hasExhaustiveFlag = Boolean(values.exhaustive);
  const partialReason = values.reason?.trim() ?? '';
  if (hasPartialFlag && !partialReason) {
    throw new TriageError('--partial requires a non-empty --reason.');
  }
  const skipReason = (values['skip-reason'] ?? values.reason)?.trim() ?? '';
  const check = [...(values.check ?? []), ...readIdFiles(values['check-file'] ?? [])];
  const skip = [
    ...(values.skip ?? []).map((id) => ({ id, reason: skipReason })),
    ...readSkipFiles(values['skip-file'] ?? [], skipReason),
  ];
  const shortlist = [...(values.shortlist ?? []), ...readIdFiles(values['shortlist-file'] ?? [])];
  const open = [...(values.open ?? []), ...readIdFiles(values['open-file'] ?? [])];
  if (!check.length && !skip.length && !shortlist.length && !open.length && !hasExhaustiveFlag && !hasPartialFlag) {
    throw new TriageError(usage);
  }
  const { out, manifest, counts } = recordCoverageEntries({
    manifestPath: values.manifest,
    check,
    skip,
    shortlist,
    open,
    exhaustive: hasExhaustiveFlag ? true : hasPartialFlag ? false : undefined,
    partialReason: hasPartialFlag ? partialReason : undefined,
  });
  const summary = {
    out,
    exhaustive: manifest.exhaustive,
    partial: !manifest.exhaustive,
    partial_reason: manifest.partial_reason ?? null,
    counts,
  };
  if (values.json) {
    console.log(JSON.stringify(summary, null, 2));
  } else {
    console.log(
      `Updated manifest: total=${counts.total} checked=${counts.checked} skipped=${counts.skipped} shortlisted=${counts.shortlisted} opened=${counts.opened}.`
    );
  }
}

async function runJevTriage(args) {
  const { values: { dir, questions: source, out: output, send } } = parseArgs({
    args,
    options: {
      dir: { type: 'string' }, questions: { type: 'string' }, out: { type: 'string' }, send: { type: 'boolean' },
    },
  });
  if (!dir || !source || !output) throw new TriageError(usage);
  const questions = JSON.parse(readFileSync(source, 'utf8'));
  if (!questions || Array.isArray(questions) || !Object.keys(questions).length ||
      Object.values(questions).some(q => !['score', 'noul'].includes(q?.type) || !q.instructions)) {
    throw new TriageError(usage);
  }
  const root = realPath(dir);
  const out = resolveOutputPath(output);
  const a = process.platform === 'win32' ? out.toLowerCase() : out;
  const b = process.platform === 'win32' ? root.toLowerCase() : root;
  if (a === b || a.startsWith(b.endsWith(sep) ? b : b + sep) || !/\.jsonl$/i.test(basename(out))) {
    throw new TriageError('Choose a JSONL destination outside the input directory.');
  }
  if (!send) {
    const { files } = pending(root, out);
    const { rawBytes, payloadBytes } = estimatePending(root, files, questions);
    console.log(
      `${files.length} unscored images (${formatBytes(rawBytes)} raw, ~${formatBytes(payloadBytes)} / ${payloadBytes} bytes estimated payload to ${TARGET_HOST}). No files sent or written.`
    );
    return;
  }

  mkdirSync(dirname(out), { recursive: true, mode: 0o700 });
  const lock = out + '.lock';
  const fd = openSync(lock, 'wx', 0o600);
  try {
    const { files, separator } = pending(root, out);
    if (files.length) {
      const key = keyForRequest();
      for (const [index, file] of files.entries()) {
        const scores = await score(join(root, file), questions, key);
        if (index === 0 && existsSync(out)) {
          const timestamp = new Date().toISOString().replaceAll(':', '-');
          copyFileSync(out, `${out}.${timestamp}.bak`, constants.COPYFILE_EXCL);
        }
        const row = JSON.stringify({ file, scores });
        appendFileSync(out, (index === 0 ? separator : '') + row + '\n', { mode: 0o600 });
      }
    }
    console.log(`Appended ${files.length} scores.`);
  } finally {
    closeSync(fd);
    unlinkSync(lock);
  }
}

async function main(argv = process.argv.slice(2)) {
  const cmd = argv[0];
  if (cmd === 'manifest') {
    runManifestCommand(argv.slice(1));
    return;
  }
  if (cmd === 'record') {
    runRecordCommand(argv.slice(1));
    return;
  }
  await runJevTriage(argv);
}

if (isCliEntry(import.meta.url)) {
  if (process.argv.includes('--help') || process.argv.includes('-h')) console.log(usage);
  else {
    try {
      await main();
    } catch (error) {
      // Fetch errors, parser errors and response bodies may contain sensitive values.
      const rawMessage = (error instanceof TriageError || error instanceof CoverageError)
        ? error.message
        : (typeof error?.code === 'string' && error.code.startsWith('ERR_PARSE_ARGS_'))
          ? usage
          : 'Triage failed. Check paths, JSON and connectivity.';
      const envKey = process.env.JEV_API_KEY?.trim();
      console.error(envKey ? rawMessage.replaceAll(envKey, '[REDACTED]') : rawMessage);
      process.exitCode = 2;
    }
  }
}
