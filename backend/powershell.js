// `script` is always a constant of the code. Values go in by environment variables or the input, never into the text.
function powershellCommand(script) {
  return ['powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script]];
}

module.exports = { powershellCommand };
