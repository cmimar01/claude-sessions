// Runs the real app without disturbing whoever works on this computer: the window stays hidden, and what would flash,
// ring, notify, ask or change the clipboard is only recorded. The test asks for it and answers over the IPC channel.
const childProcess = require('child_process');
const { EventEmitter } = require('events');
const fs = require('fs');
const Module = require('module');
const path = require('path');
const electron = require('electron');
const { version } = require('../../package.json');

const root = path.join(__dirname, '..', '..');
const calls = [];
const dialogs = [];
const notifications = [];
let menu = [];
let windowHasFocus = true;
let clipboardContent = { text: '', hasImage: false };
let win;

function record(name) {
  return (...args) => {
    calls.push([name, ...args]);
  };
}

function HiddenWindow(options) {
  const webPreferences = { ...options.webPreferences, backgroundThrottling: false };
  win = new electron.BrowserWindow({ ...options, webPreferences, show: false, skipTaskbar: true });
  Object.assign(win, {
    show: record('show'),
    showInactive: record('showInactive'),
    restore: record('restore'),
    moveTop: record('moveTop'),
    flashFrame: record('flashFrame'),
    setOverlayIcon: (image, text) => record('setOverlayIcon')(Boolean(image), text),
    isFocused: () => windowHasFocus,
    focus: () => {
      record('focus')();
      windowHasFocus = true;
      win.emit('focus');
    },
  });
  return win;
}

// Stays open until the test answers it.
function askTest(kind) {
  return (_parent, options) => new Promise((resolve) => dialogs.push({ kind, options, resolve }));
}

class SilentNotification extends EventEmitter {
  static isSupported() {
    return true;
  }

  constructor(options) {
    super();
    this.options = options;
  }

  show() {
    record('notification')(this.options);
    notifications.push(this);
    // Not at once: only the real one knows when Windows has taken it over.
    setTimeout(() => this.emit('show'), 20);
  }
}

// Finds nothing by itself, the test sends its events.
const autoUpdater = Object.assign(new EventEmitter(), {
  autoInstallOnAppQuit: true,
  checkForUpdatesAndNotify: async () => null,
  quitAndInstall: () => {
    record('quitAndInstall')();
    electron.app.quit();
  },
});

const handlers = new Map();
const { ipcMain } = electron;
const handle = ipcMain.handle.bind(ipcMain);
ipcMain.handle = (channel, handler) => {
  handlers.set(channel, handler);
  handle(channel, handler);
};

const stubs = {
  BrowserWindow: HiddenWindow,
  Notification: SilentNotification,
  dialog: { showMessageBox: askTest('message'), showOpenDialog: askTest('folder') },
  clipboard: {
    readText: async () => clipboardContent.text,
    has: async () => clipboardContent.hasImage,
    writeText: (text) => {
      clipboardContent = { text, hasImage: false };
      record('writeText')(text);
    },
  },
  shell: {
    beep: record('beep'),
    showItemInFolder: record('showItemInFolder'),
    openExternal: async (url) => record('openExternal')(url),
    openPath: async (target) => {
      record('openPath')(target);
      return '';
    },
  },
  Menu: {
    buildFromTemplate: (template) => ({ popup: () => (menu = template) }),
  },
};

// Both come from the folder of the script that Electron starts, which is this one.
electron.app.setAppPath(root);
electron.app.getVersion = () => version;
const electronForApp = new Proxy(electron, { get: (target, name) => stubs[name] ?? target[name] });
const load = Module._load;
Module._load = function (request, ...rest) {
  if (request === 'electron') return electronForApp;
  if (request === 'electron-updater') return { autoUpdater };
  return load.call(this, request, ...rest);
};

const commands = {
  calls: () => calls,
  title: () => win.getTitle(),
  dialog: () => dialogs[0] && { kind: dialogs[0].kind, options: dialogs[0].options },
  answerDialog: (answer) => dialogs.shift().resolve(answer),
  menu: () => menu.map(({ label, enabled = true, visible = true, type }) => ({ label, enabled, visible, type })),
  clickMenu: (label) => void menu.find((item) => item.label === label).click(),
  clickNotification: () => void notifications.at(-1).emit('click'),
  setFocused: (isFocused) => {
    windowHasFocus = isFocused;
    // Input over the DevTools protocol has given it the focus.
    if (!isFocused) win.blurWebView();
  },
  setClipboard: (content) => {
    clipboardContent = { text: '', hasImage: false, ...content };
  },
  sendUpdaterEvent: (event, params) => void autoUpdater.emit(event, params),
  // As a window could do that no longer runs our code.
  requestFromWindow: async (method, params) => {
    try {
      return { answer: await handlers.get('request')({}, method, params) };
    } catch (error) {
      return { refused: error.message };
    }
  },
  closeWindow: () => void setImmediate(() => win.close()),
};

// For what happens while the app ends and can no longer be asked.
electron.app.on('quit', () => {
  record('installsOnQuit')(autoUpdater.autoInstallOnAppQuit);
  fs.writeFileSync(path.join(process.env.GUI_REPORT_DIR, 'calls.json'), JSON.stringify(calls));
});

// Whatever becomes of the app, the test can end the backends that it has started.
const { spawn } = childProcess;
childProcess.spawn = (...args) => {
  const child = spawn(...args);
  if (child.pid) fs.appendFileSync(path.join(process.env.GUI_REPORT_DIR, 'pids'), `${JSON.stringify({ pid: child.pid, at: Date.now() })}\n`);
  return child;
};

process.on('message', async ({ id, command, args }) => {
  process.send({ id, result: await commands[command](...args) });
});

require(path.join(root, 'main.js'));
