// The sessions of the demo and of the stored screens, the latest first. `folder` is relative to the folder with the
// sources, `state` as in `sessionState` of session-list.js.
const samples = [
  {
    name: 'ABC-821 Haushalt lädt',
    folder: 'webclient',
    tags: ['abc'],
    link: 'https://tickets.example/ABC-821',
    note: 'Review bis Freitag',
    state: 'permission',
    permission: { tool: 'Bash', summary: 'npm test -- haushalt' },
  },
  { name: 'shop#38 Suche', folder: 'shop', tags: ['shop'], state: 'busy' },
  { name: 'Doku überarbeiten', folder: 'doku', tags: ['doku'], note: 'Kapitel 3 fehlt', state: 'attention' },
  { name: 'Terraform Staging', folder: 'infra', tags: ['infra'], state: 'running', isOutdated: true },
  {
    name: 'ABC-905 Migration der Adressverwaltung auf die neue Schnittstelle samt Rückbau der alten Tabellen',
    folder: 'adressen',
    tags: ['abc', 'migration'],
    note: 'Zuerst die Tabelle der Kontakte, danach alles andere. Der Rückbau braucht ein Wartungsfenster.',
    state: 'busy',
  },
  { name: 'Übersetzung 日本語 🌏 prüfen', folder: 'texte', tags: ['i18n'], note: 'Platzhalter 数 und 名前', state: 'running' },
  { name: 'Notizen Workshop', folder: 'notizen', note: 'Folien fehlen noch', state: null },
  { name: 'Rechnungslauf Dezember', folder: 'rechnungen', state: null },
  { name: 'Login mit SSO', folder: 'webclient', tags: ['abc'], note: 'Ist ausgeliefert', state: null, archived: true },
  { name: 'Alte Startseite', folder: 'webclient', state: null, archived: true },
];

// Besides those of the sessions, to have something to complete.
const otherFolders = [
  'webservice',
  'webshop-alt',
  ...Array.from({ length: 12 }, (_, index) => `kunden/gemeinde-${String(index + 1).padStart(2, '0')}`),
  'vorlagen/Briefe und Berichte 2026/Entwürfe mit einem sehr langen Namen, der in kein Feld passt',
];

// Those that the conversations name and that a click with Ctrl can find.
const files = [
  'webclient/src/app/haushalt.ts',
  'doku/docs/kapitel-3.md',
  'doku/docs/Entwürfe zum dritten Kapitel/Installation unter Linux.md',
  'infra/main.tf',
  'infra/module/Warteschlange und Alarm für Staging/variables.tf',
];

module.exports = { files, otherFolders, samples };
