const { version } = require('../package.json');

const help = `Claude Sessions ${version}

Aufruf: claude-sessions [--help | --version]

Ohne Argument öffnet sich die Terminal-Oberfläche. Sie zeigt dieselben Sessions wie das Fenster.

  --help     zeigt diese Hilfe
  --version  zeigt die Version`;
const answers = new Map([['--help', help], ['--version', version]]);

// What is printed instead of starting the UI, as { text, exitCode }. Null if it is to start.
function answerTo(args) {
  if (!args.length) return null;
  const unknown = args.find((arg) => !answers.has(arg));
  if (unknown !== undefined) return { text: `Unbekanntes Argument: ${unknown}\n\n${help}`, exitCode: 2 };
  return { text: answers.get(args[0]), exitCode: 0 };
}

module.exports = { answerTo };
