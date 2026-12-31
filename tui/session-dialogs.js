const messages = require('../client/messages');
const { findSession, isRunning } = require('../client/session-list');
const { menuEntries } = require('./actions');
const { createForm, createMenu } = require('./dialogs');
const { withoutEnd } = require('./path-completion');

// No plugin and no setting has such a name.
const PLUGIN_FOLDER = '/folder';
const ENABLED = '/enabled';
const folderFrom = (value) => withoutEnd(value.trim());
// With a space at the end, so that the next tag does not become a part of the last one.
const tagsText = ({ tags }) => (tags ?? []).map((tag) => `#${tag} `).join('');

// The dialogs behind the letters and what they ask of the backend. From the controller:
// - `open(dialog, options)`, `close(dialog)`, `isOpen(dialog)`, see there, and `ask(question, options)`, which resolves
//   to the answer, or to null if the question went away without one
// - `request(method, params)` and `attempt(run)` resolve to undefined if it has failed, which is then shown
// - `say(text)` for the footer, `openSession(id)`, `onChange`
// `desktop` is that of client/desktop.js, `copy(text)` puts a text into the clipboard, `appUpdate` see app-update.js.
function createSessionDialogs({
  client,
  open,
  close,
  isOpen,
  ask,
  request,
  attempt,
  say,
  openSession,
  onChange,
  desktop,
  copy,
  appUpdate,
}) {
  // What was typed for a new session when its form went away without the user.
  let draft = null;

  const listFolders = (path) => client.call('list-dir', { path }).catch(() => []);

  // What to say in the dialog if a call fails, null if there is nothing to say.
  function problemOf(error, field) {
    const failure = messages.failureNotice(error);
    return failure && { text: failure.detail, field };
  }

  function openForm({ onSubmit, sessionId, onDropped, ...definition }) {
    const form = createForm({
      ...definition,
      onSubmit: (...values) => onSubmit(form, ...values),
      onClose: () => close(form),
      onChange,
      listFolders,
      isOpen: () => isOpen(form),
    });
    open(form, { sessionId, onDropped: () => onDropped?.(form) });
  }

  // One after the other, then the form closes.
  async function save(form, calls) {
    try {
      for (const [method, params] of calls) await client.call(method, params);
    } catch (error) {
      return problemOf(error);
    }
    close(form);
    return null;
  }

  function newSession() {
    const kept = draft;
    const { name, note, cwd } = kept ?? { name: '', note: '', cwd: client.state.store.defaultCwd };
    draft = null;
    openForm({
      title: 'Neue Session',
      fields: [
        { name: 'name', label: 'Name oder Link', value: name },
        { name: 'note', label: 'Notiz (optional)', value: note },
        { name: 'cwd', label: 'Arbeitsverzeichnis', value: cwd, isPath: true },
      ],
      confirm: 'Starten',
      confirmHint: 'starten',
      onSubmit: create,
      onDropped: (form) => (draft = form.isChanged() ? form.values() : kept),
    });
  }

  async function create(form, values) {
    const [name, note] = [values.name.trim(), values.note.trim()];
    const cwd = folderFrom(values.cwd);
    if (!cwd) return { text: 'Eine Session braucht ein Arbeitsverzeichnis.', field: 'cwd' };
    let id;
    try {
      id = await client.call('create', { name, cwd, note });
    } catch (error) {
      return problemOf(error);
    }
    if (!id) return { text: messages.folderMissing(cwd), field: 'cwd' };
    if (!isOpen(form)) {
      // Esc has come too late to take it back.
      say(`«${findSession(client.state, id)?.name ?? name}» wurde noch angelegt`);
      return null;
    }
    close(form);
    openSession(id);
    return null;
  }

  function rename({ id, name: oldName }) {
    openForm({
      title: 'Umbenennen',
      sessionId: id,
      fields: [{ name: 'name', label: 'Name', value: oldName }],
      confirm: 'Speichern',
      confirmHint: 'speichern',
      onSubmit(form, { name }, changed) {
        const newName = name.trim();
        if (!newName) return { text: 'Eine Session braucht einen Namen.', field: 'name' };
        return save(form, changed.length && newName !== oldName ? [['rename', { id, name: newName }]] : []);
      },
    });
  }

  function editNote(session) {
    const { id } = session;
    openForm({
      title: 'Notiz und Tags',
      sessionId: id,
      fields: [
        { name: 'note', label: 'Notiz', value: session.note ?? '' },
        { name: 'tags', label: 'Tags', value: tagsText(session) },
      ],
      confirm: 'Speichern',
      confirmHint: 'speichern',
      onSubmit: (form, { note, tags }, changed) =>
        save(form, [
          ...(changed.includes('note') ? [['set-note', { id, note: note.trim() }]] : []),
          ...(changed.includes('tags') ? [['set-tags', { id, text: tags.trim() }]] : []),
        ]),
    });
  }

  function changeWorkingDirectory({ id, name, cwd: oldCwd }) {
    openForm({
      title: 'Arbeitsverzeichnis ändern',
      sessionId: id,
      fields: [{ name: 'cwd', label: 'Arbeitsverzeichnis', value: oldCwd, isPath: true }],
      confirm: 'Ändern',
      confirmHint: 'ändern',
      async onSubmit(form, values, changed) {
        const cwd = folderFrom(values.cwd);
        // It would restart the session for nothing.
        if (!changed.length || cwd === withoutEnd(oldCwd)) {
          close(form);
          return null;
        }
        const wasRunning = isRunning(client.state, id);
        try {
          await client.call('set-cwd', { id, cwd });
        } catch (error) {
          return problemOf(error, 'cwd');
        }
        close(form);
        say(wasRunning ? `«${name}» startet im neuen Arbeitsverzeichnis neu` : 'Arbeitsverzeichnis geändert');
        return null;
      },
    });
  }

  function editSettings() {
    const { store, canRunAsAdmin } = client.state;
    const { defaultCwd, bypassPermissions, runAsAdmin } = messages.settings;
    const entry = appUpdate.entry();
    const update = {
      label: () => appUpdate.entry()?.label ?? '',
      isAllowed: () => Boolean(appUpdate.entry()?.isAllowed),
      run: updateApp,
    };
    openForm({
      title: 'Einstellungen',
      fields: [
        { name: 'defaultCwd', label: defaultCwd.label, value: store.defaultCwd, isPath: true },
        {
          name: 'bypassPermissions',
          label: bypassPermissions.label,
          note: bypassPermissions.hint,
          isChecked: Boolean(store.bypassPermissions),
        },
        ...(canRunAsAdmin
          ? [{ name: 'runAsAdmin', label: runAsAdmin.label, note: runAsAdmin.hint, isChecked: Boolean(store.runAsAdmin) }]
          : []),
        ...(client.state.plugins?.length ? [{ label: () => 'Plugins…', isAllowed: () => true, run: showPlugins }] : []),
        ...(entry ? [update] : []),
      ],
      confirm: 'Speichern',
      confirmHint: 'speichern',
      onSubmit: (form, values, changed) =>
        save(form, [
          ...(changed.includes('defaultCwd') ? [['set-default-cwd', { cwd: folderFrom(values.defaultCwd) }]] : []),
          ...(changed.includes('bypassPermissions')
            ? [['set-bypass-permissions', { enabled: values.bypassPermissions }]]
            : []),
          ...(changed.includes('runAsAdmin') ? [['set-run-as-admin', { enabled: values.runAsAdmin }]] : []),
        ]),
    });
  }

  // Looks into the folder first, as a plugin can have come meanwhile.
  async function showPlugins() {
    const found = await request('scan-plugins');
    if (!found) return;
    const list = () => client.state.plugins;
    const menu = createMenu({
      title: 'Plugins',
      entries: () => [
        ...list().map(({ id, name, isEnabled }, index) => ({
          key: String(index + 1),
          name: id,
          label: `${isEnabled ? '[x]' : '[ ]'} ${name}`,
          isAllowed: true,
        })),
        { key: 'o', name: PLUGIN_FOLDER, label: 'Plugin-Ordner öffnen', isAllowed: true },
      ],
      onClose: () => close(menu),
      onChoose(name) {
        close(menu);
        const plugin = list().find(({ id }) => id === name);
        if (name === PLUGIN_FOLDER) void attempt(() => desktop.openFolder(found.folder));
        else if (plugin) editPlugin(plugin);
      },
    });
    open(menu);
  }

  function editPlugin(plugin) {
    const { id, name, description, problem, settings } = plugin;
    if (problem) {
      void ask({ title: name, message: problem, detail: '', confirm: null, cancel: 'Schliessen' });
      return;
    }
    openForm({
      title: name,
      fields: [
        { name: ENABLED, label: 'Eingeschaltet', note: description, isChecked: plugin.isEnabled },
        ...settings.map(({ name: setting, label, hint, type, value }) =>
          type === 'checkbox'
            ? { name: setting, label, note: hint, isChecked: value }
            : { name: setting, label, value },
        ),
      ],
      confirm: 'Speichern',
      confirmHint: 'speichern',
      async onSubmit(form, values, changed) {
        const calls = changed
          .filter((setting) => setting !== ENABLED)
          .map((setting) => ['set-plugin-setting', { plugin: id, name: setting, value: values[setting] }]);
        const wasSwitched = changed.includes(ENABLED);
        if (wasSwitched) calls.push(['set-plugin-enabled', { plugin: id, enabled: values[ENABLED] }]);
        const mustAsk = wasSwitched && values[ENABLED] && !plugin.isBuiltIn;
        if (!mustAsk) return save(form, calls);
        close(form);
        if (!(await ask(messages.enablePluginQuestion(plugin)))) return null;
        for (const [method, params] of calls) if ((await request(method, params)) === undefined) break;
        return null;
      },
    });
  }

  function updateApp() {
    if (appUpdate.isAvailable()) appUpdate.install();
    else appUpdate.check();
  }

  async function remove(session) {
    const { id, name } = session;
    if (!(await ask(messages.removeQuestion(session), { sessionId: id }))) return;
    if ((await request('remove', { id })) !== undefined) say(`«${name}» entfernt`);
  }

  async function copyResumeCommand({ id }) {
    const command = await request('resume-command', { id });
    if (!command) return;
    copy(command);
    say('Resume-Befehl kopiert');
  }

  const further = {
    'copy-resume': copyResumeCommand,
    'open-folder': ({ cwd }) => attempt(() => desktop.openFolder(cwd)),
    'open-link': ({ link }) => attempt(() => desktop.openLink(link)),
    stop({ id, name }) {
      say(`«${name}» wird beendet`);
      return request('stop', { id });
    },
    'set-cwd': changeWorkingDirectory,
    'restart-outdated'() {
      say('Veraltete Sessions starten neu');
      return request('restart-outdated');
    },
    remove,
  };

  function showMenu({ id, name }) {
    const menu = createMenu({
      title: name,
      // Anew each time, since claude can end meanwhile.
      entries: () => menuEntries(client.state, id),
      onClose: () => close(menu),
      onChoose(action) {
        close(menu);
        void further[action](findSession(client.state, id));
      },
    });
    open(menu, { sessionId: id });
  }

  // Starts commands from a text of a session as a new one, after the user has seen all of them.
  async function launchFromText(id, text) {
    const plan = await request('launch-plan', { id, text });
    if (plan === undefined) return;
    if (!plan) {
      await ask({ ...messages.noClaudeLine, confirm: null, cancel: 'Schliessen' }, { isUnexpected: true });
      return;
    }
    const question = { ...messages.launchQuestion(plan), isWide: true };
    if (!(await ask(question, { sessionId: id, isUnexpected: true }))) return;
    const launchedId = await request('launch', { id, plan });
    if (launchedId) openSession(launchedId);
  }

  return { newSession, rename, editNote, editSettings, showMenu, launchFromText };
}

module.exports = { createSessionDialogs };
