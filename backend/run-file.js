const { execFile } = require('child_process');
const { promisify } = require('util');

const execFileAsync = promisify(execFile);

// Like the promise of execFile, also with `child`. If Windows cannot start the program, as in a folder with a path of
// more than 260 characters, the pipes report errors of their own, which would end the backend.
function runFile(file, args, options) {
  const answer = execFileAsync(file, args, options);
  const { stdin, stdout, stderr } = answer.child;
  [stdin, stdout, stderr].forEach((pipe) => pipe?.on('error', () => {}));
  return answer;
}

module.exports = { runFile };
