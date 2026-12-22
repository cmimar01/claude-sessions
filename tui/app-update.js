const messages = require('../client/messages');

const busyStates = ['checking', 'downloading', 'installing'];

const endText = ({ version }) =>
  `Claude Sessions wird jetzt auf Version ${version} aktualisiert. ` +
  'Danach lässt sich die Terminal-Oberfläche wieder öffnen, und Enter setzt eine Session fort.';

// Everything about a new version of the app: what the list says, the question and the progress. `state.appUpdate` is
// null if the backend tells nothing of updates, and then nothing is offered. The end of this UI follows with the
// status `updating` of the connection.
function createAppUpdate({ client, ask, attempt, request }) {
  // A check in the background that has failed, for example without a network, is nobody's concern.
  let wantsToKnow = false;
  let isClosed = false;

  const current = () => client.state.appUpdate;
  const is = (state) => current()?.state === state;

  // The client only asks if sessions end. Here a single letter would then be enough to end this UI.
  function askWithoutSessions() {
    const { confirm, cancel } = messages.appUpdateQuestion(client.state);
    return ask({ message: messages.appUpdateLabel(current()), detail: '', confirm, cancel });
  }

  async function install() {
    wantsToKnow = true;
    let isUnexpected = false;
    if (!client.state.running.length) {
      if (!(await askWithoutSessions())) return;
      isUnexpected = true;
    }
    const installing = client.installAppUpdate({
      // Of tui/start.js too: both run with the Node.js that the installer replaces.
      pids: [process.pid, process.ppid],
      restart: false,
      confirm: () => ask(messages.appUpdateQuestion(client.state), { isUnexpected }),
    });
    // Another question comes after the download, when the user has long gone on.
    isUnexpected = true;
    try {
      await installing;
    } catch (error) {
      // Otherwise the state says it.
      if (!is('failed')) await attempt(() => Promise.reject(error));
    }
  }

  function check() {
    wantsToKnow = true;
    void request('check-app-update');
  }

  function notice() {
    if (isClosed || !current()) return null;
    const { version, message } = current();
    if (is('available')) {
      return { title: `Version ${version} ist da`, detail: '', keyHint: 'V aktualisiert', canClose: true };
    }
    const title = messages.appUpdateLabel(current());
    if (is('downloading') || is('installing')) return { title, detail: '' };
    if (is('failed') && wantsToKnow) return { title, detail: message ?? '', canClose: true };
    return null;
  }

  function handleChange(next, before) {
    if (next?.state !== before?.state || next?.version !== before?.version) isClosed = false;
    if (is('downloading') || is('installing')) wantsToKnow = true;
    if (is('available') || is('current')) wantsToKnow = false;
  }

  return {
    isAvailable: () => is('available'),
    install: () => void install(),
    // As in the window one entry does it all: it looks for a version, says what is going on and installs. Null if the
    // backend tells nothing of updates.
    entry: () =>
      current() && { label: messages.appUpdateLabel(current()), isAllowed: !busyStates.includes(current().state) },
    endText: () => endText(current()),
    check,
    notice,
    dismiss() {
      isClosed = true;
      wantsToKnow = false;
    },
    handleEvent(event, params, before) {
      if (event === 'app-update-changed') handleChange(params, before.appUpdate);
    },
  };
}

module.exports = { createAppUpdate };
