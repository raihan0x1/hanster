// node tests/private-data.mjs <directory> scans tracked files or every file in an extracted archive.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstatSync, readdirSync, readFileSync, readlinkSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

function loadRules(env) {
  const file = join(env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'hanster', 'private-data.json');
  const sources = [];
  if (lstatSync(file, { throwIfNoEntry: false })) sources.push(readFileSync(file, 'utf8'));
  if (env.HANSTER_PRIVATE_DATA) sources.push(env.HANSTER_PRIVATE_DATA);

  const hashes = new Set();
  const terms = new Set();
  for (const source of sources) {
    const config = JSON.parse(source);
    if (Object.keys(config).length !== 2 || !Array.isArray(config.terms) || !Array.isArray(config.sha256)) throw new Error();
    for (const term of config.terms) {
      if (typeof term !== 'string' || !term.trim()) throw new Error();
      terms.add(term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    }
    for (const hash of config.sha256) {
      if (typeof hash !== 'string' || !/^[a-f0-9]{64}$/.test(hash)) throw new Error();
      hashes.add(hash);
    }
  }
  return { hashes, terms: terms.size ? new RegExp([...terms].join('|'), 'giu') : null };
}

function* snapshotFiles(root, prefix = '') {
  for (const entry of readdirSync(join(root, prefix), { withFileTypes: true })) {
    const name = prefix + entry.name;
    if (entry.isDirectory()) yield* snapshotFiles(root, name + '/');
    else yield name;
  }
}

function files(root) {
  if (!lstatSync(join(root, '.git'), { throwIfNoEntry: false })) return snapshotFiles(root);
  return execFileSync('git', ['ls-files', '-z', '--cached', '--deduplicate'], {
    cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024,
  }).split('\0').filter(Boolean);
}

function readEntry(root, name) {
  // A tracked directory may have been replaced by a link in the working tree.
  let path = root;
  const parts = name.split('/');
  for (const part of parts.slice(0, -1)) {
    path = join(path, part);
    if (!lstatSync(path).isDirectory()) throw new Error();
  }
  path = join(path, parts.at(-1));
  const stat = lstatSync(path);
  if (stat.isSymbolicLink()) return readlinkSync(path, { encoding: 'buffer' });
  if (!stat.isFile()) throw new Error();
  return readFileSync(path);
}

function* matches(text, { terms, hashes }) {
  const homes = /[/\\](users|home)[/\\]+([\p{L}\p{N}_.-][\p{L}\p{N}\p{M}_.@+-]*(?: [\p{L}\p{N}_.-]+(?=[/\\]))?)/giu;
  for (const match of text.matchAll(homes)) {
    const [, base, account] = match;
    if (/^(?:user|dev|alice|username|your-username|\.{1,3})$/i.test(account)) continue;
    if (/^home$/i.test(base) ? account === 'workspace' : /^(?:shared|public|default|default user|all users)$/i.test(account)) continue;
    yield [match.index, 'home path'];
  }
  if (terms) for (const m of text.matchAll(terms)) yield [m.index, 'private term'];
  if (hashes.size) {
    for (const m of text.matchAll(/(?=([a-f0-9]{64}))/gi)) {
      if (hashes.has(m[1].toLowerCase())) yield [m.index, 'private hash'];
    }
  }
}

export function scanPrivateData(root, env = process.env) {
  let rules;
  try {
    rules = loadRules(env);
  } catch {
    return ['Invalid or unreadable private-data configuration'];
  }
  const errors = new Set();
  try {
    let id = 0;
    for (const name of files(root)) {
      id++;
      const sensitive = [...matches('/' + name, rules)];
      const label = sensitive.length || /[\x00-\x1f\x7f]/.test(name) ? `[redacted file ${id}]` : name;
      for (const [, category] of sensitive) errors.add(`${label}:1: filename contains ${category}`);
      let bytes;
      try {
        bytes = readEntry(root, name);
      } catch {
        errors.add(`${label}:1: cannot safely read file`);
        continue;
      }
      if (rules.hashes.has(createHash('sha256').update(bytes).digest('hex'))) {
        errors.add(`${label}:1: private file hash`);
      }
      const text = bytes.toString('utf8');
      // Each category yields offsets in order. Avoid rescanning long prefixes for repeated hits.
      let offset = 0;
      let line = 1;
      for (const [index, category] of matches(text, rules)) {
        if (index < offset) {
          offset = 0;
          line = 1;
        }
        line += text.slice(offset, index).split('\n').length - 1;
        offset = index;
        errors.add(`${label}:${line}: ${category}`);
      }
    }
  } catch {
    errors.add('Private-data scan failed');
  }
  return [...errors];
}

if (process.argv[1] && resolve(process.argv[1]) === import.meta.filename) {
  const errors = scanPrivateData(resolve(process.argv[2] || '.'));
  for (const error of errors) console.error(error);
  if (errors.length) process.exitCode = 1;
}
