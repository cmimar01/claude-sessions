// Lets the fake claudes of the demo do what a real one would: work, finish an answer, ask for a permission.
const fs = require('node:fs');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { until } = require('../claude-setup');
const { samples } = require('./samples');

const SIZE = { cols: 80, rows: 24 };
const CYCLE_MS = 90000;

const works = { hook_event_name: 'PostToolUse' };
const finishes = { hook_event_name: 'Stop' };
const asksFor = (tool, command) => ({ hook_event_name: 'PermissionRequest', tool_name: tool, tool_input: { command } });

function eventsTo({ state, permission }) {
  if (state === 'permission') return [works, asksFor(permission.tool, permission.summary)];
  if (state === 'busy') return [works];
  return state === 'attention' ? [works, finishes] : [];
}

function createPlay({ store, sessions }, { sourceDir, logFile }) {
  const idOf = (start) => store.state.sessions.find(({ name }) => name.startsWith(start))?.id;

  // One line each, as the fake claude reads them.
  function tell(id, events) {
    if (!sessions.isRunning(id)) return;
    events.forEach((event) => sessions.write({ id, data: `hook ${JSON.stringify(event)}\r` }));
  }

  const log = () => (fs.existsSync(logFile) ? fs.readFileSync(logFile, 'utf8') : '');
  const hookCount = () => log().split('"type":"hook"').length - 1;

  // The ids are those of the claude sessions too, so they are among the arguments in the log.
  async function setUp() {
    const started = samples.flatMap((sample) => (sample.state ? [{ ...sample, id: idOf(sample.name) }] : []));
    await Promise.all(started.map(({ id }) => sessions.attach({ id, ...SIZE })));
    await until(() => started.every(({ id }) => log().includes(id)));
    started.forEach((sample) => tell(sample.id, eventsTo(sample)));
    await until(() => hookCount() === started.flatMap(eventsTo).length);
  }

  function changeInstructions(text) {
    fs.writeFileSync(path.join(sourceDir, 'infra', 'CLAUDE.md'), text);
  }

  const cycle = [
    [12000, () => tell(idOf('shop#38'), [finishes])],
    [24000, () => tell(idOf('ABC-905'), [asksFor('Bash', 'npm run db:migrate -- --dry-run')])],
    [55000, () => tell(idOf('ABC-905'), [works])],
    [65000, () => tell(idOf('shop#38'), [works])],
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
