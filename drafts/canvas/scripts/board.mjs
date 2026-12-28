// Turn docs/flow.md and .canvas/shots/ into one offline board: .canvas/board.html
import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

const USAGE = 'Usage: node board.mjs [project-folder] [--init] [--lang en|id]';
const MAP = 'docs/flow.md';
const COLUMNS = {
  Screens: ['ID', 'Screen', 'Reached by', 'Route', 'Source', 'Status'],
  Actions: ['Screen', 'Control', 'Handler', 'Request', 'Backend', 'Data', 'After', 'Proof'],
  Findings: ['ID', 'Screens', 'Problem', 'Proposal'],
};
const STATUS = ['planned', 'ready', 'built'];
const PROOF = ['clicked', 'read'];
const IMAGES = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp' };
const ID = /^S\d{2,}(\.[a-z]{1,2})?$/;
const idsIn = (text) => [...new Set(text.match(/\bS\d{2,}(?:\.[a-z]{1,2}\b)?/g) ?? [])];
const cellsOf = (line) => line.trim().replace(/^\|/, '').replace(/(?<!\\)\|$/, '').split(/(?<!\\)\|/).map((cell) => cell.trim().replaceAll('\\|', '|'));

function readTables(text, fail) {
  const rows = { Screens: [], Actions: [], Findings: [] };
  const seen = new Set();
  let section = null;
  let tableRow = 0;
  text.split(/\r?\n/).forEach((line, index) => {
    const at = index + 1;
    const heading = line.match(/^##\s+(.+?)\s*$/);
    if (heading) {
      section = Object.hasOwn(COLUMNS, heading[1]) ? heading[1] : null;
      if (section) seen.add(section);
    }
    if (!section || !line.trim().startsWith('|')) {
      tableRow = 0;
      return;
    }
    const cells = cellsOf(line);
    const want = COLUMNS[section];
    tableRow += 1;
    if (tableRow === 1 && cells.join('|') !== want.join('|')) fail(at, `the ${section} table needs these columns: ${want.join(' | ')}`);
    if (tableRow === 2 && !cells.every((cell) => /^:?-+:?$/.test(cell))) fail(at, `the ${section} table needs a |---| line under its columns`);
    if (tableRow <= 2) return;
    if (cells.length !== want.length) {
      fail(at, `${cells[0] || section} has ${cells.length} cells, expected ${want.length}. Write a | inside a cell as \\|`);
      return;
    }
    rows[section].push({ at, cells });
  });
  for (const name of Object.keys(COLUMNS)) if (!seen.has(name)) fail(1, `the "## ${name}" section is missing`);
  return rows;
}

function parseMap(text) {
  const errors = [];
  const fail = (line, message) => errors.push(`${MAP}:${line}: ${message}`);
  const rows = readTables(text, fail);
  const firstLine = new Map();
  const unique = (id, at) => {
    if (firstLine.has(id)) fail(at, `${id} is already used on line ${firstLine.get(id)}`);
    else firstLine.set(id, at);
  };

  const screens = rows.Screens.map(({ at, cells: [id, name, reached, route, source, status] }) => {
    if (!ID.test(id)) fail(at, `"${id}" is not a screen ID. Use S01, or S01.a for a state`);
    unique(id, at);
    if (!STATUS.includes(status)) fail(at, `${id} has status "${status}". Use ${STATUS.join(', ')}`);
    const entries = [];
    for (const part of reached.split(';').map((item) => item.trim())) {
      const [, from, trigger] = part.match(/^(S\d[\w.]*)\s*(?:>\s*(.*))?$/) ?? [];
      if (from && !ID.test(from)) fail(at, `${id} is reached from "${from}", which is not a screen ID`);
      if (from) entries.push({ from, label: trigger || '' });
      else if (part && part !== '-' && part !== 'unknown') entries.push({ from: null, label: part });
    }
    return { id, at, base: id.split('.')[0], name, entries, route, source, status };
  });
  if (!screens.length) fail(1, 'the map has no screens yet');

  const known = new Set(screens.map((screen) => screen.id));
  const mustExist = (at, owner, id) => known.has(id) || fail(at, `${owner} points to ${id}, which is not in the Screens table`);
  for (const { at, id, base, entries } of screens) {
    for (const { from } of entries) if (from && ID.test(from)) mustExist(at, id, from);
    if (ID.test(id) && !known.has(base)) fail(at, `${id} is a state of ${base}, which is not in the Screens table`);
  }

  const actions = rows.Actions.map(({ at, cells: [screen, control, handler, request, backend, data, after, proof] }) => {
    if (!known.has(screen)) fail(at, `the control "${control}" is on "${screen}", which is not in the Screens table`);
    if (!PROOF.includes(proof)) fail(at, `the control "${control}" has proof "${proof}". Use ${PROOF.join(' or ')}`);
    // Free text can hold a product name such as "Galaxy S24", so an unknown ID only counts where a part starts with it.
    for (const part of after.split(/[,;]/)) {
      const [lead] = idsIn(part);
      if (lead && part.trim().startsWith(lead)) mustExist(at, `the control "${control}"`, lead);
    }
    return { screen, control, handler, request, backend, data, after, to: idsIn(after).filter((id) => known.has(id)), proof };
  });

  const findings = rows.Findings.map(({ at, cells: [id, where, problem, proposal] }) => {
    unique(id, at);
    const ids = idsIn(where);
    for (const screen of ids) mustExist(at, id, screen);
    if (!ids.length) fail(at, `${id} does not name a screen`);
    return { id, screens: ids, problem, proposal };
  });
  const title = text.match(/^#\s+(?:Flow map:\s*)?(.+?)\s*$/m)?.[1] ?? 'App';
  return { errors, title, screens: screens.map(({ at, ...screen }) => screen), actions, findings };
}

// Images hold real app data, so .canvas must be out of Git before anything is written there.
function keepOutOfGit(project) {
  const git = (...args) => spawnSync('git', args, { cwd: project, encoding: 'utf8', env: { ...process.env, LC_ALL: 'C' } });
  for (const name of ['.canvas', '.canvas/shots']) {
    const folder = lstatSync(join(project, name), { throwIfNoEntry: false });
    if (folder && !folder.isDirectory()) throw new Error(`${name} must be a normal folder, not a link or a file`);
  }
  const prefix = git('rev-parse', '--show-prefix');
  if (prefix.error || /not a git repository/i.test(prefix.stderr)) return;
  if (prefix.status !== 0) throw new Error(`Git could not confirm that .canvas/ stays out of the repository:\n${prefix.stderr.trim()}`);
  const ignored = () => git('check-ignore', '-q', '--no-index', '.canvas/shots/S01.png').status === 0;
  if (!ignored()) {
    const file = resolve(project, git('rev-parse', '--git-path', 'info/exclude').stdout.trim());
    const before = existsSync(file) ? readFileSync(file, 'utf8') : '';
    const path = prefix.stdout.replace(/\r?\n$/, '').replace(/[\\*?[\]]/g, '\\$&');
    mkdirSync(dirname(file), { recursive: true });
    appendFileSync(file, `${before && !before.endsWith('\n') ? '\n' : ''}/${path}.canvas/\n`);
    if (!ignored()) {
      writeFileSync(file, before);
      throw new Error('Git would still pick up .canvas/. Remove the rule in .gitignore that brings it back');
    }
  }
  if (git('ls-files', '.canvas').stdout) throw new Error('Files in .canvas/ are already tracked by Git. Untrack them first: git rm -r --cached .canvas');
}

function addImages(project, map, warn) {
  const dir = join(project, '.canvas/shots');
  const files = existsSync(dir) ? readdirSync(dir).filter((name) => !name.startsWith('.')) : [];
  const known = new Set(map.screens.map((screen) => screen.id));
  for (const name of files) if (!known.has(name.replace(/\.[^.]+$/, ''))) warn(`${name} does not belong to a screen in the map`);
  for (const screen of map.screens) {
    const type = Object.keys(IMAGES).find((ext) => files.includes(`${screen.id}.${ext}`));
    const bytes = type && readFileSync(join(dir, `${screen.id}.${type}`));
    screen.image = bytes?.length ? `data:${IMAGES[type]};base64,${bytes.toString('base64')}` : null;
    screen.areas = files.includes(`${screen.id}.json`) ? readAreas(join(dir, `${screen.id}.json`), screen, map, warn) : [];
  }
}

// S01.json: { "Control or trigger": [left, top, width, height] }, all in percent of the image.
function readAreas(file, screen, map, warn) {
  let boxes;
  try {
    boxes = Object.entries(JSON.parse(readFileSync(file, 'utf8')));
  } catch {
    warn(`${screen.id}.json is not valid JSON, so its clickable areas are skipped`);
    return [];
  }
  const own = new Set([screen.id, screen.base]);
  const labels = new Set([
    ...map.actions.filter((action) => own.has(action.screen)).map((action) => action.control),
    ...map.screens.flatMap((target) => target.entries.filter((entry) => own.has(entry.from)).map((entry) => entry.label)),
  ]);
  return boxes.filter(([label, box]) => {
    const fits = Array.isArray(box) && box.length === 4 && box.every((n) => Number.isFinite(n) && n >= 0 && n <= 100) && box[2] > 0 && box[3] > 0 && box[0] + box[2] <= 100.5 && box[1] + box[3] <= 100.5;
    if (!fits) warn(`${screen.id}.json: "${label}" needs four numbers from 0 to 100 that stay inside the image`);
    else if (!labels.has(label)) warn(`${screen.id}.json: "${label}" is not a control or trigger of ${screen.id} in the map`);
    return fits && labels.has(label);
  }).map(([label, box]) => ({ label, box }));
}

function options(args) {
  const picked = { project: '.', lang: 'en', init: false };
  const rest = [...args];
  let folder = false;
  while (rest.length) {
    const arg = rest.shift();
    if (arg === '--init') picked.init = true;
    else if (arg === '--lang') picked.lang = rest.shift();
    else if (!arg.startsWith('-') && !folder) {
      picked.project = arg;
      folder = true;
    } else return null;
  }
  return ['en', 'id'].includes(picked.lang) ? picked : null;
}

function main(args) {
  const picked = options(args);
  if (!picked) {
    console.error(USAGE);
    return 2;
  }
  const project = resolve(picked.project);
  if (!existsSync(project)) throw new Error(`The folder ${project} does not exist`);
  if (picked.init) {
    keepOutOfGit(project);
    mkdirSync(join(project, '.canvas/shots'), { recursive: true });
    console.log('Ready: save images as .canvas/shots/<screen ID>.png');
    return 0;
  }
  if (!existsSync(join(project, MAP))) throw new Error(`${MAP} was not found in ${project}`);
  const { errors, ...map } = parseMap(readFileSync(join(project, MAP), 'utf8'));
  if (errors.length) throw new Error(errors.join('\n'));

  keepOutOfGit(project);
  addImages(project, map, (message) => console.error(`Note: ${message}`));
  const template = readFileSync(new URL('./board.html', import.meta.url), 'utf8');
  const data = JSON.stringify({ ...map, lang: picked.lang }).replaceAll('<', '\\u003c');
  mkdirSync(join(project, '.canvas'), { recursive: true });
  // Replace the board in one step, so a link is never followed and an interruption keeps the old board.
  const draft = join(project, `.canvas/board-${process.pid}.tmp`);
  writeFileSync(draft, template.replace('/*DATA*/null', () => data), { flag: 'wx' });
  renameSync(draft, join(project, '.canvas/board.html'));

  const bare = map.screens.filter((screen) => !screen.image).map((screen) => screen.id);
  const unchecked = map.actions.filter((action) => action.proof !== 'clicked').length;
  console.log(`Board: ${join(project, '.canvas/board.html')}`);
  console.log(`${map.screens.length} screens, ${map.findings.length} findings, ${unchecked} of ${map.actions.length} controls not checked`);
  if (bare.length) console.log(`${bare.length} without an image: ${bare.join(', ')}`);
  return 0;
}

try {
  process.exitCode = main(process.argv.slice(2));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
