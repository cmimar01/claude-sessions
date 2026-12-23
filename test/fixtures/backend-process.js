// The backend as a process of its own, but with the options in the first argument (JSON) instead of the real folders
// and the real claude. The second is its version if that is not the one of the source.
if (process.argv[3]) require('../../package.json').version = process.argv[3];
const { startSessionBackend } = require('../../backend/index');
const { endLeftovers } = require('../../backend/leftovers');

// The limit of the app is for the user, who waits for it. On a busy computer Windows can take longer to answer.
const TIMEOUT_MS = 60000;

async function main() {
  const backend = await startSessionBackend({
    ...JSON.parse(process.argv[2]),
    notify: () => {},
    endLeftovers: (options) => endLeftovers({ ...options, timeoutMs: TIMEOUT_MS }),
  });
  await backend.ended;
  process.exit(0);
}

main();
