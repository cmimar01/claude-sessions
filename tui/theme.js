const colors = {
  focus: '#61d6d6',
  secondary: '#767676',
  hint: '#f9f1a5',
  permission: '#e74856',
  waiting: '#ff9d4d',
  running: '#16c60c',
  busy: '#f9f1a5',
  text: '#cccccc',
  name: '#f2f2f2',
  bar: '#2b2b2b',
  selection: '#2f5f86',
};

const styles = {
  focus: { fg: colors.focus },
  border: { fg: colors.secondary },
  secondary: { fg: colors.secondary },
  hint: { fg: colors.hint },
  text: { fg: colors.text },
  name: { fg: colors.name },
  title: { fg: colors.name, bold: true },
  permission: { fg: colors.permission },
  waiting: { fg: colors.waiting },
  running: { fg: colors.running },
  // Text that is selected, whatever its own colours are.
  selection: { fg: colors.name, bg: colors.selection },
  // What is typed into a dialog.
  field: { fg: colors.name, bg: colors.bar },
};

// By the states of session-list.js.
const marks = {
  permission: { char: '■', style: styles.permission },
  busy: { char: '●', style: { fg: colors.busy } },
  attention: { char: '◆', style: styles.waiting },
  running: { char: '●', style: { fg: colors.running } },
};
const outdatedMark = { char: '↻', style: styles.waiting };

const onBar = (style) => ({ ...style, bg: colors.bar });

module.exports = { marks, onBar, outdatedMark, styles };
