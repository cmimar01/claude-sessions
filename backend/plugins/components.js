// What a plugin describes its box with. Both UIs draw it, so there is neither HTML nor anything of a terminal in here.
const { pluginError } = require('./error');

const MAX_ROWS = 1000;
const MAX_TEXT = 20000;
const tones = ['muted', 'ok', 'warn', 'error', 'accent'];
const keyPattern = /^[a-z0-9]$/;

// The functions that view.js gets. Children can be nested, and empty ones such as `false` are left out.
const components = {
  panel: (props, ...rows) => ({ type: 'panel', ...props, children: rows }),
  row: (props, ...children) => ({ type: 'row', ...props, children }),
  text: (text) => ({ type: 'text', text }),
  pill: (text, tone = 'muted') => ({ type: 'pill', text, tone }),
  time: (at) => ({ type: 'time', at }),
  expandable: (text) => ({ type: 'expandable', text }),
  button: (label, action, { key, confirm } = {}) => ({ type: 'button', label, action, key, confirm }),
  action: (name, value = null) => ({ name, value }),
};

const wrong = (message) => pluginError(`view.js: ${message}`);

function childrenOf({ children }) {
  return (Array.isArray(children) ? children : []).flat(Infinity).filter(Boolean);
}

function textOf(value) {
  const text = value === undefined || value === null ? '' : String(value);
  return text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT)}…` : text;
}

function checkAction(action, owner) {
  if (typeof action?.name !== 'string' || !action.name) throw wrong(`${owner} braucht eine action.`);
  return { name: action.name, value: action.value ?? null };
}

function checkButton({ type, label, action, key, confirm }) {
  if (type !== 'button') throw wrong(`${type} steht, wo nur button erlaubt ist.`);
  const text = textOf(label);
  if (key !== undefined && !keyPattern.test(key)) {
    throw wrong(`Die Taste «${key}» von «${text}» ist nicht erlaubt, nur a-z und 0-9.`);
  }
  return {
    label: text,
    key: key ?? null,
    confirm: confirm ? textOf(confirm) : null,
    action: checkAction(action, `button «${text}»`),
  };
}

const partChecks = {
  text: ({ text }) => ({ type: 'text', text: textOf(text) }),
  pill: ({ text, tone }) => ({ type: 'pill', text: textOf(text), tone: tones.includes(tone) ? tone : 'muted' }),
  time({ at }) {
    const date = new Date(at);
    if (Number.isNaN(date.getTime())) throw wrong(`time bekam mit «${at}» keine Zeit.`);
    return { type: 'time', at: date.toISOString() };
  },
};

function checkRow(row, index, knownIds) {
  if (row.type !== 'row') throw wrong(`In panel sind nur row erlaubt, nicht ${row.type ?? typeof row}.`);
  const children = childrenOf(row);
  const ofType = (type) => children.filter((child) => child.type === type);
  const isKnown = ({ type }) => Object.hasOwn(partChecks, type) || ['button', 'expandable'].includes(type);
  const unknown = children.find((child) => !isKnown(child));
  if (unknown) throw wrong(`In row ist ${unknown.type ?? typeof unknown} nicht erlaubt.`);
  let id = String(row.id ?? index);
  // Two rows with one id could not be told apart.
  if (knownIds.has(id)) id = `${id}:${index}`;
  knownIds.add(id);
  return {
    id,
    title: textOf(row.title),
    hint: textOf(row.hint),
    keepEnd: Boolean(row.keepEnd),
    onSelect: row.onSelect ? checkAction(row.onSelect, 'onSelect') : null,
    parts: children.filter(({ type }) => Object.hasOwn(partChecks, type)).map((part) => partChecks[part.type](part)),
    expandable: ofType('expandable').map(({ text }) => textOf(text)).join('\n'),
    buttons: ofType('button').map(checkButton),
  };
}

// The tree of a plugin in the form that the UIs rely on, null for no box. Throws with what the author has to know.
function checkPanel(tree) {
  if (tree === null || tree === undefined) return null;
  if (tree.type !== 'panel') throw wrong('Das Ergebnis muss ein panel sein.');
  const knownIds = new Set();
  const followEnd = Boolean(tree.followEnd);
  const rows = childrenOf(tree);
  const kept = followEnd ? rows.slice(-MAX_ROWS) : rows.slice(0, MAX_ROWS);
  return {
    title: textOf(tree.title),
    empty: textOf(tree.empty),
    followEnd,
    buttons: childrenOf({ children: tree.buttons }).map(checkButton),
    rows: kept.map((row, index) => checkRow(row, index, knownIds)),
  };
}

module.exports = { checkPanel, components };
