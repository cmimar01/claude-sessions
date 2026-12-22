// Erasing up to the last cell of the screen makes xterm 6.0.0 look for the row below, which may not exist. Then its
// exception would drop the rest of the output, and in a window that terminal stops for good. Erasing everything above
// and the whole row is the same. There is no public way to do that, hence the exact version in package.json.
// Loaded with `require` and as a script in the window, hence the function around everything.
(() => {
  function fixErasing(term) {
    const inputHandler = term._core._inputHandler;

    function eraseUpToLastCell(params, isSelective) {
      const { active } = term._core.buffers;
      const { x, y } = active;
      if (params.params[0] !== 1 || x < term.cols - 1 || y + 1 < active.lines.length) return false;
      active.x = 0;
      inputHandler.eraseInDisplay(params, isSelective);
      active.x = x;
      params.params[0] = 2;
      return inputHandler.eraseInLine(params, isSelective);
    }

    inputHandler.registerCsiHandler({ final: 'J' }, (params) => eraseUpToLastCell(params, false));
    inputHandler.registerCsiHandler({ prefix: '?', final: 'J' }, (params) => eraseUpToLastCell(params, true));
  }

  const eraseFix = { fixErasing };
  if (typeof module === 'object') module.exports = eraseFix;
  else globalThis.eraseFix = eraseFix;
})();
