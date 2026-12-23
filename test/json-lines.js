const fs = require('node:fs');

// The entries of a file to which other processes add lines of JSON, none if it is not there yet. The last line can still
// be half written.
function readJsonLines(file) {
  if (!fs.existsSync(file)) return [];
  return fs.readFileSync(file, 'utf8').split('\n').slice(0, -1).map((line) => JSON.parse(line));
}

module.exports = { readJsonLines };
