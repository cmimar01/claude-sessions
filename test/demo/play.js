// Lets the claudes of the demo do what a real one would: work, finish an answer, ask for a permission.
const fs = require('node:fs');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { until } = require('../claude-setup');
const { playFile } = require('./folders');
const { samples } = require('./samples');

const SIZE = { cols: 80, rows: 24 };
const CYCLE_MS = 90000;

const works = { do: 'work' };
const finishes = { do: 'finish' };
const uses = (skill, args = '') => ({ do: 'skill', skill, args });
const asksFor = (tool, summary) => ({ do: 'ask', tool, summary });

function stepOf({ state, permission }) {
  if (state === 'permission') return asksFor(permission.tool, permission.summary);
  return { busy: works, attention: finishes }[state];
}

function createPlay({ store, sessions }, folders) {
  const { sourceDir, logFile } = folders;
  const idOf = (start) => store.state.sessions.find(({ name }) => name.startsWith(start))?.id;

  function tell(id, step) {
    if (!sessions.isRunning(id)) return;
    fs.appendFileSync(playFile(folders, store.get(id).claudeSessionId), `${JSON.stringify(step)}\n`);
  }

  const log = () => (fs.existsSync(logFile) ? fs.readFileSync(logFile, 'utf8') : '');
  const count = (type) => log().split(`"type":"${type}"`).length - 1;

  async function setUp() {
    const started = samples.flatMap((sample) => (sample.state ? [{ ...sample, id: idOf(sample.name) }] : []));
    await Promise.all(started.map(({ id }) => sessions.attach({ id, ...SIZE })));
    await until(() => count('start') === started.length);
    const told = started.filter(stepOf);
    // The backend knows a finished answer only after some work.
    const isFinished = ({ state }) => state === 'attention';
    told.filter(isFinished).forEach(({ id }) => tell(id, works));
    told.forEach((sample) => tell(sample.id, stepOf(sample)));
    await until(() => count('told') === told.length + told.filter(isFinished).length);
  }

  function changeInstructions(text) {
    fs.writeFileSync(path.join(sourceDir, 'infra', 'CLAUDE.md'), text);
  }

  const cycle = [
    [7000, () => tell(idOf('shop#38'), uses('entwicklung:zuerst-der-test', 'Die Suche nach 4711-0815 findet den Artikel'))],
    [12000, () => tell(idOf('shop#38'), finishes)],
    [24000, () => tell(idOf('ABC-905'), asksFor('Bash', 'npm run db:migrate -- --dry-run'))],
    [55000, () => tell(idOf('ABC-905'), works)],
    [65000, () => tell(idOf('shop#38'), works)],
    [75000, () => tell(idOf('shop#38'), uses('review'))],
  ];

  async function run() {
    // The second time in case that the backend had not yet read the first content.
    setTimeout(changeInstructions, 1500, 'Zuerst planen.\n');
    setTimeout(changeInstructions, 6000, 'Zuerst planen, dann anwenden.\n');
    for (;;) {
      cycle.forEach(([ms, act]) => setTimeout(act, ms));
      await delay(CYCLE_MS);
    }
  }

  return { setUp, run };
}

module.exports = { createPlay };
