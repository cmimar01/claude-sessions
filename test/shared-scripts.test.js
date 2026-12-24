const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.join(__dirname, '..');
const shared = {
  'client/session-list.js': 'sessionList',
  'client/terminal-text.js': 'terminalText',
  'client/desktop.js': 'desktop',
  'client/messages.js': 'messages',
  'client/session-input.js': 'sessionInput',
  'client/plugin-boxes.js': 'pluginBoxes',
  'backend/erase-fix.js': 'eraseFix',
};

// Like the script elements of the window: one global scope, nothing of Node.
test('the shared files offer the same as plain scripts as with require', () => {
  const window = vm.createContext({});
  const namesBefore = Object.keys(window);
  for (const file of Object.keys(shared)) vm.runInContext(fs.readFileSync(path.join(root, file), 'utf8'), window);
  assert.deepEqual(Object.keys(window), [...namesBefore, ...Object.values(shared)], 'no other globals');
  for (const [file, name] of Object.entries(shared)) {
    const required = require(path.join(root, file));
    assert.deepEqual(Object.keys(window[name]), Object.keys(required));
    assert.ok(Object.keys(required).length > 0, file);
  }
});

test('the window loads no inline script and nothing from elsewhere', () => {
  const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
  assert.match(html, /content="default-src 'self'; style-src 'self' 'unsafe-inline'"/);
  const scripts = [...html.matchAll(/<script([^>]*)>([^<]*)<\/script>/g)];
  scripts.forEach(([, attributes, content]) => {
    const [, src] = attributes.match(/src="([^"]+)"/);
    assert.ok(fs.existsSync(path.join(root, src)), src);
    assert.equal(content, '');
  });
});
