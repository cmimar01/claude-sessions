const { test } = require('node:test');
const assert = require('node:assert/strict');
const { setImmediate: tick, setTimeout: delay } = require('node:timers/promises');
const { buttonFor, createPluginBoxes, detailsOf, firstLine, partsOf } = require('../client/plugin-boxes');
const { panelOf, pluginOf } = require('./plugin-setup');

const titled = (title) => panelOf(({ panel }) => panel({ title }));

// The answers are given by hand, to decide when they arrive.
function setup(options) {
  const asked = [];
  let changes = 0;
  const load = (plugin, id) => new Promise((answer) => asked.push({ plugin, id, answer }));
  const boxes = createPluginBoxes({ ui: 'tui', load, onChange: () => changes++, ...options });
  const answer = async (index, panel) => {
    asked[index].answer(panel);
    await tick();
  };
  return {
    ...boxes,
    answer,
    changes: () => changes,
    asked: () => asked.map(({ plugin, id }) => `${plugin} ${id}`),
    titles: () => boxes.boxes().map(({ title }) => title),
  };
}
const one = [pluginOf('p')];

test('the box of the shown session is loaded once, with the name of the plugin until then', async () => {
  const { show, asked, answer, titles, changes } = setup();
  show(one, 'a');
  show(one, 'a');
  assert.deepEqual([asked(), titles()], [['p a'], ['p']]);
  await answer(0, titled('eins'));
  assert.deepEqual([titles(), changes()], [['eins'], 1]);
});

test('an answer for the session before is not shown, whenever it comes', async () => {
  const { show, answer, titles } = setup();
  show(one, 'a');
  show(one, 'b');
  await answer(1, titled('von b'));
  await answer(0, titled('von a'));
  assert.deepEqual(titles(), ['von b']);
});

test('while it loads the old one stays, and several reports become one more question', async () => {
  const { show, handleEvent, asked, answer, titles } = setup();
  show(one, 'a');
  for (const id of ['a', null, 'b']) handleEvent('plugin-changed', { plugin: 'p', id });
  handleEvent('plugin-changed', { plugin: 'other', id: null });
  assert.equal(asked().length, 1);
  await answer(0, titled('eins'));
  assert.deepEqual([asked().length, titles()], [2, ['eins']]);
  await answer(1, titled('zwei'));
  assert.deepEqual([asked().length, titles()], [2, ['zwei']]);
});

test('after each connect it is asked again, and a failure leaves what is there', async () => {
  const { show, handleEvent, asked, answer, titles } = setup();
  show(one, 'a');
  await answer(0, titled('eins'));
  handleEvent('state', {});
  assert.equal(asked().length, 2);
  await answer(1, undefined);
  assert.deepEqual(titles(), ['eins']);
  handleEvent('plugin-changed', { plugin: 'p', id: 'a' });
  assert.equal(asked().length, 3);
});

test('whoever moves through the sessions only asks for the one where they stop', async () => {
  const { show, asked } = setup({ delayMs: 20 });
  show(one, 'a');
  show(one, 'b');
  show(one, 'c');
  assert.deepEqual(asked(), ['p a']);
  await delay(60);
  assert.deepEqual(asked(), ['p a', 'p c']);
});

test('a plugin for the whole app is not asked again with each session', () => {
  const { show, asked } = setup();
  const app = [pluginOf('p', { scope: 'app' })];
  show(app, 'a');
  show(app, 'b');
  assert.deepEqual(asked(), ['p null']);
});

test('without a panel or switched off there is no box', async () => {
  const { show, answer, titles } = setup();
  show([pluginOf('p'), pluginOf('q')], 'a');
  await answer(0, null);
  assert.deepEqual(titles(), ['q']);
  show([pluginOf('q', { isEnabled: false })], 'a');
  assert.deepEqual(titles(), []);
});

test('a row names its time as that of today or the day, the details name all of it', () => {
  const now = new Date(2026, 11, 22, 15, 0).getTime();
  const at = (...parts) => new Date(...parts).toISOString();
  const rowWith = (time, props) =>
    panelOf((c) => c.panel({}, c.row({ title: 'x', ...props }, c.time(time), c.pill('offen', 'ok'), c.text('')))).rows[0];
  const today = rowWith(at(2026, 11, 22, 9, 5));
  assert.deepEqual(partsOf(today, now), [{ text: '09:05', tone: null }, { text: 'offen', tone: 'ok' }]);
  assert.equal(partsOf(rowWith(at(2025, 11, 22, 9, 5)), now)[0].text, '22.12.');
  assert.equal(detailsOf(today), '22.12.2026, 09:05 · offen');
  assert.equal(detailsOf(rowWith(at(2026, 0, 2, 9, 5), { hint: 'von dir' })), '02.01.2026, 09:05 · von dir');
});

test('a key presses the button of the row before that of the box', () => {
  const panel = panelOf((c) => {
    const button = (label, key) => c.button(label, c.action(label), { key });
    return c.panel({ buttons: [button('Box', 'd'), button('Neu', 'n')] }, c.row({ title: 'x' }, button('Zeile', 'd')));
  });
  assert.equal(buttonFor(panel, panel.rows[0], 'd').label, 'Zeile');
  assert.equal(buttonFor(panel, undefined, 'd').label, 'Box');
  assert.equal(buttonFor(panel, panel.rows[0], 'n').label, 'Neu');
  assert.equal(buttonFor(undefined, undefined, 'n'), undefined);
});

test('the first line is the first one with something in it', () => {
  assert.equal(firstLine('\n  \r\n  ABC-1 prüfen \r\nund mehr'), 'ABC-1 prüfen');
  assert.equal(firstLine(''), '');
});
