const { test } = require('node:test');
const assert = require('node:assert/strict');
const { completePath, folderOf, withoutEnd } = require('../tui/path-completion');

test('the folder whose content is needed ends at the last separator', () => {
  assert.equal(folderOf('C:\\src\\we'), 'C:\\src\\');
  assert.equal(folderOf('/home/x/'), '/home/x/');
  assert.equal(folderOf('C:/src/a'), 'C:/src/');
  assert.equal(folderOf('src'), null);
  assert.equal(folderOf('/tmp/a\\b'), '/tmp/');
});

test('one match is completed with its name on the disk and a separator', () => {
  assert.deepEqual(completePath('C:\\src\\WEB', ['shop', 'webclient']), { value: 'C:\\src\\webclient\\', names: [] });
  assert.deepEqual(completePath('C:/src/s', ['shop', 'webclient']), { value: 'C:/src/shop/', names: [] });
  assert.deepEqual(completePath('/home/w', ['shop', 'web']), { value: '/home/web/', names: [] });
  assert.deepEqual(completePath('C:\\src\\web', ['web']), { value: 'C:\\src\\web\\', names: [] });
  assert.deepEqual(completePath('C:\\src\\', ['web']), { value: 'C:\\src\\web\\', names: [] });
});

test('of several the common part is completed, and they are named', () => {
  const names = ['Web-api', 'web-client', 'shop'];
  assert.deepEqual(completePath('C:\\w', names), { value: 'C:\\Web-', names: ['Web-api', 'web-client'] });
  assert.deepEqual(completePath('C:\\web-', names), { value: 'C:\\web-', names: ['Web-api', 'web-client'] });
  assert.deepEqual(completePath('/web', ['web', 'web2', 'Web3']), { value: '/web', names: ['web', 'web2'] });
  assert.deepEqual(completePath('/x/', ['日本', '日中']), { value: '/x/日', names: ['日本', '日中'] });
});

test('the separator that the completion adds does not belong to the folder, except for a root', () => {
  const paths = {
    'C:\\src\\': 'C:\\src',
    'C:/src/': 'C:/src',
    'C:\\': 'C:\\',
    '/home/': '/home',
    '/': '/',
    '': '',
    'C:\\a': 'C:\\a',
  };
  Object.entries(paths).forEach(([path, folder]) => assert.equal(withoutEnd(path), folder));
});

test('without a match nothing changes', () => {
  assert.equal(completePath('C:\\src\\x', ['shop']), null);
  assert.equal(completePath('/home/W', ['web']), null);
  assert.equal(completePath('/home/', []), null);
});
