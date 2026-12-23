// Stands in for claude. Appends what happens to it to the file in FAKE_CLAUDE_LOG, one JSON object per line, because
// a pseudo console wraps long output. Lines typed into it: "exit <code>", "hook <event as JSON>",
// "print <output as JSON>", "count <number>" and "flood". After "keys" it only logs and repeats what arrives.
// With FAKE_CLAUDE_TOOLS it answers the commands around versions and updates. That file holds { cli, plugins },
// { marketplaces }, the versions after an update as { newCli, newPlugins }, the commands that fail as { failing } and the
// plugins that their marketplace no longer lists as { orphaned }.
// "update" only ends once the file named in { updateWaitsFor } exists.
const { execFileSync } = require('child_process');
const fs = require('fs');
const { setTimeout: delay } = require('timers/promises');

const args = process.argv.slice(2);
const { FAKE_CLAUDE_LOG, FAKE_CLAUDE_TITLE, FAKE_CLAUDE_IGNORES_HANGUP } = process.env;
const { FAKE_CLAUDE_TOOLS } = process.env;
const { CLAUDE_CODE_CHILD_SESSION, CLAUDE_CODE_NO_FLICKER } = process.env;

function log(type, fields) {
  fs.appendFileSync(FAKE_CLAUDE_LOG, `${JSON.stringify({ type, pid: process.pid, at: Date.now(), ...fields })}\n`);
}

function size() {
  return { cols: process.stdout.columns, rows: process.stdout.rows };
}

function runHook(event) {
  const settings = JSON.parse(args[args.indexOf('--settings') + 1]);
  const { command, args: hookArgs } = settings.hooks[event.hook_event_name][0].hooks[0];
  return execFileSync(command, hookArgs, { input: JSON.stringify(event), encoding: 'utf8', windowsHide: true });
}

// Goes on writing for a while although the terminal has been closed.
function flood() {
  process.on('SIGHUP', () => {});
  setInterval(() => process.stdout.write(`flut-${process.pid} `), 1);
  setTimeout(() => process.exit(0), 700);
}

// Numbered lines without a pause.
function count(from, to) {
  const lines = Array.from({ length: Math.min(50, to - from) }, (_, i) => `\x1b[3${i % 8}mZeile ${from + i}\x1b[0m\r\n`);
  process.stdout.write(lines.join(''), () => {
    if (from + lines.length < to) count(from + lines.length, to);
    else process.stdout.write('gezählt');
  });
}

let repeatsKeys = false;

function handleLine(line) {
  log('input', { line });
  const [command, rest] = [line.split(' ')[0], line.slice(line.indexOf(' ') + 1)];
  if (command === 'exit') process.exit(Number(rest));
  if (command === 'flood') flood();
  if (command === 'print') process.stdout.write(JSON.parse(rest));
  if (command === 'keys') repeatsKeys = true;
  if (command === 'count') count(0, Number(rest));
  if (command === 'hook') log('hook', { answer: runHook(JSON.parse(rest)) });
}

function answerTitle() {
  log('title', { args, cwd: process.cwd(), childSession: CLAUDE_CODE_CHILD_SESSION });
  if (FAKE_CLAUDE_TITLE === 'hang') {
    setInterval(() => {}, 1000);
  } else if (FAKE_CLAUDE_TITLE === 'fail') {
    console.error('kein Zugriff');
    process.exitCode = 1;
  } else {
    console.log(JSON.stringify({ structured_output: { title: FAKE_CLAUDE_TITLE } }));
  }
}

function runInteractive() {
  if (FAKE_CLAUDE_IGNORES_HANGUP) process.on('SIGHUP', () => {});
  let typed = '';
  process.stdin.setRawMode(true);
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (data) => {
    if (repeatsKeys) {
      log('keys', { data });
      process.stdout.write(data.replace(/[\0-\x1f\x7f]/g, ''));
      return;
    }
    typed += data;
    // Until raw mode is on, Linux turns the return into a line feed.
    const lines = typed.split(/[\r\n]/);
    typed = lines.pop();
    lines.forEach(handleLine);
  });
  process.stdout.on('resize', () => log('resize', size()));
  log('start', {
    args,
    cwd: process.cwd(),
    childSession: CLAUDE_CODE_CHILD_SESSION,
    noFlicker: CLAUDE_CODE_NO_FLICKER,
    ...size(),
  });
  process.stdout.write('fake claude bereit\r\n');
}

async function answerToolCommand() {
  const command = args.join(' ');
  const tools = JSON.parse(fs.readFileSync(FAKE_CLAUDE_TOOLS, 'utf8'));
  log('command', { command, cwd: process.cwd(), childSession: CLAUDE_CODE_CHILD_SESSION });
  if (tools.failing?.includes(command)) {
    console.error(`${command} geht nicht`);
    process.exitCode = 1;
    return;
  }
  const update = (changes) => fs.writeFileSync(FAKE_CLAUDE_TOOLS, JSON.stringify({ ...tools, ...changes }));
  if (command === '--version') console.log(`${tools.cli} (Claude Code)`);
  if (command === 'plugin list --json') {
    const errorDetails = (id) => (tools.orphaned?.includes(id) ? [{ type: 'plugin-not-found' }] : []);
    const plugins = Object.entries(tools.plugins).map(([id, version]) => ({
      id,
      version,
      scope: 'user',
      errorDetails: errorDetails(id),
    }));
    console.log(JSON.stringify(plugins));
  }
  if (command === 'plugin marketplace list --json') console.log(JSON.stringify(tools.marketplaces.map((name) => ({ name }))));
  if (command === 'update') {
    while (tools.updateWaitsFor && !fs.existsSync(tools.updateWaitsFor)) await delay(10);
    update({ cli: tools.newCli ?? tools.cli });
  }
  if (command.startsWith('plugin uninstall --scope user ')) {
    const { [args.at(-1)]: _removed, ...plugins } = tools.plugins;
    update({ plugins });
  }
  if (command.startsWith('plugin update ')) {
    const id = args.at(-1);
    update({ plugins: { ...tools.plugins, [id]: tools.newPlugins?.[id] ?? tools.plugins[id] } });
  }
  log('command-end', { command });
}

if (args[0] === '-p') answerTitle();
else if (FAKE_CLAUDE_TOOLS && ['--version', 'plugin', 'update'].includes(args[0])) answerToolCommand();
else runInteractive();
