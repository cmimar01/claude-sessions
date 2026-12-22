// Opens the terminal as the UI does and appends each event to a file. Arguments: that file, the key mode.
const fs = require('fs');
const { createTerminal } = require('../../tui/terminal');

const [file, keyMode] = process.argv.slice(2);
const log = (event) => fs.appendFileSync(file, `${JSON.stringify(event)}\n`);

const terminal = createTerminal({
  input: process.stdin,
  output: process.stdout,
  onInput: log,
  onResize: (size) => log({ type: 'resize', ...size }),
  keyMode,
});
terminal.write('bereit');
