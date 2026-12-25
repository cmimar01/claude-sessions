// The column at the right of the window with a box for each plugin. `leave` gives the keyboard back to the terminal.
function createPluginColumn({ column, api, leave }) {
  const { buttonFor, createPluginBoxes, detailsOf, firstLine, partsOf } = pluginBoxes;
  const MESSAGE_MS = 5000;
  const [minWidth, maxWidth] = [160, 1200];
  const list = column.querySelector('#plugin-boxes');
  const resizer = column.querySelector('#plugin-resizer');
  const boxes = createPluginBoxes({ ui: 'gui', load: api.pluginView, onChange: render });
  // By plugin as { section, drawn, openRows, sessionId, message, running, isAtEnd }: its element with what it shows, the
  // ids of the rows that are shown in full, the button whose action has not ended yet, and whether the last row is seen.
  const views = new Map();
  let width;

  function show({ plugins, sessionId, width: keptWidth }) {
    width = keptWidth;
    boxes.show(plugins, sessionId);
    render();
  }

  function element(name, className, text) {
    const created = document.createElement(name);
    if (className) created.className = className;
    if (text !== undefined) created.textContent = text;
    return created;
  }

  function createView(id) {
    const section = element('section', 'plugin-box');
    section.dataset.plugin = id;
    const toggle = element('button', 'plugin-toggle');
    toggle.addEventListener('click', (e) => {
      setOpen(id, section.classList.contains('closed'));
      // Whoever has pressed a key instead of the mouse goes on to the entries.
      if (e.detail > 0) leave();
    });
    const message = element('p', 'plugin-message');
    const empty = element('p', 'plugin-empty');
    const rows = element('ul', 'plugin-rows');
    section.append(toggle, message, empty, rows, element('div', 'plugin-buttons'));
    section.addEventListener('keydown', (e) => pressKey(id, e));
    const view = { section, drawn: '', openRows: new Set(), sessionId: null, message: '', running: null, isAtEnd: true };
    rows.addEventListener('scroll', () => (view.isAtEnd = showsEnd(rows)));
    // Also when the box is opened.
    new ResizeObserver(() => followEnd(id, view)).observe(rows);
    return view;
  }

  const boxOf = (id) => boxes.boxes().find((box) => box.id === id);
  const rowsOf = ({ section }) => section.querySelector('.plugin-rows');
  // Browsers round the height, but not the position.
  const showsEnd = ({ scrollHeight, scrollTop, clientHeight }) => scrollHeight - scrollTop - clientHeight < 2;

  function followEnd(id, view) {
    const rows = rowsOf(view);
    if (view.isAtEnd && boxOf(id)?.panel?.followEnd) rows.scrollTop = rows.scrollHeight;
  }

  const setOpen = (id, isOpen) => api.setPluginOpen(id, isOpen);

  function render() {
    const shown = boxes.boxes();
    const ids = new Set(shown.map(({ id }) => id));
    [...views.keys()].filter((id) => !ids.has(id)).forEach((id) => {
      views.get(id).section.remove();
      views.delete(id);
    });
    shown.forEach((box, index) => {
      if (!views.has(box.id)) views.set(box.id, createView(box.id));
      const { section } = views.get(box.id);
      // Moving an element takes the keyboard from it.
      if (list.children[index] !== section) list.insertBefore(section, list.children[index] ?? null);
      renderBox(box, views.get(box.id));
    });
    const isClosed = !shown.some(({ isOpen }) => isOpen);
    column.hidden = shown.length === 0;
    column.classList.toggle('closed', isClosed);
    column.style.width = !isClosed && width ? `${width}px` : '';
  }

  // Drawing again takes away the selection of text, and clicks that have begun.
  function renderBox(box, view) {
    const { section, openRows } = view;
    const { panel, sessionId, title, isOpen } = box;
    if (view.sessionId !== sessionId) {
      view.sessionId = sessionId;
      view.isAtEnd = true;
      openRows.clear();
    }
    const today = new Date().toDateString();
    const drawn = JSON.stringify([title, isOpen, panel, [...openRows], view.message, view.running, today]);
    if (drawn === view.drawn) return;
    view.drawn = drawn;
    const [toggle, message, empty, rows, buttons] = section.children;
    section.classList.toggle('closed', !isOpen);
    toggle.textContent = title;
    toggle.setAttribute('aria-expanded', String(isOpen));
    message.textContent = view.message;
    empty.textContent = panel && panel.rows.length === 0 ? panel.empty : '';
    const focused = section.contains(document.activeElement) ? document.activeElement : null;
    const focusedRow = focused?.closest('li')?.dataset.row;
    const focusedLabel = focused?.dataset.label;
    rows.replaceChildren(...(panel?.rows ?? []).map((row) => rowItem(box, row, view)));
    buttons.replaceChildren(...(panel?.buttons ?? []).map((button) => buttonItem(box, button, view)));
    if (focused && !focused.isConnected) {
      const row = focusedRow === undefined ? null : [...rows.children].find((li) => li.dataset.row === focusedRow);
      const labels = (row ?? buttons).querySelectorAll('button');
      ([...labels].find((one) => one.dataset.label === focusedLabel) ?? row ?? entryIn(section)).focus();
    }
    followEnd(box.id, view);
  }

  function rowItem(box, row, view) {
    const { id, title, expandable, onSelect } = row;
    const li = element('li');
    li.dataset.row = id;
    li.tabIndex = 0;
    li.title = detailsOf(row);
    li.append(element('span', 'name', title));
    const parts = partsOf(row);
    if (parts.length) {
      const line = element('small');
      parts.forEach(({ text, tone }, index) => {
        if (index) line.append(' · ');
        line.append(tone ? element('span', `pill-${tone}`, text) : text);
      });
      li.append(line);
    }
    const hasMore = expandable.trim() !== '';
    const isExpanded = view.openRows.has(id);
    if (hasMore) {
      li.classList.toggle('open', isExpanded);
      li.append(element('small', 'expandable', isExpanded ? expandable : firstLine(expandable)));
    }
    if (hasMore || onSelect) {
      li.classList.add('can-press');
      li.setAttribute('role', 'button');
    }
    if (hasMore && !onSelect) li.setAttribute('aria-expanded', String(isExpanded));
    if (row.buttons.length) {
      const buttons = element('div', 'plugin-buttons');
      buttons.append(...row.buttons.map((button) => buttonItem(box, button, view)));
      li.append(buttons);
    }
    li.addEventListener('click', () => {
      // Whoever selects some of the text does not want to close it.
      if (!getSelection().isCollapsed) return;
      activate(box, row);
      leave();
    });
    return li;
  }

  function buttonItem(box, button, view) {
    const { label, key } = button;
    const item = element('button', '', label);
    item.dataset.label = label;
    // Not `disabled`, which would take the keyboard from it. `run` ignores it meanwhile.
    item.setAttribute('aria-disabled', String(view.running !== null));
    if (key) item.append(element('kbd', '', key.toUpperCase()));
    item.addEventListener('click', (e) => {
      e.stopPropagation();
      void run(box, button);
    });
    return item;
  }

  function activate(box, row) {
    if (row.onSelect) {
      void run(box, { label: row.title, action: row.onSelect, confirm: null });
      return;
    }
    if (!row.expandable.trim()) return;
    const view = views.get(box.id);
    const { openRows } = view;
    if (!openRows.delete(row.id)) openRows.add(row.id);
    // The row that was pressed stays in sight, not the end.
    view.isAtEnd = false;
    render();
    const rows = rowsOf(view);
    [...rows.children].find((li) => li.dataset.row === row.id)?.scrollIntoView({ block: 'nearest' });
    view.isAtEnd = showsEnd(rows);
  }

  async function run({ id, sessionId }, button) {
    const view = views.get(id);
    if (view.running !== null) return;
    view.running = button.label;
    view.message = '';
    render();
    const text = await api.runPluginAction(id, sessionId, button);
    view.running = null;
    view.message = text ?? '';
    render();
    if (!text) return;
    setTimeout(() => {
      if (view.message !== text) return;
      view.message = '';
      render();
    }, MESSAGE_MS);
  }

  // Where the keyboard starts in a box.
  function entryIn(section) {
    const isClosed = section.classList.contains('closed');
    const row = boxOf(section.dataset.plugin)?.panel?.followEnd ? 'li:last-child' : 'li';
    const entry = isClosed ? null : section.querySelector(`${row}, .plugin-buttons button`);
    return entry ?? section.querySelector('.plugin-toggle');
  }

  const hasFocus = () => column.contains(document.activeElement);

  // Into the first box that is open.
  function focus() {
    const sections = [...list.children];
    const section = sections.find((one) => !one.classList.contains('closed')) ?? sections[0];
    if (section) entryIn(section).focus();
  }

  function focusBox(section, step) {
    const sections = [...list.children];
    const index = (sections.indexOf(section) + step + sections.length) % sections.length;
    entryIn(sections[index]).focus();
  }

  function moveRow(section, to) {
    const rows = [...section.querySelectorAll('li')];
    const index = rows.indexOf(document.activeElement.closest('li'));
    rows[Math.max(0, Math.min(to(index, rows.length), rows.length - 1))]?.focus();
  }

  // From the row to its buttons and back, or through those of the box.
  function moveButton(section, step) {
    const row = document.activeElement.closest('li');
    const items = row ? [row, ...row.querySelectorAll('button')] : [...section.lastElementChild.children];
    items[items.indexOf(document.activeElement) + step]?.focus();
  }

  const moves = {
    ArrowUp: (section) => moveRow(section, (index) => index - 1),
    ArrowDown: (section) => moveRow(section, (index) => index + 1),
    Home: (section) => moveRow(section, () => 0),
    End: (section) => moveRow(section, (_index, count) => count - 1),
    ArrowLeft: (section) => moveButton(section, -1),
    ArrowRight: (section) => moveButton(section, 1),
    Escape: () => leave(),
  };

  function pressKey(id, e) {
    if (e.ctrlKey || e.altKey || e.metaKey) return;
    const { section } = views.get(id);
    const box = boxOf(id);
    const row = box?.panel?.rows.find((one) => one.id === document.activeElement.closest('li')?.dataset.row);
    const isOnRow = document.activeElement.matches('li');
    if (e.key === 'Tab') focusBox(section, e.shiftKey ? -1 : 1);
    else if (Object.hasOwn(moves, e.key)) moves[e.key](section);
    else if (e.key === 'Enter' && isOnRow) activate(box, row);
    else if (e.key === ' ' && isOnRow) {
      setOpen(id, false);
      section.querySelector('.plugin-toggle').focus();
    } else {
      const button = box?.isOpen && !e.repeat && buttonFor(box.panel, row, e.key.toLowerCase());
      if (!button) return;
      void run(box, button);
    }
    e.preventDefault();
  }

  // The width follows the pointer and is kept once it is let go.
  resizer.addEventListener('pointerdown', (e) => {
    resizer.setPointerCapture(e.pointerId);
    resizer.classList.add('dragging');
    const { right } = column.getBoundingClientRect();
    const widthAt = (x) => Math.round(Math.min(Math.max(right - x, minWidth), maxWidth, window.innerWidth / 2));
    const onMove = (move) => (column.style.width = `${widthAt(move.clientX)}px`);
    resizer.addEventListener('pointermove', onMove);
    resizer.addEventListener(
      'pointerup',
      (up) => {
        resizer.removeEventListener('pointermove', onMove);
        resizer.classList.remove('dragging');
        api.setPluginWidth(widthAt(up.clientX));
      },
      { once: true },
    );
  });

  return { show, handleEvent: boxes.handleEvent, focus, leave, hasFocus };
}
