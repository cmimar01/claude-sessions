// A backend that claims to have sessions, for the installer that ends it. "updating" as the second argument: its tools
// are being updated, "late": it ends only when it is asked the second time. The first is the folder `backend` whose code it runs.
const path = require('path');

const [backendDir, mode] = process.argv.slice(2);
const { startBackend } = require(path.join(backendDir, 'index.js'));

let isLate = mode === 'late';

startBackend({
  dataDir: process.env.CLAUDE_SESSIONS_DATA_DIR,
  countSessions: () => ({ running: 2, busy: 1 }),
  createMethods: ({ shutdown }) => ({
    shutdown: async () => {
      if (mode === 'updating') throw Object.assign(new Error('update'), { code: 'update-running' });
      if (isLate) {
        isLate = false;
        throw new Error('not now');
      }
      shutdown();
    },
  }),
}).then(({ ended }) => ended.then(() => process.exit(0)));
