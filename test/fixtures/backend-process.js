// The backend as a process of its own, but with the options in the first argument (JSON) instead of the real folders
// and the real claude.
const { startSessionBackend } = require('../../backend/index');

async function main() {
  const backend = await startSessionBackend({ ...JSON.parse(process.argv[2]), notify: () => {} });
  await backend.ended;
  process.exit(0);
}

main();
