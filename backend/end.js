// Ends the backend for the installer, see build/installer.nsh. Its exit code says how that went: 0 if none runs any
// more, 2 if tools are being updated, 3 if sessions run and --end-sessions is missing, 1 for everything else.
const { endBackend } = require('../client/connection');

const codes = { failed: 1, toolsUpdate: 2, sessionsRunning: 3 };

async function main() {
  const endSessions = process.argv.includes('--end-sessions');
  const answer = await endBackend({ takeOver: true, endSessions });
  if (!answer || answer.ended) return 0;
  // The installer shows it. It may read it in another character set, so it is only ASCII.
  process.stdout.write(`${answer.running} Session(s) laufen noch, ${answer.busy} davon arbeiten.`);
  return codes.sessionsRunning;
}

main().then(
  (code) => (process.exitCode = code),
  (error) => (process.exitCode = error.code === 'update-running' ? codes.toolsUpdate : codes.failed),
);
