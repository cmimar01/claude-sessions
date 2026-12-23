const { SWITCH_COLS } = require('./dialog-box');
const { completePath, folderOf } = require('./path-completion');
const { createTextField } = require('./text-field');

// What stands in the middle of the screen and gets all keys until it closes. Every dialog has
// - `type(char)`, `pressKey(event)`, `paste(text)` for what the user does. `takesText()` says that characters go into a
//   text and mean nothing else
// - `click(control, { column, isText })` for the row or button that `view()` gives this `control`
// - `cancel()` as Esc and Ctrl+C do it: closes without changing anything
// - `view()` for the drawing: { title, rows, buttons, hints, isWide, scroll }, see dialog-box.js
// A dialog closes itself with `onClose`, and asks for a new drawing with `onChange` if it changes later than its input.

const DEFAULT_TITLE = 'Claude Sessions';
const noText = { takesText: () => false, paste: () => {} };

const movedIn = (index, step, count) => (index + step + count) % count;

// `fields` are
// - { name, label, value, isPath }: a text, a path is completed with Tab from `listFolders(folder)`
// - { name, label, note, isChecked }: a switch
// - { label(), isAllowed(), run() }: something to do that does not belong to the values
// `onSubmit(values, changed)` gets the values and the names of those that are not as before. It closes the dialog
// itself, or resolves to what is wrong as { text, field }. `isOpen()` tells whether the form has not gone meanwhile.
function createForm({
  title,
  fields,
  confirm,
  confirmHint,
  onSubmit,
  onClose,
  onChange,
  listFolders,
  isOpen = () => true,
}) {
  const items = fields.map((field) => ({
    ...field,
    ...(field.value !== undefined && { text: createTextField(field.value) }),
  }));
  items.forEach((item) => (item.before = valueOf(item)));
  const buttons = [
    { label: confirm, run: submit },
    { label: 'Abbrechen', run: onClose },
  ];
  const controls = [...items, ...buttons];
  let focus = 0;
  let isSubmitting = false;
  let problem = null;
  // The names that are possible for the path, as long as nothing else is typed.
  let names = [];
  // Until the names for the path have come, unless nobody needs them any more.
  let completing = null;

  function valueOf({ text, isChecked }) {
    return text ? text.value : isChecked;
  }

  const focused = () => controls[focus];

  const changedNames = () =>
    items.filter((item) => item.name && valueOf(item) !== item.before).map(({ name }) => name);

  function forgetNames() {
    names = [];
    completing = null;
  }

  function changed() {
    problem = null;
    forgetNames();
  }

  function move(step) {
    forgetNames();
    focus = movedIn(focus, step, controls.length);
  }

  function setFocus(name) {
    const index = items.findIndex((item) => item.name === name);
    if (index !== -1) focus = index;
  }

  async function submit() {
    isSubmitting = true;
    // Enter was meant for the path that Tab gives. Until then nothing has been sent, so it can be taken back.
    await completing;
    if (!isOpen()) return;
    problem = (await onSubmit(values(), changedNames())) ?? null;
    isSubmitting = false;
    if (problem) setFocus(problem.field);
    onChange();
  }

  function complete({ text }, found) {
    const path = text.value;
    const completed = found && completePath(path, found);
    const isNew = completed && (completed.value !== path || completed.names.length > 0);
    if (!isNew) {
      if (!isSubmitting) move(1);
    } else {
      problem = null;
      if (completed.value !== path) text.set(completed.value);
      ({ names } = completed);
    }
  }

  function askForNames(item) {
    const folder = folderOf(item.text.value);
    const asked = Promise.resolve(folder && listFolders(folder)).then((found) => {
      if (completing !== asked) return;
      completing = null;
      complete(item, found);
      onChange();
    });
    completing = asked;
  }

  function pressTab(isBack) {
    const item = focused();
    // The names are there, so another Tab has nothing to add.
    if (isBack || !item.isPath || names.length) move(isBack ? -1 : 1);
    else if (!completing) askForNames(item);
  }

  function pressEnter() {
    const { run, isAllowed } = focused();
    if (!run) void submit();
    else if (isAllowed?.() ?? true) void run();
  }

  function pressKey(event) {
    if (isSubmitting) return;
    const { name, shift } = event;
    const item = focused();
    const isButton = buttons.includes(item);
    if (name === 'tab') pressTab(shift);
    else if (name === 'enter') pressEnter();
    else if (name === 'up') move(-1);
    else if (name === 'down') move(1);
    else if (isButton && (name === 'left' || name === 'right')) {
      focus = items.length + movedIn(buttons.indexOf(item), name === 'left' ? -1 : 1, buttons.length);
    } else if (name === 'space' && item.isChecked !== undefined) type(' ');
    else if (item.text) {
      const { value } = item.text;
      item.text.pressKey(event);
      if (item.text.value !== value) changed();
    }
  }

  function type(char) {
    if (isSubmitting) return;
    const item = focused();
    if (item.text) {
      item.text.insert(char);
      changed();
    } else if (item.isChecked !== undefined && char === ' ') item.isChecked = !item.isChecked;
  }

  // `isText` says that `column` is one of the text and not of its label.
  function click(control, { column, isText }) {
    if (isSubmitting) return;
    if (control !== focus) forgetNames();
    focus = control;
    const { text, isChecked } = focused();
    if (!text && isChecked === undefined) pressEnter();
    else if (!text) type(' ');
    else if (isText) text.moveToColumn(column);
  }

  const problemRow = () => ({ kind: 'text', text: problem.text, style: 'problem' });

  function belowPath(isFocused, wrong) {
    if (names.length && isFocused) return [{ kind: 'names', names }];
    return wrong.length ? wrong : [{ kind: 'text', text: 'Tab vervollständigt den Pfad', style: 'secondary' }];
  }

  // The rows with `isInFocus` stay visible if there is not enough room.
  function rowsOf(item, index) {
    const isFocused = index === focus;
    const wrong = problem?.field && problem.field === item.name ? [problemRow()] : [];
    if (item.run) return [{ kind: 'entry', label: item.label(), isAllowed: item.isAllowed(), isFocused }];
    if (!item.text) {
      const { label, isChecked, note } = item;
      const explained = { kind: 'text', text: note, style: 'secondary', indent: SWITCH_COLS };
      return [{ kind: 'switch', label, isChecked, isFocused }, explained, ...wrong];
    }
    const below = item.isPath ? belowPath(isFocused, wrong) : wrong;
    return [{ kind: 'field', label: item.label, field: item.text, isFocused }, ...below];
  }

  function rows() {
    const general = problem && !problem.field ? [{ ...problemRow(), isInFocus: true }] : [];
    const inFocus = general.length ? -1 : Math.min(focus, items.length - 1);
    const blocks = items.map((item, index) => {
      const isInFocus = index === inFocus;
      return rowsOf(item, index).map((row) => ({ ...row, isInFocus, control: index }));
    });
    return [...blocks, general]
      .filter((block) => block.length)
      .flatMap((block, index) => (index ? [{ kind: 'gap' }, ...block] : block));
  }

  function enterHint() {
    if (isSubmitting && completing) return 'wartet auf den Pfad…';
    if (focused() === buttons[1]) return 'abbrechen';
    return focused().isAllowed ? 'ausführen' : confirmHint;
  }

  function values() {
    return Object.fromEntries(items.filter(({ name }) => name).map((item) => [item.name, valueOf(item)]));
  }

  return {
    takesText: () => Boolean(focused().text),
    type,
    paste: (text) => focused().text && type(text),
    pressKey,
    click,
    cancel: onClose,
    values,
    isChanged: () => changedNames().length > 0,
    view: () => ({
      title,
      rows: rows(),
      buttons: buttons.map(({ label }, index) => {
        const control = items.length + index;
        return { label, control, isSelected: focus === control };
      }),
      hints: [
        ...(items.length > 1 ? [['Tab', 'nächstes Feld']] : []),
        ['Enter', enterHint()],
        ['Esc', 'abbrechen'],
      ],
    }),
  };
}

// `question` as in client/messages.js, without `confirm` there is nothing to answer. The safe answer is selected.
// `onAnswer(isYes)` is called once, and closes the dialog.
function createQuestion({ title = DEFAULT_TITLE, message, detail, confirm, cancel, isWide = false, onAnswer }) {
  const answers = [
    ...(confirm ? [{ label: confirm, key: 'j', isYes: true }] : []),
    { label: cancel, ...(confirm && { key: 'n' }), isYes: false },
  ];
  let selected = answers.length - 1;
  let scroll = 0;
  const move = (step) => (selected = movedIn(selected, step, answers.length));

  return {
    ...noText,
    type(char) {
      const answer = answers.find(({ key }) => key === char.toLowerCase());
      if (answer) onAnswer(answer.isYes);
    },
    // `mostScroll` is how many lines are hidden in all.
    pressKey({ name, shift }, { mostScroll, page }) {
      const steps = { up: -1, down: 1, pageup: -page, pagedown: page, home: -mostScroll, end: mostScroll };
      if (name === 'enter') onAnswer(answers[selected].isYes);
      else if (name === 'left' || (name === 'tab' && shift)) move(-1);
      else if (name === 'right' || name === 'tab') move(1);
      else if (mostScroll > 0 && name in steps) scroll = Math.max(0, Math.min(scroll + steps[name], mostScroll));
      else if (name === 'up' || name === 'down') move(steps[name]);
    },
    click: (control) => onAnswer(answers[control].isYes),
    cancel: () => onAnswer(false),
    view: () => ({
      title,
      isWide,
      scroll,
      rows: [
        { kind: 'text', text: message, style: 'name' },
        ...(detail ? [{ kind: 'gap' }, { kind: 'text', text: detail, style: 'text' }] : []),
      ],
      buttons: answers.map(({ label, key }, index) => ({ label, key, control: index, isSelected: index === selected })),
      hints: [
        ...(confirm ? [['←→', 'wählen']] : []),
        ['Enter', confirm ? 'bestätigen' : 'schliessen'],
        ...(confirm ? [['Esc', 'abbrechen']] : []),
      ],
      scrollHint: ['↑↓', 'blättern'],
    }),
  };
}

// `entries()` gives { key, name, label, isAllowed } as they are now. `onChoose(name)` closes the dialog too.
function createMenu({ title, entries, onChoose, onClose }) {
  let selected = Math.max(0, entries().findIndex(({ isAllowed }) => isAllowed));

  function move(step) {
    const now = entries();
    let index = selected;
    do index = movedIn(index, step, now.length);
    while (!now[index].isAllowed && index !== selected);
    selected = index;
  }

  const choose = (entry) => entry?.isAllowed && onChoose(entry.name);

  return {
    ...noText,
    type: (char) => choose(entries().find(({ key }) => key === char.toLowerCase())),
    pressKey({ name, shift }) {
      if (name === 'enter') choose(entries()[selected]);
      else if (name === 'up' || (name === 'tab' && shift)) move(-1);
      else if (name === 'down' || name === 'tab') move(1);
    },
    click: (control) => choose(entries()[control]),
    cancel: onClose,
    view: () => ({
      title,
      rows: entries().map((entry, index) => {
        const isFocused = index === selected;
        return { ...entry, kind: 'entry', control: index, isFocused, isInFocus: isFocused };
      }),
      buttons: [],
      hints: [['↑↓', 'wählen'], ['Enter', 'ausführen'], ['Esc', 'schliessen']],
    }),
  };
}

module.exports = { createForm, createMenu, createQuestion };
