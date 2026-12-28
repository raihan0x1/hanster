// Turn docs/flow.md and .canvas/shots/ into one offline board: .canvas/board.html
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

const USAGE = 'Usage: node board.mjs [project-folder] [--init] [--accept S01,S02.a] [--lang en|id]';
const MAP = 'docs/flow.md';
const COLUMNS = {
  Screens: ['ID', 'Screen', 'Reached by', 'Route', 'Source', 'Status'],
  Actions: ['Screen', 'Control', 'Handler', 'Request', 'Backend', 'Data', 'After', 'Proof'],
  Findings: ['ID', 'Screens', 'Problem', 'Proposal'],
  Flows: ['ID', 'Flow', 'Screens', 'Empty', 'Error', 'Approved'],
  Modules: ['ID', 'Module', 'Screens'],
};
const OPTIONAL = ['Flows', 'Modules'];
const STATUS = ['planned', 'ready', 'built'];
const PROOF = ['clicked', 'read', 'planned'];
const GAPS = { in: 'has no way in', out: 'has no way out', empty: 'has no empty state', error: 'has no error state' };
const IMAGES = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp' };
const ID = /^S\d{2,}(\.[a-z]{1,2})?$/;
const idsIn = (text) => [...new Set(text.match(/\bS\d{2,}(?:\.[a-z]{1,2}\b)?/g) ?? [])];
const cellsOf = (line) => line.trim().replace(/^\|/, '').replace(/(?<!\\)\|$/, '').split(/(?<!\\)\|/).map((cell) => cell.trim().replaceAll('\\|', '|'));

function readTables(text, fail) {
  const rows = { Screens: [], Actions: [], Findings: [], Flows: [], Modules: [] };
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
  for (const name of Object.keys(COLUMNS)) if (!seen.has(name) && !OPTIONAL.includes(name)) fail(1, `the "## ${name}" section is missing`);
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
    if (!PROOF.includes(proof)) fail(at, `the control "${control}" has proof "${proof}". Use ${PROOF.join(', ')}`);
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
  const flows = rows.Flows.map((row) => readFlow(row, { screens, actions, unique, mustExist, fail }));
  for (const { id, at, status } of screens) {
    if (status !== 'ready') continue;
    const around = flows.filter((flow) => flow.screens.includes(id));
    const open = around.find((flow) => !flow.approved);
    if (open) fail(at, `${id} is ready, but its flow ${open.id} is not approved by the user`);
    else if (!around.length) fail(at, `${id} is ready, but no approved flow contains it`);
  }
  // A finished screen cannot hold a button that nobody has built yet.
  for (const { at, cells } of rows.Actions) {
    const [id, control] = cells;
    if (cells.at(-1) === 'planned' && screens.find((screen) => screen.id === id)?.status === 'built') fail(at, `${id} is built, but its control "${control}" is still planned`);
  }
  const home = new Map();
  const modules = rows.Modules.map(({ at, cells: [id, name, where] }) => {
    unique(id, at);
    const ids = idsIn(where);
    if (!ids.length) fail(at, `${id} does not name a screen`);
    for (const screen of ids) {
      mustExist(at, id, screen);
      if (screen.includes('.')) fail(at, `${id} lists ${screen}. List whole screens, their states come along`);
      if (home.has(screen)) fail(at, `${screen} is in both ${home.get(screen)} and ${id}`);
      home.set(screen, id);
    }
    return { id, name, screens: ids };
  });
  const homeless = modules.length ? screens.filter((screen) => screen.id === screen.base && !home.has(screen.id)).map((screen) => screen.id) : [];
  const title = text.match(/^#\s+(?:Flow map:\s*)?(.+?)\s*$/m)?.[1] ?? 'App';
  return { errors, title, screens: screens.map(({ at, ...screen }) => screen), actions, findings, flows, modules, homeless };
}

// Empty and Error name a state (S01.a) or a reason (S02 not needed: ...) for every screen in the flow.
function readFlow({ at, cells: [id, name, where, empty, error, approved] }, { screens, actions, unique, mustExist, fail }) {
  unique(id, at);
  const ids = idsIn(where);
  for (const screen of ids) mustExist(at, id, screen);
  const read = (cell) => {
    const found = { states: [], covered: new Set() };
    for (const part of cell.split(';').map((item) => item.trim()).filter((item) => item && item !== '-')) {
      const state = ID.test(part) && part.includes('.') ? part : null;
      const excused = part.match(/^(S\d{2,}) not needed:\s*\S/)?.[1];
      if (!state && !excused) fail(at, `${id} says "${part}". Write a state such as S01.a, or "S01 not needed: reason"`);
      if (state && !ids.includes(state)) fail(at, `${id} uses ${state}, which is missing from its Screens cell`);
      if (state) found.states.push(state);
      found.covered.add(state ? state.split('.')[0] : excused);
    }
    return found;
  };
  const states = { empty: read(empty), error: read(error) };
  const said = !['', '-'].includes(approved);
  if (said && !/^\d{4}-\d{2}-\d{2}\s+\S/.test(approved)) fail(at, `${id} has approval "${approved}". Write the date and the user's own words, or -`);
  const gaps = gapsOf(ids, states, screens, actions);
  if (said) for (const gap of gaps) fail(at, `${id} is approved, but ${gap.screen} ${GAPS[gap.kind]}`);
  return { id, name, screens: ids, approved: said ? approved : null, gaps };
}

function gapsOf(ids, { empty, error }, screens, actions) {
  const gaps = [];
  const inside = screens.filter((screen) => ids.includes(screen.id));
  const reached = new Set(inside.filter((screen) => screen.entries.some((entry) => !ids.includes(entry.from))).map((screen) => screen.id));
  for (let before = -1; before !== reached.size;) {
    before = reached.size;
    for (const screen of inside) if (screen.entries.some((entry) => reached.has(entry.from))) reached.add(screen.id);
  }
  // Landing on an empty or error state is not a way out.
  const counts = (id, target) => target !== id && !empty.states.includes(target) && !error.states.includes(target);
  const leaves = (id) => screens.some((screen) => counts(id, screen.id) && screen.entries.some((entry) => entry.from === id))
    || actions.some((action) => action.screen === id && action.to.some((target) => counts(id, target)));
  const alone = new Set(inside.map((screen) => screen.base)).size === 1;
  for (const { id, base } of inside) {
    if (!reached.has(id)) gaps.push({ screen: id, kind: 'in' });
    // A state normally keeps the buttons of its screen. An error state must offer its own way out.
    // A flow of one screen has nowhere else to go.
    if (!leaves(id) && (error.states.includes(id) || (!alone && !leaves(base)))) gaps.push({ screen: id, kind: 'out' });
  }
  for (const base of new Set(inside.map((screen) => screen.base))) {
    if (!empty.covered.has(base)) gaps.push({ screen: base, kind: 'empty' });
    if (!error.covered.has(base)) gaps.push({ screen: base, kind: 'error' });
  }
  return gaps;
}

// Images hold real app data, so .canvas must be out of Git before anything is written there.
function keepOutOfGit(project) {
  const git = (...args) => spawnSync('git', args, { cwd: project, encoding: 'utf8', env: { ...process.env, LC_ALL: 'C' } });
  for (const name of ['.canvas', '.canvas/shots', '.canvas/plans', '.canvas/new']) {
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

// shots/ holds the look the user agreed to, plans/ what is proposed, new/ how the app looks right now.
function addImages(project, map, warn) {
  const known = new Map(map.screens.map((screen) => [screen.id, screen]));
  for (const [folder, kind] of [['shots', 'now'], ['plans', 'plan'], ['new', 'fresh']]) {
    const dir = join(project, '.canvas', folder);
    const files = existsSync(dir) ? readdirSync(dir).filter((name) => /\.(png|jpe?g|webp|json)$/.test(name)) : [];
    for (const name of files) {
      const screen = known.get(name.replace(/\.[^.]+$/, ''));
      if (!screen) warn(`${folder}/${name} does not belong to a screen in the map`);
      else if (kind === 'plan' && screen.status === 'built') warn(`${folder}/${name} is not shown, because ${screen.id} is already built`);
      else if (kind === 'fresh' && screen.status !== 'built') warn(`${folder}/${name} is not compared, because ${screen.id} is ${screen.status}`);
    }
    for (const screen of map.screens) {
      const type = Object.keys(IMAGES).find((ext) => files.includes(`${screen.id}.${ext}`));
      const bytes = type && !(kind === 'plan' && screen.status === 'built') && !(kind === 'fresh' && screen.status !== 'built') && readFileSync(join(dir, `${screen.id}.${type}`));
      screen[kind] = bytes?.length ? { src: `data:${IMAGES[type]};base64,${bytes.toString('base64')}` } : null;
      const areas = files.includes(`${screen.id}.json`) ? readAreas(join(dir, `${screen.id}.json`), screen, map, warn) : [];
      if (screen[kind]) screen[kind].areas = areas;
    }
  }
  const same = [];
  for (const screen of map.screens) {
    if (!screen.fresh) continue;
    if (!screen.now) warn(`${screen.id} has no agreed photo to compare with. When it looks right, run --accept ${screen.id}`);
    else if (screen.fresh.src === screen.now.src) same.push(screen.id);
    if (!screen.now || screen.fresh.src === screen.now.src) screen.fresh = null;
    // An answer belongs to this one difference, not to the next one on the same screen.
    else screen.fresh.stamp = createHash('sha256').update(screen.now.src).update(screen.fresh.src).digest('hex').slice(0, 12);
  }
  return same;
}

// The user agreed to how these screens look in the app now, so that becomes the agreed look.
function accept(project, wanted, map) {
  const files = (folder) => {
    const dir = join(project, '.canvas', folder);
    return existsSync(dir) ? readdirSync(dir) : [];
  };
  const imagesOf = (folder, id) => files(folder).filter((name) => Object.keys(IMAGES).some((ext) => name === `${id}.${ext}`));
  for (const id of wanted) {
    const screen = map.screens.find((item) => item.id === id);
    if (!screen) throw new Error(`${id} is not in the map`);
    if (screen.status !== 'built') throw new Error(`${id} is ${screen.status}. Only a built screen can be accepted`);
    if (imagesOf('new', id).length !== 1) throw new Error(`Save one photo of the running app as .canvas/new/${id}.png first`);
  }
  mkdirSync(join(project, '.canvas/shots'), { recursive: true });
  for (const id of wanted) {
    const [image] = imagesOf('new', id);
    for (const folder of ['shots', 'plans']) for (const name of [...imagesOf(folder, id), `${id}.json`]) rmSync(join(project, '.canvas', folder, name), { force: true });
    for (const name of [image, `${id}.json`]) if (files('new').includes(name)) renameSync(join(project, '.canvas/new', name), join(project, '.canvas/shots', name));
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
    const fits = Array.isArray(box) && box.length === 4 && box.every((n) => Number.isFinite(n) && n >= 0 && n <= 100) && box[0] < 100 && box[1] < 100 && box[2] > 0 && box[3] > 0 && box[0] + box[2] <= 100.5 && box[1] + box[3] <= 100.5;
    if (!fits) warn(`${screen.id}.json: "${label}" needs four numbers from 0 to 100 that stay inside the image`);
    else if (!labels.has(label)) warn(`${screen.id}.json: "${label}" is not a control or trigger of ${screen.id} in the map`);
    return fits && labels.has(label);
  }).map(([label, box]) => ({ label, box }));
}

function options(args) {
  const picked = { project: '.', lang: 'en', init: false, accept: null };
  const rest = [...args];
  let folder = false;
  while (rest.length) {
    const arg = rest.shift();
    if (arg === '--init') picked.init = true;
    else if (arg === '--accept') {
      picked.accept = [...new Set((rest.shift() ?? '').split(','))];
      if (!picked.accept.every((id) => ID.test(id))) return null;
    } else if (arg === '--lang') picked.lang = rest.shift();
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
    for (const folder of ['shots', 'plans', 'new']) mkdirSync(join(project, '.canvas', folder), { recursive: true });
    console.log('Ready: save images as .canvas/shots/<screen ID>.png, drawings of planned screens in .canvas/plans/, and photos to compare in .canvas/new/');
    return 0;
  }
  if (!existsSync(join(project, MAP))) throw new Error(`${MAP} was not found in ${project}`);
  const { errors, homeless, ...map } = parseMap(readFileSync(join(project, MAP), 'utf8'));
  if (errors.length) throw new Error(errors.join('\n'));

  keepOutOfGit(project);
  if (picked.accept) accept(project, picked.accept, map);
  const warn = (message) => console.error(`Note: ${message}`);
  if (homeless.length) warn(`not in any module: ${homeless.join(', ')}`);
  const same = addImages(project, map, warn);
  const template = readFileSync(new URL('./board.html', import.meta.url), 'utf8');
  const data = JSON.stringify({ ...map, lang: picked.lang }).replaceAll('<', '\\u003c');
  mkdirSync(join(project, '.canvas'), { recursive: true });
  // Replace the board in one step, so a link is never followed and an interruption keeps the old board.
  const draft = join(project, `.canvas/board-${process.pid}.tmp`);
  writeFileSync(draft, template.replace('/*DATA*/null', () => data), { flag: 'wx' });
  renameSync(draft, join(project, '.canvas/board.html'));

  const bare = map.screens.filter((screen) => !screen.now && !screen.plan).map((screen) => screen.id);
  const unchecked = map.actions.filter((action) => action.proof === 'read').length;
  console.log(`Board: ${join(project, '.canvas/board.html')}`);
  console.log(`${map.screens.length} screens, ${map.findings.length} findings, ${unchecked} of ${map.actions.length} controls not checked`);
  for (const { id, name, approved, gaps } of map.flows) {
    const state = gaps.length ? `not complete: ${gaps.map((gap) => `${gap.screen} ${GAPS[gap.kind]}`).join(', ')}` : approved ? `approved ${approved}` : 'complete, waiting for approval';
    console.log(`Flow ${id} ${name}: ${state}`);
  }
  const changed = map.screens.filter((screen) => screen.fresh).map((screen) => screen.id);
  if (changed.length) console.log(`Different from the agreed look: ${changed.join(', ')}. Ask the user about each one`);
  if (same.length) console.log(`Same as the agreed look: ${same.join(', ')}`);
  const todo = map.screens.filter((screen) => screen.status === 'ready').map((screen) => screen.id);
  if (todo.length) console.log(`Ready to build: ${todo.join(', ')}`);
  if (bare.length) console.log(`${bare.length} without an image: ${bare.join(', ')}`);
  return 0;
}

try {
  process.exitCode = main(process.argv.slice(2));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
