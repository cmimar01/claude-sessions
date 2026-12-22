// Finds paths, links and images in the text of a terminal. `rows` are neighbouring rows as { text, isWrapped }, where
// `isWrapped` says that the terminal itself continues the row before. `position` is { row, index }: the index in `rows`
// and in the text of that row. A `start` counts from the beginning of that row and is negative in a row before.
// Loaded with `require` and as a script in the window, hence the function around everything.
(() => {
  const absolutePathStart = /[A-Za-z]:[\\/]|~[\\/]|%[^%\s\\/]+%[\\/]/g;
  const tokenBoundary = /[\s"'`<>|()\[\]]/;
  const trailingPunctuation = /[.,;:!?'"`)\]>]+$/;
  const imagePlaceholder = /\[Image #(\d+)\]/g;
  const webLink = /https?:\/\/[^\s"'<>`]+/g;
  const claudeCommandLine = /^\s*claude(\.exe)?(\s|$)/im;
  const maxPathEndsPerStart = 8;

  // The row at `row` with all rows that the terminal has wrapped, and where it begins in there.
  function wholeLine(rows, row) {
    let first = row;
    while (first > 0 && rows[first].isWrapped) first--;
    let end = row + 1;
    while (end < rows.length && rows[end].isWrapped) end++;
    const textOf = (from, to) => rows.slice(from, to).map(({ text }) => text).join('');
    return { text: textOf(first, end), offset: textOf(first, row).length };
  }

  function matchAt(pattern, rows, { row, index }) {
    const { text, offset } = wholeLine(rows, row);
    const at = offset + index;
    const match = [...text.matchAll(pattern)].find((m) => m.index <= at && at < m.index + m[0].length);
    return match && { match, start: match.index - offset };
  }

  function pathCandidatesIn(text, clickIndex, rowOffset = 0) {
    if (!text[clickIndex] || /\s/.test(text[clickIndex])) return [];
    let tokenStart = clickIndex;
    while (tokenStart > 0 && !tokenBoundary.test(text[tokenStart - 1])) tokenStart--;
    const starts = [...text.matchAll(absolutePathStart)].map((match) => match.index).filter((index) => index <= clickIndex);
    const ends = [];
    for (let index = clickIndex + 1; index <= text.length && ends.length < maxPathEndsPerStart; index++) {
      const isWordEnd = !/\s/.test(text[index - 1]) && (index === text.length || /\s/.test(text[index]));
      if (isWordEnd) ends.push(index);
    }
    return [tokenStart, ...starts].flatMap((start) =>
      ends.map((end) => ({ start: start - rowOffset, text: text.slice(start, end).replace(trailingPunctuation, '') })),
    );
  }

  // Claude Code breaks long paths at the terminal width itself, so a path can continue on the neighbouring rows even if
  // the terminal has not wrapped them.
  function brokenPathCandidates(rows, { row, index }) {
    const { text } = rows[row];
    const previous = (rows[row - 1]?.text ?? '').trimEnd();
    const next = (rows[row + 1]?.text ?? '').trimStart();
    const indent = text.length - text.trimStart().length;
    return ['', ' '].flatMap((joint) => [
      ...pathCandidatesIn(text.trimEnd() + joint + next, index),
      ...pathCandidatesIn(
        previous + joint + text.trimStart(),
        index - indent + previous.length + joint.length,
        previous.length + joint.length - indent,
      ),
    ]);
  }

  // What could be the path at this place as { start, text }, the longest first. Only the file system knows which it is.
  function pathCandidatesAt(rows, position) {
    const { row, index } = position;
    const line = wholeLine(rows, row);
    const candidates = [
      ...pathCandidatesIn(rows[row].text, index),
      ...brokenPathCandidates(rows, position),
      ...pathCandidatesIn(line.text, line.offset + index, line.offset),
    ];
    const looksLikePath = ({ text }) => /[\\/.]/.test(text) && !text.includes('://');
    const unique = [...new Map(candidates.filter(looksLikePath).map((c) => [c.text, c])).values()];
    return unique.sort((a, b) => b.text.length - a.text.length);
  }

  function linkAt(rows, position) {
    const found = matchAt(webLink, rows, position);
    return found ? { start: found.start, text: found.match[0].replace(trailingPunctuation, '') } : null;
  }

  function imageNumberAt(rows, position) {
    const found = matchAt(imagePlaceholder, rows, position);
    return found ? Number(found.match[1]) : null;
  }

  // The selected text if it has a line that starts claude, otherwise null.
  function launchableText(text) {
    return text && claudeCommandLine.test(text) ? text : null;
  }

  const terminalText = { imageNumberAt, launchableText, linkAt, pathCandidatesAt };
  if (typeof module === 'object') module.exports = terminalText;
  else globalThis.terminalText = terminalText;
})();
