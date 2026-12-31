const { contextBridge, ipcRenderer } = require('electron');

const request = (method, params) => ipcRenderer.invoke('request', method, params);

// What asks the backend resolves to undefined if it has failed. The window then gets the event `failure`.
contextBridge.exposeInMainWorld('api', {
  setDefaultCwd: (cwd) => request('set-default-cwd', { cwd }),
  setBypassPermissions: (enabled) => request('set-bypass-permissions', { enabled }),
  setRunAsAdmin: (enabled) => request('set-run-as-admin', { enabled }),
  setSoftTerminal: (enabled) => request('set-soft-terminal', { enabled }),
  create: ({ name, cwd, note }) => request('create', { name, cwd, note }),
  rename: (id, name) => request('rename', { id, name }),
  setNote: (id, note) => request('set-note', { id, note }),
  setTags: (id, text) => request('set-tags', { id, text }),
  attach: (id, cols, rows) => ipcRenderer.invoke('attach', { id, cols, rows }),
  view: (id, focused) => request('view', { id, focused }),
  markWaiting: (id) => request('mark-waiting', { id }),
  write: (id, data) => request('write', { id, data }),
  pasteImage: (id) => request('paste-image', { id }),
  resize: (id, cols, rows) => request('resize', { id, cols, rows }),
  promptHistory: (id) => request('prompt-history', { id }),
  findFile: (id, candidates) => request('find-file', { id, candidates }),
  pluginView: (plugin, id) => request('plugin-view', { plugin, id }),
  setPluginOpen: (plugin, open) => request('set-plugin-open', { plugin, ui: 'gui', open }),
  setPluginSetting: (plugin, name, value) => request('set-plugin-setting', { plugin, name, value }),
  setPluginWidth: (width) => request('set-plugin-width', { width }),
  scanPlugins: () => request('scan-plugins'),
  // Both may ask the user before.
  runPluginAction: (plugin, id, button, inputCount) =>
    ipcRenderer.invoke('plugin-action', { plugin, id, button, inputCount }),
  setPluginEnabled: (plugin, enabled) => ipcRenderer.invoke('set-plugin-enabled', plugin, enabled),
  openPluginFolder: () => ipcRenderer.send('open-plugin-folder'),
  updateTools: () => request('update-tools'),
  readClipboard: () => ipcRenderer.invoke('read-clipboard'),
  writeClipboard: (text) => ipcRenderer.send('write-clipboard', text),
  openExternal: (url) => ipcRenderer.send('open-external', url),
  openFile: (id, candidates) => ipcRenderer.send('open-file', id, candidates),
  openImage: (id, imageNumber) => ipcRenderer.send('open-image', id, imageNumber),
  pickFolder: (startPath) => ipcRenderer.invoke('pick-folder', startPath),
  showContextMenu: (id) => ipcRenderer.send('context-menu', id),
  launchFromSelection: (id, text) => ipcRenderer.send('launch-from-selection', id, text),
  setAttentionCount: (counts, dataUrl) => ipcRenderer.send('attention-count', counts, dataUrl),
  checkAppUpdate: () => request('check-app-update'),
  installAppUpdate: () => ipcRenderer.send('install-app-update'),
  retryConnection: () => ipcRenderer.send('retry-connection'),
  endEverything: () => ipcRenderer.send('end-everything'),
  onEvent: (callback) => ipcRenderer.on('event', (_e, event, params) => callback(event, params)),
  // After `onEvent`: the first events with the current state follow.
  ready: () => ipcRenderer.send('ready'),
});
