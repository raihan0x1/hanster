// node tests/private-data.mjs <directory> scans tracked files (working tree, index, and HEAD) or every file in an extracted archive.
// Optional rules merge from:
//   - Local config: ${XDG_CONFIG_HOME:-~/.config}/hanster/private-data.json
//   - Env / CI secrets: HANSTER_PRIVATE_DATA, HANSTER_PRIVATE_DATA_2, HANSTER_PRIVATE_DATA_3, HANSTER_PRIVATE_DATA_4
// Each source is JSON with exact shape: { "terms": ["literal-term"], "sha256": ["<64-char lowercase hex>"] }
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstatSync, readdirSync, readFileSync, readlinkSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

const ENV_SOURCES = [
  'HANSTER_PRIVATE_DATA',
  'HANSTER_PRIVATE_DATA_2',
  'HANSTER_PRIVATE_DATA_3',
  'HANSTER_PRIVATE_DATA_4',
];

function loadRules(env) {
  const file = join(env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'hanster', 'private-data.json');
  const sources = [];
  if (lstatSync(file, { throwIfNoEntry: false })) sources.push(readFileSync(file, 'utf8'));
  for (const key of ENV_SOURCES) {
    if (env[key]) sources.push(env[key]);
  }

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

function gitHeadTree(root) {
  try {
    return execFileSync('git', ['ls-tree', '-r', '-z', '--full-tree', 'HEAD'], {
      cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024,
    });
  } catch {
    // Unborn HEAD (no commits yet) has no tree; fail closed if HEAD exists or git itself failed.
    const head = execFileSync('git', ['symbolic-ref', '-q', 'HEAD'], {
      cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
    if (!head) throw new Error();
    let hasCommit = true;
    try {
      execFileSync('git', ['rev-parse', '--verify', '-q', 'HEAD^{commit}'], {
        cwd: root, stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch {
      hasCommit = false;
    }
    if (hasCommit) throw new Error();
    return '';
  }
}

function gitTrackedEntries(root) {
  const indexRaw = execFileSync('git', ['ls-files', '-z', '--stage'], {
    cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024,
  });
  const headRaw = gitHeadTree(root);

  const entries = new Map();
  const ensure = (name) => {
    let rec = entries.get(name);
    if (!rec) {
      rec = { inIndexFile: false, indexOids: new Set(), headOid: null };
      entries.set(name, rec);
    }
    return rec;
  };

  for (const line of indexRaw.split('\0')) {
    if (!line) continue;
    const tab = line.indexOf('\t');
    if (tab < 0) throw new Error();
    const [mode, oid] = line.slice(0, tab).split(' ');
    const name = line.slice(tab + 1);
    const rec = ensure(name);
    if (mode !== '160000') {
      rec.inIndexFile = true;
      rec.indexOids.add(oid);
    }
  }

  for (const line of headRaw.split('\0')) {
    if (!line) continue;
    const tab = line.indexOf('\t');
    if (tab < 0) throw new Error();
    const [mode, type, oid] = line.slice(0, tab).split(' ');
    const name = line.slice(tab + 1);
    const rec = ensure(name);
    if (mode !== '160000' && type === 'blob') rec.headOid = oid;
  }

  return [...entries.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
}

function gitBlobOid(bytes, oidLength) {
  const alg = oidLength === 64 ? 'sha256' : 'sha1';
  return createHash(alg).update(`blob ${bytes.length}\0`).update(bytes).digest('hex');
}

function readGitBlobs(root, oids) {
  const blobs = new Map();
  const chunkSize = 256;
  for (let i = 0; i < oids.length; i += chunkSize) {
    const chunk = oids.slice(i, i + chunkSize);
    const out = execFileSync('git', ['cat-file', '--batch'], {
      cwd: root,
      input: `${chunk.join('\n')}\n`,
      stdio: ['pipe', 'pipe', 'pipe'],
      maxBuffer: 256 * 1024 * 1024,
    });
    let pos = 0;
    for (const expectedOid of chunk) {
      const nl = out.indexOf(0x0a, pos);
      if (nl < 0) throw new Error();
      const parts = out.subarray(pos, nl).toString('utf8').trim().split(' ');
      if (parts.length !== 3 || parts[1] !== 'blob') throw new Error();
      const size = Number(parts[2]);
      if (!Number.isSafeInteger(size) || size < 0) throw new Error();
      const start = nl + 1;
      const end = start + size;
      if (end >= out.length || out[end] !== 0x0a) throw new Error();
      blobs.set(expectedOid, out.subarray(start, end));
      pos = end + 1;
    }
    if (pos !== out.length) throw new Error();
  }
  return blobs;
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

function scanBytes(bytes, label, rules, errors, source = '', wtHits = null) {
  const suffix = source ? ` (${source})` : '';
  const record = (base) => {
    if (!source) {
      wtHits?.add(base);
      errors.add(base);
    } else if (!wtHits?.has(base)) {
      errors.add(`${base}${suffix}`);
    }
  };
  if (rules.hashes.has(createHash('sha256').update(bytes).digest('hex'))) {
    record(`${label}:1: private file hash`);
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
    record(`${label}:${line}: ${category}`);
  }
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

export function scanPrivateData(root, env = process.env) {
  let rules;
  try {
    rules = loadRules(env);
  } catch {
    return ['Invalid or unreadable private-data configuration'];
  }
  const errors = new Set();
  try {
    const isGit = Boolean(lstatSync(join(root, '.git'), { throwIfNoEntry: false }));
    if (!isGit) {
      let id = 0;
      for (const name of snapshotFiles(root)) {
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
        scanBytes(bytes, label, rules, errors);
      }
      return [...errors];
    }

    const pendingBlobs = [];
    const neededOids = new Set();
    let id = 0;
    for (const [name, rec] of gitTrackedEntries(root)) {
      id++;
      const sensitive = [...matches('/' + name, rules)];
      const label = sensitive.length || /[\x00-\x1f\x7f]/.test(name) ? `[redacted file ${id}]` : name;
      for (const [, category] of sensitive) errors.add(`${label}:1: filename contains ${category}`);

      const wtHits = new Set();
      let wtBytes = null;
      if (rec.inIndexFile) {
        try {
          wtBytes = readEntry(root, name);
          scanBytes(wtBytes, label, rules, errors, '', wtHits);
        } catch (err) {
          const hasGitContent = rec.indexOids.size > 0 || Boolean(rec.headOid);
          if (!(err?.code === 'ENOENT' && hasGitContent)) {
            errors.add(`${label}:1: cannot safely read file`);
          }
        }
      }

      let wtOid40 = null;
      let wtOid64 = null;
      const matchesWt = (oid) => {
        if (!wtBytes) return false;
        if (oid.length === 64) {
          if (!wtOid64) wtOid64 = gitBlobOid(wtBytes, 64);
          return wtOid64 === oid;
        }
        if (!wtOid40) wtOid40 = gitBlobOid(wtBytes, 40);
        return wtOid40 === oid;
      };

      const oidSources = new Map();
      const addOid = (oid, source) => {
        if (!oid || matchesWt(oid)) return;
        let sources = oidSources.get(oid);
        if (!sources) {
          sources = new Set();
          oidSources.set(oid, sources);
        }
        sources.add(source);
        neededOids.add(oid);
      };
      for (const oid of rec.indexOids) addOid(oid, 'index');
      if (rec.headOid) addOid(rec.headOid, 'HEAD');
      if (oidSources.size) pendingBlobs.push({ label, oidSources, wtHits });
    }

    if (neededOids.size) {
      const blobs = readGitBlobs(root, [...neededOids]);
      for (const { label, oidSources, wtHits } of pendingBlobs) {
        for (const [oid, sources] of oidSources) {
          scanBytes(blobs.get(oid), label, rules, errors, [...sources].join('/'), wtHits);
        }
      }
    }
  } catch {
    errors.add('Private-data scan failed');
  }
  return [...errors];
}

if (process.argv[1] && realPath(process.argv[1]) === realPath(import.meta.filename)) {
  const errors = scanPrivateData(resolve(process.argv[2] || '.'));
  for (const error of errors) console.error(error);
  if (errors.length) process.exitCode = 1;
}
