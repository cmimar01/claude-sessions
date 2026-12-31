// The German texts that every UI needs. A question is { message, detail, confirm, cancel }.
// Loaded with `require` and as a script in the window, hence the function around everything.
(() => {
  const sessionEnded = '[Session beendet, Enter startet neu]';

  const stateLabels = {
    permission: 'Braucht Freigabe',
    busy: 'Claude arbeitet',
    attention: 'Wartet auf dich',
    running: 'Läuft',
    stopped: 'Nicht gestartet',
  };

  const outdatedHint = 'Alter Stand von Claude Code, Plugins, Rules oder Memories, "Neu starten" lädt den neuen';

  const actionLabels = {
    rename: 'Umbenennen',
    note: 'Notiz bearbeiten…',
    tags: 'Tags bearbeiten…',
    'copy-resume': 'Resume-Befehl kopieren',
    'open-folder': 'Ordner öffnen',
    'open-link': 'Link öffnen',
    restart: 'Neu starten',
    stop: 'Session beenden',
    'set-cwd': 'Arbeitsverzeichnis ändern…',
    fork: 'Als neue Session forken',
    'restart-outdated': 'Veraltete Sessions neu starten',
    archive: 'Archivieren',
    restore: 'Wiederherstellen',
    remove: 'Endgültig entfernen…',
  };

  function actionLabel(action, outdatedCount) {
    return action === 'restart-outdated' ? `${actionLabels[action]} (${outdatedCount})` : actionLabels[action];
  }

  const updateStarted = { title: 'Aktualisiere…', lines: ['Versionen lesen'] };

  // For the answer to `update-tools`.
  function updateResult({ error, changes, failures, outdatedCount }) {
    if (error) return { title: 'Aktualisierung fehlgeschlagen', lines: [error] };
    const unchanged = failures.length ? 'Nichts aktualisiert.' : 'Alles war schon aktuell.';
    const lines = [
      ...(changes.length ? ['Aktualisiert:', ...changes] : [unchanged]),
      ...(outdatedCount
        ? [
            '',
            `${outdatedCount} laufende Sessions haben den alten Stand und starten neu.`,
            'Wartende sofort, arbeitende und solche mit offener Freigabe, sobald Claude die Antwort beendet hat.',
          ]
        : []),
      ...(failures.length ? ['', 'Fehlgeschlagen:', ...failures] : []),
    ];
    return { title: 'Claude Code und Plugins aktualisiert', lines };
  }

  const settings = {
    defaultCwd: { label: 'Standardpfad' },
    bypassPermissions: {
      label: 'Berechtigungen überspringen',
      hint: 'Startet Sessions mit --dangerously-skip-permissions. Gilt ab dem nächsten Start einer Session.',
    },
    runAsAdmin: {
      label: 'Als Administrator starten',
      hint: 'Startet Sessions über sudo von Windows. Gilt ab dem nächsten Start einer Session.',
    },
  };

  const folderMissing = (cwd) => `Ordner nicht gefunden: ${cwd}`;

  function removeQuestion({ name, claudeSessionId }) {
    return {
      message: `Session "${name}" endgültig aus der Liste entfernen?`,
      detail: `Das Claude-Transcript bleibt erhalten und ist über "claude --resume ${claudeSessionId}" erreichbar.`,
      confirm: 'Entfernen',
      cancel: 'Abbrechen',
    };
  }

  const noClaudeLine = {
    message: 'Keine claude-Zeile in der Markierung',
    detail: 'Markiere die Befehle bis und mit der Zeile, die mit "claude" beginnt.',
  };

  // For the answer to `launch-plan`.
  function launchQuestion({ detail }) {
    return { message: 'Befehle als neue Session starten?', detail, confirm: 'Starten', cancel: 'Abbrechen' };
  }

  function endEverythingQuestion({ running, busy }) {
    return {
      message: 'Alle Sessions und das Backend beenden?',
      detail:
        `${running.length} Session(s) laufen, ${busy.length} davon arbeiten. ` +
        'Das Beenden bricht laufende Antworten ab. Alle Sessions lassen sich später fortsetzen.',
      confirm: 'Alles beenden',
      cancel: 'Abbrechen',
    };
  }

  const appUpdateLabels = {
    idle: ({ installed }) => `v${installed} · Nach Updates suchen`,
    checking: ({ installed }) => `v${installed} · Suche Update…`,
    current: ({ installed }) => `v${installed} · aktuell`,
    available: ({ version }) => `Version ${version} ist da. Client und Backend jetzt aktualisieren?`,
    downloading: ({ version, percent }) => `Version ${version} wird geladen (${percent} %)`,
    installing: ({ version }) => `Version ${version} wird installiert…`,
    failed: ({ installed, version }) =>
      version ? `Update auf ${version} fehlgeschlagen` : `v${installed} · Update-Suche fehlgeschlagen`,
  };

  // For `appUpdate` of the state.
  function appUpdateLabel(appUpdate) {
    return appUpdateLabels[appUpdate.state](appUpdate);
  }

  function appUpdateQuestion({ running, busy, appUpdate }) {
    return {
      message: `Auf Version ${appUpdate.version} aktualisieren und alle Sessions beenden?`,
      detail:
        `${running.length} Session(s) laufen, ${busy.length} davon arbeiten. Nach dem Laden der neuen Version enden ` +
        'sie, laufende Antworten brechen ab. Danach lassen sich alle Sessions fortsetzen.',
      confirm: 'Aktualisieren',
      cancel: 'Abbrechen',
    };
  }

  function enablePluginQuestion({ name }) {
    return {
      message: `Plugin «${name}» einschalten?`,
      detail:
        'Es läuft in einem eigenen Prozess mit deinen Rechten und kann alles lesen und ändern, was du auch kannst. ' +
        'Schalte nur Plugins ein, denen du vertraust.',
      confirm: 'Einschalten',
      cancel: 'Abbrechen',
    };
  }

  // For one that a plugin has created or wanted to open while the user was doing something else.
  const sessionReady = ({ name }) => `«${name}» steht in der Liste bereit.`;

  // For a button of a plugin that wants to be confirmed.
  function pluginActionQuestion({ label, confirm }) {
    return { message: confirm, detail: '', confirm: label, cancel: 'Abbrechen' };
  }

  const uiNames = { gui: 'Das Fenster von Claude Sessions', tui: 'Die Terminal-Oberfläche' };

  function otherUiQuestion(kind) {
    const name = uiNames[kind] ?? 'Eine andere Oberfläche';
    return { message: `${name} ist offen. Hierher wechseln?`, detail: '', confirm: 'Wechseln', cancel: 'Abbrechen' };
  }

  // For the answer of a backend of another version that was asked to end.
  function otherVersionQuestion({ version, running, busy }) {
    return {
      message: `Es läuft noch das Backend der Version ${version} mit ${running} Session(s). Beenden und neu starten?`,
      detail: `${busy} davon arbeiten. Das Beenden bricht laufende Antworten ab. Alle Sessions lassen sich später fortsetzen.`,
      confirm: 'Beenden und neu starten',
      cancel: 'Abbrechen',
    };
  }

  function permissionNotice(sessionName, { tool, summary }) {
    return { title: `Freigabe: ${sessionName}`, body: summary ? `${tool}: ${summary}` : tool };
  }

  // `endHint` tells how to end them in this UI.
  function sessionsGoOnNotice(count, endHint) {
    return { title: `${count} Session(s) laufen weiter`, body: endHint };
  }

  // What to say about the connection as { title, detail, button }, or null. `resumeHint` tells how to go on with a
  // session in this UI.
  function backendNotice({ status, wasLost, error }, runningCount, resumeHint) {
    if (status === 'connecting') return { title: 'Verbinde mit dem Backend…', detail: '', button: null };
    if (status === 'restarting') {
      return { title: 'Das Backend hat sich beendet', detail: 'Es wird neu gestartet…', button: null };
    }
    if (status === 'failed') {
      const detail =
        error.code === 'ENOENT' ? 'Node.js wurde nicht gefunden. Das Backend braucht es zum Starten.' : error.message;
      return { title: 'Das Backend läuft nicht', detail, button: 'Erneut versuchen' };
    }
    if (status !== 'connected' || !wasLost) return null;
    if (runningCount) {
      const detail = 'Die Sessions laufen weiter.';
      return { title: 'Die Verbindung zum Backend war unterbrochen', detail, button: 'Schliessen' };
    }
    return {
      title: 'Das Backend wurde neu gestartet',
      detail: `Es hat sich unerwartet beendet, die Sessions ebenso. ${resumeHint}`,
      button: 'Schliessen',
    };
  }

  // Null if a call has failed only because its session was removed in the meantime.
  function failureNotice({ code, message }) {
    return code === 'unknown-session' ? null : { title: 'Das hat nicht geklappt', detail: message };
  }

  const messages = {
    actionLabel,
    appUpdateLabel,
    appUpdateQuestion,
    backendNotice,
    enablePluginQuestion,
    endEverythingQuestion,
    failureNotice,
    folderMissing,
    launchQuestion,
    noClaudeLine,
    otherUiQuestion,
    otherVersionQuestion,
    outdatedHint,
    permissionNotice,
    pluginActionQuestion,
    removeQuestion,
    sessionEnded,
    sessionReady,
    sessionsGoOnNotice,
    settings,
    stateLabels,
    updateResult,
    updateStarted,
  };
  if (typeof module === 'object') module.exports = messages;
  else globalThis.messages = messages;
})();
