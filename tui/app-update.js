// Everything about a new version of the app: what the list says, the question, the progress and the end of this UI.
// The backend tells the state as { state, installed, version, percent, message }. One that does not know about updates
// tells nothing, and then nothing is offered.

const labels = {
  idle: ({ installed }) => `v${installed} · Nach Updates suchen`,
  checking: ({ installed }) => `v${installed} · Suche Update…`,
  current: ({ installed }) => `v${installed} · aktuell`,
  available: ({ version }) => `Auf ${version} aktualisieren…`,
  downloading: ({ version, percent = 0 }) => `Update ${version} wird geladen (${percent} %)`,
  installing: ({ version }) => `Update ${version} wird installiert…`,
  failed: ({ installed }) => `v${installed} · Update-Suche fehlgeschlagen`,
};
const busyStates = ['checking', 'downloading', 'installing'];

function updateQuestion({ version }, { running, busy }) {
  const detail =
    `${running.length} Session(s) laufen, ${busy.length} davon arbeiten. ` +
    'Das Update beendet sie und bricht laufende Antworten ab. Danach lassen sich alle Sessions fortsetzen.';
  return {
    message: `Version ${version} ist da. Client und Backend jetzt aktualisieren?`,
    detail: running.length ? detail : '',
    confirm: 'Aktualisieren',
    cancel: 'Abbrechen',
  };
}

const endText = (version) =>
  `Claude Sessions wird jetzt auf Version ${version} aktualisiert. ` +
  'Danach lässt sich die Terminal-Oberfläche wieder öffnen, und Enter setzt eine Session fort.';

// `leave(text)` ends this UI, which has to be gone before the files are replaced.
function createAppUpdate({ client, ask, request, leave }) {
  let update = null;
  // A check in the background that has failed, for example without a network, is nobody's concern.
  let wantsToKnow = false;
  let isClosed = false;

  const isKnown = () => Boolean(update && labels[update.state]);
  const is = (state) => update?.state === state;

  function setUpdate(next) {
    const isSame = next?.state === update?.state && next?.version === update?.version;
    if (!isSame) isClosed = false;
    if (['downloading', 'installing'].includes(next?.state)) wantsToKnow = true;
    if (['available', 'current'].includes(next?.state)) wantsToKnow = false;
    update = next ?? null;
    if (is('installing')) leave(endText(update.version));
  }

  async function install() {
    const asked = update;
    if (!(await ask(updateQuestion(asked, client.state)))) return;
    wantsToKnow = true;
    await request('install-app-update');
  }

  function check() {
    wantsToKnow = true;
    void request('check-app-update');
  }

  function notice() {
    if (isClosed || !isKnown()) return null;
    if (is('available')) {
      return { title: `Version ${update.version} ist da`, detail: '', keyHint: 'V aktualisiert', canClose: true };
    }
    if (is('downloading') || is('installing')) return { title: labels[update.state](update), detail: '' };
    if (is('failed') && wantsToKnow) {
      return { title: 'Das Update hat nicht geklappt', detail: update.message ?? '', canClose: true };
    }
    return null;
  }

  return {
    isAvailable: () => is('available'),
    install: () => void install(),
    // As in the window one entry does it all: it looks for a version, says what is going on and installs. Null if the
    // backend knows nothing of it.
    entry: () => isKnown() && { label: labels[update.state](update), isAllowed: !busyStates.includes(update.state) },
    check,
    notice,
    dismiss() {
      isClosed = true;
      wantsToKnow = false;
    },
    handleEvent(event, params) {
      if (event === 'state') setUpdate(params?.appUpdate);
      if (event === 'app-update-changed') setUpdate(params);
    },
  };
}

module.exports = { createAppUpdate };
