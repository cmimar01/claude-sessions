const { test } = require('node:test');
const assert = require('node:assert/strict');
const { setImmediate: tick, setTimeout: delay } = require('node:timers/promises');
const { createSkillList, firstLine, skillDetails, skillHistoryTitle, skillTime } = require('../client/skill-list');

const entry = (skill) => ({ at: '2026-12-22T09:00:00.000Z', skill, args: '', by: 'claude' });

// `answers` are given by hand, to decide when they arrive.
function setup(options) {
  const asked = [];
  let changes = 0;
  const load = (id) => new Promise((resolve) => asked.push({ id, answer: (...skills) => resolve(skills.map(entry)), fail: () => resolve(undefined) }));
  const list = createSkillList({ load, onChange: () => changes++, ...options });
  const names = () => list.entries()?.map(({ skill }) => skill) ?? null;
  const ids = () => asked.map(({ id }) => id);
  return { list, asked, names, ids, changes: () => changes };
}

test('the skills of the shown session are loaded, and none are shown before', async () => {
  const { list, asked, names, ids, changes } = setup();
  assert.equal(names(), null);
  list.show('a');
  list.show('a');
  assert.deepEqual([ids(), names()], [['a'], null]);
  asked[0].answer('eins');
  await tick();
  assert.deepEqual([names(), changes()], [['eins'], 1]);
  list.show('b');
  assert.equal(names(), null);
  list.show(null);
  asked[1].answer('zwei');
  await tick();
  assert.deepEqual([names(), changes()], [null, 1]);
});

test('an answer for the session before is not shown, whenever it comes', async () => {
  const { list, asked, names } = setup();
  list.show('a');
  list.show('b');
  asked[1].answer('von b');
  await tick();
  asked[0].answer('von a');
  await tick();
  assert.deepEqual(names(), ['von b']);
});

test('a new skill is loaded while the old ones stay, several reports become one more question', async () => {
  const { list, asked, names, ids } = setup();
  list.show('a');
  list.handleEvent('skill-history-changed', { id: 'a' });
  list.handleEvent('skill-history-changed', { id: 'a' });
  list.handleEvent('skill-history-changed', { id: 'b' });
  assert.deepEqual(ids(), ['a']);
  asked[0].answer('eins');
  await tick();
  assert.deepEqual([ids(), names()], [['a', 'a'], ['eins']]);
  asked[1].answer('eins', 'zwei');
  await tick();
  assert.deepEqual([ids(), names()], [['a', 'a'], ['eins', 'zwei']]);
});

test('after each connect it is asked again, and a failure leaves what is there', async () => {
  const { list, asked, names, ids } = setup();
  list.handleEvent('state', {});
  list.show('a');
  asked[0].answer('eins');
  await tick();
  list.handleEvent('state', {});
  assert.deepEqual(ids(), ['a', 'a']);
  asked[1].fail();
  await tick();
  assert.deepEqual(names(), ['eins']);
  list.handleEvent('skill-history-changed', { id: 'a' });
  assert.equal(ids().length, 3);
});

test('whoever moves through the sessions only asks for the one where they stop', async () => {
  const { list, ids } = setup({ delayMs: 20 });
  list.show('a');
  assert.deepEqual(ids(), ['a'], 'the first one at once');
  list.show('b');
  list.show('c');
  assert.deepEqual(ids(), ['a']);
  await delay(40);
  assert.deepEqual(ids(), ['a', 'c']);
  list.show('d');
  list.show(null);
  await delay(40);
  assert.deepEqual(ids(), ['a', 'c']);
});

test('the time is that of today, or the day', () => {
  const now = new Date(2026, 11, 22, 15, 0).getTime();
  const at = (...parts) => new Date(...parts).toISOString();
  assert.equal(skillTime(at(2026, 11, 22, 9, 5), now), '09:05');
  assert.equal(skillTime(at(2026, 11, 21, 23, 59), now), '21.12.');
  assert.equal(skillTime(at(2025, 11, 22, 9, 5), now), '22.12.');
});

test('the details name the whole time and who has started it', () => {
  const at = new Date(2026, 0, 2, 9, 5).toISOString();
  assert.equal(skillDetails({ at, by: 'user' }), '02.01.2026, 09:05 · von dir getippt');
  assert.equal(skillDetails({ at, by: 'claude' }), '02.01.2026, 09:05 · von Claude aufgerufen');
});

test('the first line is the first one with something in it', () => {
  assert.equal(firstLine('\n  \r\n  ABC-1 prüfen \r\nund mehr'), 'ABC-1 prüfen');
  assert.equal(firstLine(''), '');
});

test('the title counts what is known', () => {
  assert.equal(skillHistoryTitle(null), 'Skill-Verlauf');
  assert.equal(skillHistoryTitle([entry('a'), entry('b')]), 'Skill-Verlauf (2)');
});
