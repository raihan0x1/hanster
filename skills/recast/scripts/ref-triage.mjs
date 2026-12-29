#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import {
  appendFileSync, closeSync, constants, copyFileSync, existsSync, lstatSync, mkdirSync,
  openSync, readdirSync, readFileSync, realpathSync, unlinkSync,
} from 'node:fs';
import { basename, dirname, extname, join, relative, resolve, sep } from 'node:path';
import { parseArgs } from 'node:util';

const TARGET_HOST = 'api.typesafe.ai';
const ENDPOINT = `https://${TARGET_HOST}/v1/systemone`;
const MAX_IMAGE_BYTES = 10 * 1024 * 1024; // 10 MB per image capture

const usage = `node ref-triage.mjs --dir DIR --questions QUESTIONS.json --out RESULTS.jsonl [--send]
Preview pending PNG/JPEG captures recursively, skipping symlinks (max 10 MB per image).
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

async function main() {
  const { values: { dir, questions: source, out: output, send } } = parseArgs({ options: {
    dir: { type: 'string' }, questions: { type: 'string' }, out: { type: 'string' }, send: { type: 'boolean' },
  } });
  if (!dir || !source || !output) throw new TriageError(usage);
  const questions = JSON.parse(readFileSync(source, 'utf8'));
  if (!questions || Array.isArray(questions) || !Object.keys(questions).length ||
      Object.values(questions).some(q => !['score', 'noul'].includes(q?.type) || !q.instructions)) {
    throw new TriageError(usage);
  }
  const root = realpathSync(dir);
  // Resolve even a missing output directory through its nearest existing parent before writing.
  let parent = resolve(dirname(output));
  while (!existsSync(parent)) parent = dirname(parent);
  const out = resolve(realpathSync(parent), relative(parent, resolve(output)));
  if (out === root || out.startsWith(root.endsWith(sep) ? root : root + sep) || !/\.jsonl$/i.test(basename(out))) {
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

if (process.argv.includes('--help') || process.argv.includes('-h')) console.log(usage);
else {
  try {
    await main();
  } catch (error) {
    // Fetch errors, parser errors and response bodies may contain sensitive values.
    const rawMessage = error instanceof TriageError ? error.message : 'Triage failed. Check paths, JSON and connectivity.';
    const envKey = process.env.JEV_API_KEY?.trim();
    console.error(envKey ? rawMessage.replaceAll(envKey, '[REDACTED]') : rawMessage);
    process.exitCode = 2;
  }
}
