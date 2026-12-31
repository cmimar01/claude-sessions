const { version } = require('../package.json');

const help = `Claude Sessions ${version}

Aufruf: claude-sessions [--session <Kennung> | --background | --help | --version]

Ohne Argument öffnet sich die Terminal-Oberfläche. Sie zeigt dieselben Sessions wie das Fenster.

  --session     öffnet gleich diese Session, auch wenn schon eine andere Oberfläche offen ist
  --background  startet nur das Backend, falls es nicht läuft
  --help        zeigt diese Hilfe
  --version     zeigt die Version`;
const background = '--background';
const answers = new Map([['--help', help], ['--version', version]]);

// What is printed instead of starting the UI, as { text, exitCode }. Null if it is to start.
function answerTo(args) {
  if (args[0] === '--session') {
    const [, id, ...rest] = args;
    if (!id || id.startsWith('-')) return { text: `Nach --session fehlt die Kennung der Session\n\n${help}`, exitCode: 2 };
    if (!rest.length) return null;
    return { text: `Unbekanntes Argument: ${rest[0]}\n\n${help}`, exitCode: 2 };
  }
  if (!args.length || (args.length === 1 && args[0] === background)) return null;
  const unknown = args.find((arg) => !answers.has(arg));
  if (unknown !== undefined) return { text: `Unbekanntes Argument: ${unknown}\n\n${help}`, exitCode: 2 };
  return { text: answers.get(args[0]), exitCode: 0 };
}

// The session to open at the start, null for none. Only for arguments that `answerTo` has nothing to say to.
const sessionIn = (args) => args[1] ?? null;
const isForBackground = (args) => args[0] === background;

module.exports = { answerTo, isForBackground, sessionIn };
