const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const path = require('node:path');
const { startBackend } = require('../backend/index');
const { claudeSetup } = require('./claude-setup');

const endScript = path.join(__dirname, '..', 'backend', 'end.js');

async function endWith(dataDir, ...args) {
  const env = { ...process.env, CLAUDE_SESSIONS_DATA_DIR: dataDir };
  const child = spawn(process.execPath, [endScript, ...args], { env, windowsHide: true, stdio: ['ignore', 'pipe', 'inherit'] });
  let output = '';
  child.stdout.on('data', (data) => (output += data));
  const [code] = await once(child, 'close');
  return [code, output];
}

test('the installer learns whether the backend has ended or what keeps it', async (t) => {
  const { dataDir, cleanUp } = claudeSetup(t);
  assert.deepEqual(await endWith(dataDir), [0, '']);

  const backend = await startBackend({
    dataDir,
    countSessions: () => ({ running: 2, busy: 1 }),
    createMethods: () => ({
      shutdown: async () => {
        throw Object.assign(new Error('update'), { code: 'update-running' });
      },
    }),
  });
  cleanUp(() => backend.stop());
  assert.deepEqual(await endWith(dataDir), [3, '2 Session(s) laufen noch, 1 davon arbeiten.']);
  assert.deepEqual(await endWith(dataDir, '--end-sessions'), [2, '']);
});
