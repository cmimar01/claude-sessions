// Stands for the installer: notes how it was started and which of the processes given by PID still run. `fails` as the
// first of its own arguments lets it fail.
const fs = require('fs');
const { isAlive } = require('../../backend/processes');

const [recordFile, pids, ...args] = process.argv.slice(2);
const alive = JSON.parse(pids).filter(isAlive);
fs.appendFileSync(recordFile, `${JSON.stringify({ pid: process.pid, at: Date.now(), args, alive })}\n`);
process.exit(args[0] === 'fails' ? 2 : 0);
