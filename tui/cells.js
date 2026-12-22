const { Unicode11Addon } = require('@xterm/addon-unicode11');

// How many cells a text takes. The widths are those that the screens of the sessions are counted with, see
// backend/screens.js, and the emoji that are newer than their table.
let table;
new Unicode11Addon().activate({ unicode: { register: (provider) => (table = provider) } });

const segmenter = new Intl.Segmenter('de', { granularity: 'grapheme' });
const plainText = /^[\x20-\x7e]*$/;
const wideEmoji = /\p{Emoji_Presentation}/u;
const EMOJI_VARIANT = '\ufe0f';
const lineOrControl = /[\p{Cc}\u2028\u2029]/gu;
// Without the one that joins emoji. The others would turn the direction of the text or hide parts of it.
const invisible = /(?!\u200d)\p{Cf}/gu;

const codePointWidth = (char) => (wideEmoji.test(char) ? 2 : table.wcwidth(char.codePointAt(0)));

function clusterWidth(text) {
  if (text.includes(EMOJI_VARIANT)) return 2;
  return Math.min(2, [...text].reduce((sum, char) => sum + codePointWidth(char), 0));
}

const printable = (text) => text.toWellFormed().replace(lineOrControl, ' ').replace(invisible, '');

// The characters as a reader counts them, as { text, width }. None of them can control the terminal.
function clustersOf(text) {
  if (plainText.test(text)) return [...text].map((char) => ({ text: char, width: 1 }));
  return [...segmenter.segment(printable(text))]
    .map(({ segment }) => ({ text: segment, width: clusterWidth(segment) }))
    .filter(({ width }) => width > 0);
}

const totalWidth = (clusters) => clusters.reduce((sum, { width }) => sum + width, 0);
const textOf = (clusters) => clusters.map(({ text }) => text).join('');
const widthOf = (text) => totalWidth(clustersOf(text));

// As many as fit from the beginning.
function fitting(clusters, width) {
  let used = 0;
  const end = clusters.findIndex((cluster) => (used += cluster.width) > width);
  return end === -1 ? clusters : clusters.slice(0, end);
}

function cut(text, width) {
  const clusters = clustersOf(text);
  if (totalWidth(clusters) <= width) return textOf(clusters);
  return width < 1 ? '' : `${textOf(fitting(clusters, width - 1)).trimEnd()}…`;
}

function cutStart(text, width) {
  const clusters = clustersOf(text);
  if (totalWidth(clusters) <= width) return textOf(clusters);
  return width < 1 ? '' : `…${textOf(fitting(clusters.reverse(), width - 1).reverse())}`;
}

// The end of a path says more than its beginning. If possible it starts with a whole folder.
function cutPath(text, width) {
  const shown = cutStart(text, width);
  const separator = shown.startsWith('…') ? shown.search(/[\\/]/) : 0;
  return separator > 0 ? `…${shown.slice(separator)}` : shown;
}

function brokenWord(word, width) {
  const parts = [];
  let rest = clustersOf(word);
  while (rest.length) {
    const part = fitting(rest, width);
    if (part.length === 0) return parts;
    parts.push(textOf(part));
    rest = rest.slice(part.length);
  }
  return parts;
}

function wrap(text, width) {
  const lines = [];
  printable(text).split(/\s+/).filter(Boolean).forEach((word) => {
    const joined = lines.length ? `${lines.at(-1)} ${word}` : word;
    if (lines.length && widthOf(joined) <= width) lines[lines.length - 1] = joined;
    else lines.push(...brokenWord(word, width));
  });
  return lines;
}

module.exports = { clustersOf, cut, cutPath, cutStart, widthOf, wrap };
