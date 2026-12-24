const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { startTray } = require('../backend/tray');

function fakeSpawn() {
  const calls = [];
  const spawn = (file, args, options) => {
    calls.push({ file, env: options.env });
    return new EventEmitter();
  };
  return { spawn, calls };
}

test('the tray gets the address and the token, but only starts where there is a display', () => {
  const { spawn, calls } = fakeSpawn();
  const options = { address: '/a/backend.sock', token: 't0k', file: '/app/tray', platform: 'linux', spawn, log: () => {} };
  startTray({ ...options, env: { DISPLAY: '', WAYLAND_DISPLAY: '' } });
  assert.deepEqual(calls, []);
  startTray({ ...options, env: { WAYLAND_DISPLAY: 'wayland-0' } });
  assert.deepEqual(calls.map(({ file, env }) => [file, env.CLAUDE_SESSIONS_TRAY_ADDRESS, env.CLAUDE_SESSIONS_TRAY_TOKEN]), [
    ['/app/tray', '/a/backend.sock', 't0k'],
  ]);
});
