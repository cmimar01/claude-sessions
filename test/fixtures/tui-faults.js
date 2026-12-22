// Loaded by every Node.js of the test, but only the terminal UI is meant. Writes { pid, ppid } to
// `process.json` in the folder TUI_FAULTS and lets happen what the file `fault` there asks for.
// Windows has no signals for other processes, so there they are raised within.
const fs = require('fs');
const path = require('path');

const file = path.join(process.env.TUI_FAULTS, 'fault');

const faults = {
  exception: () => {
    throw new Error('absichtlich');
  },
  rejection: () => void Promise.reject(new Error('absichtlich')),
  exit: () => process.exit(7),
  'end of input': () => process.stdin.emit('end'),
};

function check() {
  if (!fs.existsSync(file)) return;
  const fault = fs.readFileSync(file, 'utf8');
  if (!fault) return;
  fs.rmSync(file);
  if (faults[fault]) faults[fault]();
  else process.emit(fault);
}

if (path.basename(process.argv[1]) === 'index.js') {
  fs.writeFileSync(path.join(process.env.TUI_FAULTS, 'process.json'), JSON.stringify({ pid: process.pid, ppid: process.ppid }));
  setInterval(check, 10);
}
