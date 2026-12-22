const { test } = require('node:test');
const assert = require('node:assert/strict');
const { isWebUrl, linkLabels } = require('../backend/link');

test('an issue key names the session and tags the project', () => {
  assert.deepEqual(linkLabels('https://youtrack.example.com/issue/ABC-123/some-title'), { name: 'ABC-123', tag: 'ABC' });
});

test('a GitHub pull request is named after repo and number', () => {
  assert.deepEqual(linkLabels('https://github.com/owner/repo/pull/38'), { name: 'repo#38', tag: 'repo' });
});

test('a GitLab merge request is named after repo and number', () => {
  assert.deepEqual(linkLabels('https://gitlab.com/group/repo/-/merge_requests/7'), { name: 'repo#7', tag: 'repo' });
});

test('any other URL is named after host and last segment, without tag', () => {
  assert.deepEqual(linkLabels('https://example.com/docs/setup/?tab=2'), { name: 'example.com/setup' });
});

test('a URL without path is named after the host', () => {
  assert.deepEqual(linkLabels('https://example.com'), { name: 'example.com' });
});

test('only http and https count as web URLs', () => {
  assert.equal(isWebUrl('http://example.com'), true);
  assert.equal(isWebUrl('https://example.com/a'), true);
  assert.equal(isWebUrl('ftp://example.com'), false);
  assert.equal(isWebUrl('file:///etc/passwd'), false);
  assert.equal(isWebUrl('Fix the login'), false);
});
