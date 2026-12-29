const fs = require('fs');
const path = require('path');
const { isWebUrl } = require('../link');
const { createCaller } = require('./caller');
const { checkPanel, components } = require('./components');
const { pluginError } = require('./error');
const { findPlugins, isValueOf } = require('./manifest');
const { createPluginProcess } = require('./process');

const VIEW_TIMEOUT_MS = 30000;
const ACTION_TIMEOUT_MS = 2 * 60000;
const RESTART = '$restart';
const sessionFields = ['id', 'name', 'cwd', 'link', 'tags', 'note', 'archived'];

const forPlugin = (session) =>
  Object.fromEntries(sessionFields.filter((name) => session[name] !== undefined).map((name) => [name, session[name]]));

// Drawn like every other box, so that no UI needs to know more of a broken plugin.
function problemPanel({ name }, problem) {
  const { panel, button, action } = components;
  const restart = button('Neu starten', action(RESTART), { key: 'r' });
  return checkPanel(panel({ title: `${name} (Fehler)`, empty: problem, buttons: [restart] }));
}

const textOrNull = (value) => (typeof value === 'string' && value ? value : null);

function resultOf(result, openSession = null) {
  const { message, openLink, openFolder } = result ?? {};
  return { message: textOrNull(message), openLink: textOrNull(openLink), openFolder: textOrNull(openFolder), openSession };
}

// The plugins with their settings, and what their boxes show. Those in `builtIns` as { manifest, create } come with the
// app and are on until the user switches them off. Those in the folder of the user run in processes of their own, and
// nothing of them runs before they are switched on.
function createPlugins({
  store,
  dataDir,
  homeDir,
  env,
  emit,
  createSession,
  log,
  logOutput = () => {},
  builtIns = [],
  viewTimeoutMs = VIEW_TIMEOUT_MS,
  actionTimeoutMs = ACTION_TIMEOUT_MS,
}) {
  const folder = path.join(dataDir, 'plugins');
  const builtInIds = new Set(builtIns.map(({ manifest }) => manifest.id));
  let definitions = [];
  // What runs, by id, as { runner, problem }. With a `problem` it has ended by itself.
  const running = new Map();

  const kept = (id) => store.state.plugins?.[id] ?? {};
  const isEnabled = ({ id, problem }) => !problem && (kept(id).enabled ?? builtInIds.has(id));

  function keep(id, changes) {
    store.setOptions({ plugins: { ...store.state.plugins, [id]: { ...kept(id), ...changes } } });
  }

  function find(id) {
    const definition = definitions.find((one) => one.id === id);
    if (!definition) throw pluginError(`Das Plugin «${id}» gibt es nicht mehr.`);
    return definition;
  }

  function settingsOf({ id, settings }) {
    const values = kept(id).settings ?? {};
    const valueOf = ({ name, type, default: preset }) => (isValueOf[type](values[name]) ? values[name] : preset);
    return Object.fromEntries(settings.map((setting) => [setting.name, valueOf(setting)]));
  }

  // One that the user has just switched on wants to be seen, the history of the skills was always closed at first.
  function openStates({ id }) {
    const open = kept(id).open ?? {};
    const preset = !builtInIds.has(id);
    return { gui: open.gui ?? preset, tui: open.tui ?? preset };
  }

  function list() {
    return definitions.map((definition) => {
      const { id, name, description, scope, settings, problem } = definition;
      const values = settingsOf(definition);
      return {
        id,
        name,
        description,
        scope,
        problem,
        isBuiltIn: builtInIds.has(id),
        isEnabled: isEnabled(definition),
        isOpen: openStates(definition),
        settings: settings.map((setting) => ({ ...setting, value: values[setting.name] })),
      };
    });
  }

  const reportList = () => emit('plugins-changed', { plugins: list() });
  // `id` is the session it is about, null for all.
  const reportChange = (plugin, id = null) => emit('plugin-changed', { plugin, id });

  function createBuiltIn({ id }) {
    const caller = createCaller(builtIns.find(({ manifest }) => manifest.id === id).create());
    return { call: (method, params) => caller[method](params), stop: () => {} };
  }

  function start(definition) {
    const { id, dir } = definition;
    const entry = { runner: null, problem: null };
    running.set(id, entry);
    if (builtInIds.has(id)) {
      entry.runner = createBuiltIn(definition);
      return;
    }
    const onExit = (reason) => {
      entry.problem = reason;
      log(`Plugin ${id} hat sich beendet`);
      if (running.get(id) === entry) reportChange(id);
    };
    try {
      entry.runner = createPluginProcess({
        dir,
        env,
        cwd: homeDir,
        onOutput: (text) => logOutput(`${id}: ${text}`),
        onRefresh: () => reportChange(id),
        onExit,
      });
    } catch (error) {
      onExit(error.message);
    }
  }

  function stopOne(id) {
    running.get(id)?.runner?.stop();
    running.delete(id);
  }

  function settle() {
    const wanted = new Set(definitions.filter(isEnabled).map(({ id }) => id));
    [...running.keys()].filter((id) => !wanted.has(id)).forEach(stopOne);
    definitions.filter(({ id }) => wanted.has(id) && !running.has(id)).forEach(start);
  }

  // Looks again what is in the folder, and makes it for whoever wants to put something in there.
  function scan() {
    fs.mkdirSync(folder, { recursive: true });
    read();
    reportList();
    return { folder };
  }

  function read() {
    const found = findPlugins(folder).filter(({ id }) => !builtInIds.has(id));
    definitions = [...builtIns.map(({ manifest }) => ({ ...manifest, dir: null, problem: null })), ...found];
    settle();
  }

  function contextOf(definition, id) {
    const session = definition.scope === 'session' && id !== null ? store.find(id) : undefined;
    return {
      session: session ? forPlugin(session) : null,
      sessions: store.state.sessions.map(forPlugin),
      settings: settingsOf(definition),
    };
  }

  function runningEntry(definition) {
    const entry = running.get(definition.id);
    if (!entry) throw pluginError(`Das Plugin «${definition.name}» ist ausgeschaltet.`);
    return entry;
  }

  async function view({ plugin, id }) {
    const definition = find(plugin);
    const entry = runningEntry(definition);
    if (entry.problem) return problemPanel(definition, entry.problem);
    try {
      return checkPanel(await entry.runner.call('view', contextOf(definition, id), viewTimeoutMs));
    } catch (error) {
      // The session or the plugin can have gone meanwhile.
      if (error.code === 'unknown-session') throw error;
      return problemPanel(definition, error.message);
    }
  }

  // What an action wants to be started, as { cwd, name, link, prompt }. Gives the id of the session, which the UI opens.
  function startSession(wanted) {
    const [cwd, name, link, prompt] = ['cwd', 'name', 'link', 'prompt'].map((field) => textOrNull(wanted[field]));
    if (!cwd) throw new Error('newSession braucht cwd.');
    if (link && !isWebUrl(link)) throw new Error(`newSession bekam mit «${link}» keinen Link.`);
    const created = createSession({ cwd, name, link, prompt });
    if (!created) throw new Error(`Ordner nicht gefunden: ${cwd}`);
    return created;
  }

  // The id of the session that the UI opens: a new one, or one that is there.
  function sessionToOpen({ newSession, openSession }) {
    if (newSession) return startSession(newSession);
    const id = textOrNull(openSession);
    if (!id) return null;
    const session = store.find(id);
    if (!session) throw new Error('Diese Session gibt es nicht mehr.');
    if (session.archived) throw new Error(`«${session.name}» ist archiviert.`);
    return id;
  }

  async function run({ plugin, id, action, value }) {
    const definition = find(plugin);
    const entry = runningEntry(definition);
    if (action === RESTART) {
      stopOne(plugin);
      start(definition);
      reportChange(plugin);
      return resultOf(null);
    }
    try {
      const params = { ...contextOf(definition, id), action, value };
      const result = await entry.runner.call('run', params, actionTimeoutMs);
      return resultOf(result, sessionToOpen(result ?? {}));
    } catch (error) {
      throw pluginError(`${definition.name}: ${error.message}`);
    } finally {
      reportChange(plugin);
    }
  }

  function setEnabled({ plugin, enabled }) {
    const { problem } = find(plugin);
    if (enabled && problem) throw pluginError(problem);
    keep(plugin, { enabled });
    settle();
    reportList();
  }

  function setOpen({ plugin, ui, open }) {
    keep(plugin, { open: { ...openStates(find(plugin)), [ui]: open } });
    reportList();
  }

  function setSetting({ plugin, name, value }) {
    const setting = find(plugin).settings.find((one) => one.name === name);
    if (!setting || !isValueOf[setting.type](value)) throw pluginError(`Die Einstellung ${name} passt nicht.`);
    keep(plugin, { settings: { ...kept(plugin).settings, [name]: value } });
    reportList();
    reportChange(plugin);
  }

  // After everything that claude has done in a session.
  function noteProgress(id) {
    definitions
      .filter((definition) => definition.refreshAfterTools && running.has(definition.id))
      .forEach(({ id: plugin, scope }) => reportChange(plugin, scope === 'session' ? id : null));
  }

  function takeOverOldOptions() {
    const { skillHistoryShown, skillHistoryWidth, plugins, pluginWidth } = store.state;
    if (skillHistoryShown === undefined && skillHistoryWidth === undefined) return;
    store.setOptions({
      skillHistoryShown: undefined,
      skillHistoryWidth: undefined,
      pluginWidth: pluginWidth ?? skillHistoryWidth,
      plugins: { 'skill-history': { open: { gui: false, tui: false, ...skillHistoryShown } }, ...plugins },
    });
  }

  takeOverOldOptions();
  read();

  return {
    list,
    scan,
    view,
    run,
    setEnabled,
    setOpen,
    setSetting,
    noteProgress,
    stop: () => [...running.keys()].forEach(stopOne),
  };
}

module.exports = { createPlugins };
