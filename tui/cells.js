const { Unicode11Addon } = require('@xterm/addon-unicode11');

// How many cells a text takes. The widths are those that the screens of the sessions are counted with, see
// backend/terminal-model.js, and the emoji that are newer than their table.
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

// Far more than the characters of so many cells need, except for heaps of accents.
const mostUnits = (width) => Math.max(0, width) * 16 + 16;

const printable = (text) => text.toWellFormed().replace(lineOrControl, ' ').replace(invisible, '');

// The characters as a reader counts them, as { text, width }. None of them can control the terminal. One at a time, as
// taking a long text apart is slow and mostly only its beginning is needed.
function* eachCluster(text) {
  if (plainText.test(text)) {
    for (const char of text) yield { text: char, width: 1 };
    return;
  }
  for (const { segment } of segmenter.segment(printable(text))) {
    const width = clusterWidth(segment);
    if (width > 0) yield { text: segment, width };
  }
}

const clustersOf = (text) => [...eachCluster(text)];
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
  const clusters = [];
  let used = 0;
  for (const cluster of eachCluster(text.slice(0, mostUnits(width)))) {
    clusters.push(cluster);
    used += cluster.width;
    if (used > width) break;
  }
  if (used <= width && text.length <= mostUnits(width)) return textOf(clusters);
  return width < 1 ? '' : `${textOf(fitting(clusters, width - 1)).trimEnd()}…`;
}

function cutStart(text, width) {
  const units = mostUnits(width);
  const clusters = text.length > units ? clustersOf(text.slice(-units)).slice(1) : clustersOf(text);
  if (text.length <= units && totalWidth(clusters) <= width) return textOf(clusters);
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

function wrap(text, width, maxLines = Infinity) {
  const lines = [];
  let used = 0;
  const shown = maxLines === Infinity ? text : text.slice(0, mostUnits(width) * maxLines);
  for (const word of printable(shown).split(/\s+/).filter(Boolean)) {
    const wordWidth = widthOf(word);
    if (lines.length && used + 1 + wordWidth <= width) {
      lines[lines.length - 1] += ` ${word}`;
      used += 1 + wordWidth;
    } else {
      if (lines.length >= maxLines) break;
      lines.push(...brokenWord(word, width));
      used = widthOf(lines.at(-1) ?? '');
    }
  }
  return lines.slice(0, maxLines);
}

// Shows characters that nobody would see, for texts that have to be read exactly.
const revealed = (text) => {
  const code = (char) => `<U+${char.codePointAt(0).toString(16).toUpperCase().padStart(4, '0')}>`;
  return text.toWellFormed().replace(/\t/g, '    ').replace(/[\p{Cc}\p{Cf}\u2028\u2029]/gu, code);
};

// Loses nothing: line breaks and blanks stay as they are, and what is invisible gets a visible name. Breaks behind a
// blank if there is one.
function wrapExactly(text, width) {
  return text.split(/\r?\n/).flatMap((line) => {
    const lines = [];
    const clusters = clustersOf(revealed(line));
    let start = 0;
    for (;;) {
      // None of them is without a width.
      const next = clusters.slice(start, start + width + 1);
      const part = fitting(next, width);
      if (part.length === next.length || part.length === 0) return [...lines, textOf(next)];
      const blank = part.findLastIndex((cluster) => cluster.text === ' ');
      const isIndent = part.slice(0, blank + 1).every((cluster) => cluster.text === ' ');
      const count = blank === -1 || isIndent ? part.length : blank + 1;
      lines.push(textOf(part.slice(0, count)));
      start += count;
    }
  });
}

module.exports = { clustersOf, printable, cut, cutPath, cutStart, widthOf, wrap, wrapExactly };
