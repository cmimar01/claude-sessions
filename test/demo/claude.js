// Stands in for claude in the demo of the terminal UI. It draws a conversation and answers with ready texts, reports to
// the hooks what a real one would, and says everywhere that it is none. The play of the demo tells it what to do by lines
// in a file of its own, as its terminal belongs to the user.
const { execFile } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { clustersOf, cut, widthOf, wrap } = require('../../tui/cells');
const { createKeyReader } = require('../../tui/keys');
const { called, typed } = require('../skill-entries');
const { conversationOf, takesMouse } = require('./conversations');
const { foldersIn, playFile, transcriptFile, writeTranscript } = require('./folders');

const args = process.argv.slice(2);
const argument = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
const folders = foldersIn(process.env.CLAUDE_SESSIONS_DEMO_DIR);
const startedId = argument('--session-id') ?? argument('--resume');
const isFork = args.includes('--fork-session');
const claudeSessionId = isFork ? crypto.randomUUID() : startedId;
const transcript = transcriptFile(folders, claudeSessionId);
if (isFork) fs.copyFileSync(transcriptFile(folders, startedId), transcript);
const { hooks } = JSON.parse(argument('--settings'));

const FRAME_MS = 16;
const SPINNER_MS = 120;
const POLL_MS = 100;
const WORD_MS = 25;
const LEAVE_MS = 2000;
const LOG_LINES = 5000;
const HISTORY_LINES = 200;
const MAX_INPUT_ROWS = 6;
const LABEL = ' DEMO-CLAUDE ';
const spinner = ['·', '✢', '✳', '✶', '✻', '✽', '✻', '✶', '✳', '✢'];
const colors = {
  orange: '38;2;215;119;87', dim: '90', green: '32', red: '31', cyan: '36', bold: '1', code: '38;5;153',
  added: '48;5;22', removed: '48;5;52', found: '30;43', selected: '7', notice: '30;48;2;215;119;87',
};
const answers = ['Ja', 'Ja, für diese Session', 'Nein, etwas anderes tun'];

const help =
  'Ich bin nur eine Attrappe und verstehe nichts. Probier aus: tippen mit @ # { } ^ und Umlauten, Umschalt+Enter für eine ' +
  'neue Zeile, Einfügen, Mausrad zum Zurückblättern, Alt+↑ für frühere Eingaben, Strg+F zum Suchen. ' +
  '«/review ABC-1» steht danach im Skill-Verlauf, «log» schreibt ein langes Protokoll, «freigabe» stellt eine Frage, ' +
  'zweimal Strg+C beendet mich.';

// The transcript begins with the name.
function readName() {
  if (!fs.existsSync(transcript)) return argument('-n') ?? '';
  return JSON.parse(fs.readFileSync(transcript, 'utf8').split('\n')[0]).customTitle;
}

const sessionName = readName();
const hasMouse = takesMouse(sessionName);
const entries = conversationOf(sessionName).map(([kind, text, result]) => ({ kind, text, result }));
let input = '';
// Counted in characters as a reader sees them.
let cursor = 0;
let question = null;
let workingSince = null;
// The number of the answer in progress. What belongs to an older one stops.
let turn = 0;
let scrolledBy = 0;
let search = null;
let leaveUntil = 0;
let allows = false;
let frameTimer = null;
// What the user has marked with the mouse, as { from, to } with the cells of both ends.
let marked = null;
let shownLines = [];
let copiedUntil = 0;

function log(type, fields) {
  const entry = { type, pid: process.pid, at: Date.now(), id: claudeSessionId, ...fields };
  fs.appendFileSync(folders.logFile, `${JSON.stringify(entry)}\n`);
}

const noteInTranscript = (entry) => fs.appendFileSync(transcript, `${JSON.stringify(entry)}\n`);

// One after the other, as they arrive in the order of what has happened.
let reported = Promise.resolve();
function report(name, fields) {
  const { command, args: hookArgs } = hooks[name][0].hooks[0];
  const event = JSON.stringify({ hook_event_name: name, session_id: claudeSessionId, ...fields });
  const run = () =>
    new Promise((resolve) => {
      execFile(command, hookArgs, { windowsHide: true }, resolve).stdin.on('error', () => {}).end(event);
    });
  reported = reported.then(run);
  return reported;
}

function add(kind, text, result) {
  const entry = { kind, text, result };
  entries.push(entry);
  draw();
  return entry;
}

function brokenAt(text, width) {
  const characters = clustersOf(text).map((cluster) => cluster.text);
  const count = Math.ceil(characters.length / width);
  return Array.from({ length: count }, (_, i) => characters.slice(i * width, (i + 1) * width).join(''));
}

// Lines are lists of [text, colour].
function entryLines({ kind, text, result }, width) {
  const styled = (first, rest, style, content) =>
    wrap(content, width - widthOf(first)).map((line, index) => [[index ? rest : first, style.mark], [line, style.text]]);
  if (kind === 'log') return [text];
  if (kind === 'add') return [[['    ', ''], [cut(text, width - 4), colors.added]]];
  if (kind === 'remove') return [[['    ', ''], [cut(text, width - 4), colors.removed]]];
  if (kind === 'plain') return [[['    ', ''], [cut(text, width - 4), colors.code]]];
  if (kind === 'path') {
    return brokenAt(path.join(process.cwd(), text), width - 4).map((part) => [['    ', ''], [part, colors.code]]);
  }
  if (kind === 'user') {
    const lines = text.split('\n').flatMap((line) => (line.trim() ? wrap(line, width - 2) : ['']));
    return [[], ...lines.map((line, index) => [[index ? '  ' : '> ', colors.dim], [line, colors.bold]])];
  }
  if (kind === 'tool') {
    const lines = styled('● ', '  ', { mark: colors.green, text: colors.code }, text);
    return [[], ...lines, ...(result ? [[['  └ ', colors.dim], [cut(result, width - 4), colors.dim]]] : [])];
  }
  return [[], ...styled('● ', '  ', { mark: '', text: '' }, text)];
}

function headLines(width) {
  return [
    [[LABEL, colors.notice], [cut('  Keine echte KI. Alles hier ist erfunden.', width - LABEL.length), colors.orange]],
    [[cut(process.cwd(), width), colors.dim]],
  ];
}

const boxed = (width, runs) => {
  const used = runs.reduce((sum, [text]) => sum + widthOf(text), 0);
  return [['│ ', colors.orange], ...runs, [' '.repeat(Math.max(0, width - 4 - used)), ''], [' │', colors.orange]];
};

function questionLines(width) {
  const { tool, summary, selected } = question;
  const inner = width - 4;
  const title = `─ ${tool} `;
  return [
    [],
    [[`╭${title}${'─'.repeat(Math.max(0, width - 2 - title.length))}╮`, colors.orange]],
    boxed(width, []),
    ...wrap(summary, inner - 2).map((line) => boxed(width, [[`  ${line}`, colors.code]])),
    boxed(width, []),
    boxed(width, [[cut('Darf dieser Befehl laufen? (Demo, es passiert nichts)', inner), '']]),
    ...answers.map((answer, index) => {
      const isSelected = index === selected;
      const text = cut(`${isSelected ? '▸' : ' '} ${index + 1}. ${answer}`, inner);
      return boxed(width, [[text, isSelected ? colors.cyan : '']]);
    }),
    [[`╰${'─'.repeat(width - 2)}╯`, colors.orange]],
  ];
}

// The rows of the input with the place of the cursor.
function inputRows(width) {
  const rows = [''];
  let place = null;
  let used = 0;
  charactersOf(input).forEach((char, index, all) => {
    const charWidth = char === '\n' ? 0 : widthOf(char);
    if (used + charWidth > width) {
      rows.push('');
      used = 0;
    }
    if (index === cursor) place = { x: used, y: rows.length - 1 };
    if (char === '\n') {
      rows.push('');
      used = 0;
    } else {
      rows[rows.length - 1] += char;
      used += charWidth;
    }
    if (index === all.length - 1 && used === width) {
      rows.push('');
      used = 0;
    }
  });
  return { rows, place: place ?? { x: used, y: rows.length - 1 } };
}

const charactersOf = (text) => text.split('\n').flatMap((line, index) => [
  ...(index ? ['\n'] : []),
  ...clustersOf(line).map((cluster) => cluster.text),
]);

function footerText() {
  if (Date.now() < copiedUntil) return 'Demo-Claude hat die Markierung kopiert';
  if (Date.now() < leaveUntil) return 'Nochmals Strg+C beendet Demo-Claude';
  if (search) return search.query === null ? 'Verlauf · / sucht · Esc zurück' : `Suche: ${search.query}▏ · Esc zurück`;
  if (scrolledBy) return `↑ ${scrolledBy} Zeilen zurück · Tippen führt ans Ende`;
  if (question) return '1 bis 3 oder ↑↓ und Enter · Esc lehnt ab';
  return workingSince ? 'Esc unterbricht' : '«hilfe» zeigt, was es zu probieren gibt';
}

// Always in view, whatever has scrolled away.
function footerLine(width) {
  const room = width - LABEL.length;
  const text = cut(footerText(), room - 1);
  return [[text, colors.dim], [' '.repeat(room - widthOf(text)), ''], [LABEL, colors.notice]];
}

// The lines below the conversation, and where the cursor is in there.
function lowerPart(width) {
  if (question) return { lines: questionLines(width), place: null };
  const { rows, place } = inputRows(width - 3);
  const first = Math.max(0, Math.min(place.y - MAX_INPUT_ROWS + 1, rows.length - MAX_INPUT_ROWS));
  const shown = rows.slice(first, first + MAX_INPUT_ROWS);
  const spin = () => {
    const seconds = Math.floor((Date.now() - workingSince) / 1000);
    return [[`${spinner[Math.floor(Date.now() / SPINNER_MS) % spinner.length]} Denke nach… `, colors.orange], [`(${seconds} s)`, colors.dim]];
  };
  const head = [[], ...(workingSince ? [spin(), []] : [])];
  const border = [['─'.repeat(width), colors.dim]];
  const lines = shown.map((row, index) => [[index + first ? '  ' : '> ', ''], [row, '']]);
  return { lines: [...head, border, ...lines, border], place: { x: place.x + 2, y: head.length + 1 + place.y - first } };
}

// The thousands of lines of a log are only wrapped once.
let wrapped = { width: 0, count: 0, lines: [] };
function conversationLines(width) {
  const isLastOpen = workingSince !== null;
  const settled = entries.length - (isLastOpen ? 1 : 0);
  if (wrapped.width !== width || wrapped.count > settled) wrapped = { width, count: 0, lines: headLines(width) };
  while (wrapped.count < settled) wrapped.lines.push(...entryLines(entries[wrapped.count++], width));
  return isLastOpen && entries.length ? [...wrapped.lines, ...entryLines(entries.at(-1), width)] : wrapped.lines;
}

// The parts of a row before, within and behind what is marked.
function markedParts(text, y) {
  const [first, last] = [marked.from, marked.to].sort((a, b) => a.y - b.y || a.x - b.x);
  const from = y > first.y ? 0 : y < first.y ? Infinity : first.x;
  const to = y < last.y ? Infinity : y > last.y ? -1 : last.x;
  const parts = ['', '', ''];
  let x = 0;
  for (const cluster of clustersOf(text)) {
    parts[x + cluster.width <= from ? 0 : x <= to ? 1 : 2] += cluster.text;
    x += cluster.width;
  }
  return parts;
}

function copyMarked() {
  const text = shownLines.map((line, y) => markedParts(line, y)[1].trimEnd()).join('\n').trim();
  if (!text) return;
  process.stdout.write(`\x1b]52;c;${Buffer.from(text).toString('base64')}\x07`);
  copiedUntil = Date.now() + LEAVE_MS;
  setTimeout(draw, LEAVE_MS);
}

function handleMouse({ action, button, x, y }) {
  if (action.startsWith('wheel')) {
    marked = null;
    scrolledBy += action === 'wheel-up' ? 3 : -3;
  } else if (button !== 0) return;
  else if (action === 'down') marked = { from: { x, y }, to: { x, y }, isMoved: false };
  else if (action === 'drag' && marked) marked = { ...marked, to: { x, y }, isMoved: true };
  else if (action === 'up' && marked?.isMoved) copyMarked();
}

const plainText = (line) => line.map(([text]) => text).join('');
const isFound = (line) => Boolean(search?.query) && plainText(line).toLowerCase().includes(search.query.toLowerCase());

function render() {
  frameTimer = null;
  const { columns: cols, rows } = process.stdout;
  // One column on each side stays empty.
  const width = Math.max(20, cols - 2);
  const lower = lowerPart(width);
  const upperRows = Math.max(0, rows - lower.lines.length - 1);
  const lines = conversationLines(width);
  const maxScroll = Math.max(0, lines.length - upperRows);
  if (search?.isNew && search.query) {
    const index = lines.findLastIndex(isFound);
    if (index !== -1) scrolledBy = Math.max(0, lines.length - index - Math.ceil(upperRows / 2));
    search.isNew = false;
  }
  scrolledBy = Math.max(0, Math.min(scrolledBy, maxScroll));
  const end = lines.length - scrolledBy;
  const upper = lines.slice(Math.max(0, end - upperRows), end);
  const all = [...upper, ...lower.lines, ...Array(Math.max(0, upperRows - upper.length)).fill([]), footerLine(width)];
  shownLines = all.slice(0, rows).map((line) => ` ${plainText(line)}`);
  const drawn = all.slice(0, rows).map((line, y) => {
    const isMarked = marked?.isMoved && markedParts(shownLines[y], y)[1];
    if (isMarked) {
      const [before, part, after] = markedParts(shownLines[y], y);
      return `\x1b[${y + 1};1H\x1b[K${before}\x1b[${colors.selected}m${part}\x1b[0m${after}`;
    }
    const runs = isFound(line) && y < upper.length ? [[plainText(line), colors.found]] : line;
    const text = runs.map(([part, color]) => (color ? `\x1b[${color}m${part}\x1b[0m` : part)).join('');
    return `\x1b[${y + 1};1H\x1b[K ${text}`;
  });
  const { place } = lower;
  const cursorAt = place && `\x1b[${Math.min(rows, upper.length + place.y + 1)};${place.x + 2}H\x1b[?25h`;
  process.stdout.write(`\x1b[?2026h\x1b[?25l${drawn.join('')}${cursorAt ?? ''}\x1b[?2026l`);
}

function draw() {
  frameTimer ??= setTimeout(render, FRAME_MS);
}

async function startWork(isPrompt, prompt) {
  turn++;
  workingSince = Date.now();
  question = null;
  draw();
  if (isPrompt) await report('UserPromptSubmit', { prompt });
  else await report('PostToolUse', { tool_name: 'Bash' });
}

async function finish() {
  turn++;
  workingSince = null;
  question = null;
  draw();
  await report('Stop');
}

async function ask({ tool, summary }) {
  turn++;
  workingSince = null;
  question = { tool, summary, selected: 0 };
  draw();
  await report('PermissionRequest', { tool_name: tool, tool_input: { command: summary } });
}

// Word by word, as a real answer.
async function say(text) {
  const mine = turn;
  const entry = add('text', '');
  for (const word of text.split(' ')) {
    if (turn !== mine) return false;
    entry.text += `${word} `;
    draw();
    await delay(WORD_MS);
  }
  return turn === mine;
}

async function writeLog() {
  const mine = turn;
  add('tool', 'Bash(npm run build -- --verbose)', 'Protokoll folgt');
  for (let i = 1; i <= LOG_LINES; i++) {
    const time = ((i * 37) % 900) + 10;
    const isSlow = time > 850;
    add('log', [
      [`    [${String(i).padStart(4)}/${LOG_LINES}] `, colors.dim],
      [isSlow ? 'langsam ' : 'gebaut  ', isSlow ? '33' : colors.green],
      [`src/module-${(i * 7919) % 4096}.ts `, ''],
      [`${time} ms`, colors.dim],
    ]);
    if (i % 25 === 0) await delay(1);
    if (turn !== mine) return false;
  }
  return true;
}

async function answer(prompt) {
  const mine = turn;
  await delay(900);
  if (turn !== mine) return;
  const text = prompt.toLowerCase();
  if (text.includes('freigabe')) {
    if (await say('Dafür brauche ich deine Erlaubnis.')) await ask({ tool: 'Bash', summary: 'npm run aufraeumen -- --alles' });
    return;
  }
  const isWhole = text.includes('log')
    ? (await writeLog()) && (await say(`${LOG_LINES} Module gebaut. Mit dem Mausrad kannst du zurückblättern.`))
    : await say(/hilfe|help/.test(text) ? help : `Angekommen ist: «${prompt.replace(/\s+/g, ' ')}». ${help}`);
  if (isWhole) await finish();
}

function remember(prompt) {
  const file = path.join(folders.homeDir, '.claude', 'history.jsonl');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.appendFileSync(file, `${JSON.stringify({ display: prompt, sessionId: claudeSessionId, pastedContents: {} })}\n`);
}

async function submit() {
  const prompt = input.trim();
  if (!prompt) return;
  if (prompt === '/exit') return leave();
  setInput('');
  add('user', prompt);
  remember(prompt);
  const [, skill, skillArgs] = prompt.match(/^\/(\S+)\s*(.*)$/s) ?? [];
  if (skill) noteInTranscript(typed(new Date().toISOString(), skill, skillArgs));
  await startWork(true, prompt);
  await answer(prompt);
}

async function answerQuestion(index) {
  const { tool, summary } = question;
  if (index === answers.length - 1) {
    add('tool', `${tool}(${summary})`, 'Nicht erlaubt');
    add('text', 'Gut, ich lasse es. Was soll ich stattdessen tun?');
    await finish();
    return;
  }
  allows ||= index === 1;
  await runAllowed({ tool, summary });
}

async function useSkill({ skill, args: skillArgs }) {
  add('tool', `Skill(${skill})`, 'Skill gestartet (Demo)');
  noteInTranscript(called(new Date().toISOString(), skill, skillArgs));
  await report('PostToolUse', { tool_name: 'Skill' });
}

async function runAllowed({ tool, summary }) {
  add('tool', `${tool}(${summary})`, 'läuft… (Demo)');
  await startWork(false);
  const mine = turn;
  await delay(1500);
  if (turn !== mine) return;
  entries.at(-1).result = '12 Tests, alle grün (Demo)';
  await useSkill({ skill: 'entwicklung:ergebnis-pruefen', args: summary });
  if (turn !== mine) return;
  if (await say('Alles grün. Bei leerem Ergebnis bleibt die Seite jetzt stehen und zeigt einen Hinweis.')) await finish();
}

function setInput(text, position = charactersOf(text).length) {
  input = text;
  cursor = position;
}

function insert(text) {
  const characters = charactersOf(input);
  const inserted = text.replace(/\r\n?/g, '\n').replace(/\t/g, '    ');
  const before = characters.slice(0, cursor).join('') + inserted;
  setInput(before + characters.slice(cursor).join(''), charactersOf(before).length);
}

function cutOut(from, to) {
  const characters = charactersOf(input);
  characters.splice(from, to - from);
  setInput(characters.join(''), from);
}

function leave() {
  // The terminal belongs to the UI. It has to be as before for the next claude.
  process.stdout.write('\x1b[?2004l\x1b[?1006l\x1b[?1002l\x1b[?25h\x1b[?1049l', () => process.exit(0));
}

function interrupt() {
  if (!workingSince) return false;
  add('text', 'Unterbrochen. Was soll ich stattdessen tun?');
  void finish();
  return true;
}

function handleEscape() {
  if (search) {
    search = null;
    scrolledBy = 0;
  } else if (question) void answerQuestion(answers.length - 1);
  else if (!interrupt()) setInput('');
}

function handleCtrlC() {
  if (Date.now() < leaveUntil) return leave();
  if (interrupt()) return;
  setInput('');
  leaveUntil = Date.now() + LEAVE_MS;
  setTimeout(draw, LEAVE_MS);
}

const length = () => charactersOf(input).length;
const controlKeys = {
  c: handleCtrlC,
  k: () => cutOut(cursor, length()),
  u: () => cutOut(0, cursor),
  a: () => (cursor = 0),
  e: () => (cursor = length()),
  o: () => (search = search ? null : { query: null }),
  enter: () => insert('\n'),
};
const keys = {
  escape: handleEscape,
  enter: () => void submit(),
  space: () => insert(' '),
  backspace: () => cursor && cutOut(cursor - 1, cursor),
  delete: () => cutOut(cursor, cursor + 1),
  left: () => (cursor = Math.max(0, cursor - 1)),
  right: () => (cursor = Math.min(length(), cursor + 1)),
  home: () => (cursor = 0),
  end: () => (cursor = length()),
  pageup: () => (scrolledBy += Math.floor(process.stdout.rows / 2)),
  pagedown: () => (scrolledBy -= Math.floor(process.stdout.rows / 2)),
};
const questionKeys = {
  escape: handleEscape,
  up: () => (question.selected = Math.max(0, question.selected - 1)),
  down: () => (question.selected = Math.min(answers.length - 1, question.selected + 1)),
  enter: () => void answerQuestion(question.selected),
};

function typeText(text) {
  if (search) {
    if (search.query === null) search.query = text.startsWith('/') ? text.slice(1) : null;
    else search.query += text;
    search.isNew = true;
  } else if (question) {
    const index = Number(text) - 1;
    if (answers[index]) void answerQuestion(index);
  } else {
    scrolledBy = 0;
    insert(text);
  }
}

function handleKey({ name, ctrl, alt }) {
  if (ctrl) controlKeys[name]?.();
  else if (alt && name === 'v') insert('[Image #1]');
  else if (alt) return;
  else if (search && name === 'backspace') search = { query: search.query?.slice(0, -1) ?? null, isNew: true };
  else if (search && name === 'space') typeText(' ');
  else (question ? questionKeys : keys)[name]?.();
}

function handleInput(event) {
  if (event.type === 'text') typeText(event.text);
  else if (event.type === 'paste') typeText(event.text);
  else if (event.type === 'key') handleKey(event);
  else if (event.type === 'mouse') handleMouse(event);
  else return;
  draw();
}

// What the play of the demo wants: { do: 'work' }, { do: 'finish' }, { do: 'ask', tool, summary } or
// { do: 'skill', skill, args }.
async function follow({ do: what, ...details }) {
  if (what === 'work') await startWork(false);
  else if (what === 'skill') await useSkill(details);
  else if (what === 'finish') {
    if (workingSince) add('text', 'Fertig. Die Tests sind grün, du kannst es dir ansehen.');
    await finish();
  } else if (allows) await runAllowed(details);
  else await ask(details);
  log('told', { what });
}

async function followPlay() {
  const file = playFile(folders, claudeSessionId);
  const read = () => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n').slice(0, -1) : []);
  let done = read().length;
  log('start', { args, cwd: process.cwd() });
  for (;;) {
    for (const line of read().slice(done)) {
      done++;
      await follow(JSON.parse(line));
    }
    await delay(POLL_MS);
  }
}

process.stdin.setRawMode(true);
process.stdin.on('data', createKeyReader({ onInput: handleInput }).write);
process.stdin.on('end', () => process.exit(0));
process.stdout.on('resize', draw);
if (!fs.existsSync(transcript)) writeTranscript(folders, { id: claudeSessionId, name: sessionName });
if (hasMouse) process.stdout.write('\x1b[?1049h\x1b[?1002h\x1b[?1006h\x1b[?2004h');
else {
  const history = Array.from({ length: HISTORY_LINES }, (_, i) => ` Früherer Verlauf, Zeile ${i + 1} von ${HISTORY_LINES}\r\n`);
  process.stdout.write(`${history.join('')}${'\r\n'.repeat(process.stdout.rows)}\x1b[?2004h`);
}
setInterval(() => workingSince && draw(), SPINNER_MS);
draw();
if (isFork) void report('SessionStart', { source: 'resume' });
void followPlay();
