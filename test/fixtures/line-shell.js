// Stands in for a shell: reads a line with the arguments of a Node.js program as JSON, runs it in the same terminal and
// tells how it has ended.
const { spawnSync } = require('child_process');
const fs = require('fs');

function readLine() {
  const byte = Buffer.alloc(1);
  const bytes = [];
  while (fs.readSync(0, byte, 0, 1) === 1) {
    if (byte[0] === 10) break;
    bytes.push(byte[0]);
  }
  return Buffer.from(bytes).toString().trim();
}

for (let round = 1; ; round++) {
  fs.writeSync(1, `bereit ${round}> `);
  const { status, signal } = spawnSync(process.execPath, JSON.parse(readLine()), { stdio: 'inherit' });
  fs.writeSync(1, `\nbeendet ${round} mit ${status ?? signal}\n`);
}
