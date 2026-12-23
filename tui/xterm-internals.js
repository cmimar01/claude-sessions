// What the terminal UI needs of xterm.js that its public interface does not have. Everything of that kind in tui/ is here
// and nowhere else, test/tui-xterm-internals.test.js says what is missing after an update.

// Of a program that asks for pixels nobody knows how large it takes a cell to be. So it is as in a terminal without that
// mode: the reports count cells. To be called after everything that was written.
function refusePixels(term) {
  const { coreMouseService } = term._core;
  if (coreMouseService.activeEncoding === 'SGR_PIXELS') coreMouseService.activeEncoding = 'SGR';
}

module.exports = {
  // With `activeProtocol`, `activeEncoding`, `areMouseEventsActive` and `triggerMouseEvent`, which writes a report in the
  // form that the program has asked for.
  mouseOf: (term) => term._core.coreMouseService,
  refusePixels,
  // The modes that the program has set. A reset makes new ones.
  modesOf: (term) => term._core.coreService.decPrivateModes,
  isCursorHidden: (term) => term._core.coreService.isCursorHidden,
  // The visible one of the two buffers. Its `lines` tell with `onTrim` that the oldest ones leave the history.
  bufferOf: (term) => term._core.buffer,
  // The attributes of a cell beyond its colours, as one number. 0 if there are none.
  extendedOf: (cell) => (cell.hasExtendedAttrs() ? cell.extended._ext : 0),
  // The address of the link with this number in the attributes of a cell.
  linkAddress: (term, id) => term._core._oscLinkService.getLinkData(id)?.uri ?? null,
};
