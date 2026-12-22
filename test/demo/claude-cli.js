// The command of the demo claude. A session goes to claude.js, everything else is answered here as a real one would:
// the title for a link, the versions and their update, which takes some seconds.
const fs = require('node:fs');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { foldersIn } = require('./folders');

const args = process.argv.slice(2);
const command = args.join(' ');
const TITLE_MS = 1500;
const toolsFile = () => path.join(foldersIn(process.env.CLAUDE_SESSIONS_DEMO_DIR).playDir, 'tools.json');

const oldVersions = {
  claude: '2.3.1',
  'review@beispiel': '1.4.0',
  'texte@beispiel': '0.9.2',
  'tests@beispiel': '3.0.1',
};
const newVersions = { claude: '2.4.0', 'review@beispiel': '1.5.0' };
// Works the second time, so that both results can be seen.
const unreachable = 'texte@beispiel';

function readTools() {
  if (!fs.existsSync(toolsFile())) return { versions: oldVersions, hasFailed: false };
  return JSON.parse(fs.readFileSync(toolsFile(), 'utf8'));
}

async function update(name, ms) {
  await delay(ms);
  const { versions, hasFailed } = readTools();
  if (name === unreachable && !hasFailed) {
    fs.writeFileSync(toolsFile(), JSON.stringify({ versions, hasFailed: true }));
    process.stderr.write('Der Server antwortet nicht.\n');
    process.exitCode = 1;
    return;
  }
  const version = newVersions[name] ?? versions[name];
  fs.writeFileSync(toolsFile(), JSON.stringify({ versions: { ...versions, [name]: version }, hasFailed }));
}

async function answerTitle() {
  await delay(TITLE_MS);
  const [, name = 'Link'] = command.match(/https?:\/\/\S*\/([\w.-]+)/) ?? [];
  console.log(JSON.stringify({ structured_output: { title: `${name} Erfundener Titel aus dem Link` } }));
}

const print = (value) => console.log(JSON.stringify(value));

async function answer() {
  const { claude, ...plugins } = readTools().versions;
  if (args[0] === '-p') await answerTitle();
  else if (command === '--version') console.log(`${claude} (Claude Code)`);
  else if (command === 'plugin list --json') print(Object.entries(plugins).map(([id, version]) => ({ id, version })));
  else if (command === 'plugin marketplace list --json') print([{ name: 'beispiel' }]);
  else if (command === 'plugin marketplace update') await delay(1000);
  else if (command === 'update') await update('claude', 2500);
  else if (command.startsWith('plugin update ')) await update(args[2], 1200);
}

if (['-p', '--version', 'plugin', 'update'].includes(args[0])) answer();
else require('./claude');
