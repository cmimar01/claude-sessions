// The sessions of the demo and of the stored screens, the latest first. `folder` is relative to the folder with the
// sources, `state` as in `sessionState` of session-list.js. `skills` ran there so many minutes ago, as [minutes, by, skill,
// arguments].
const samples = [
  {
    name: 'ABC-821 Haushalt lädt',
    folder: 'webclient',
    tags: ['abc'],
    link: 'https://tickets.example/ABC-821',
    note: 'Review bis Freitag',
    state: 'permission',
    permission: { tool: 'Bash', summary: 'npm test -- haushalt' },
    skills: [
      [1750, 'user', 'planung:ticket-planen', 'ABC-821'],
      [58, 'claude', 'planung:ideen-sammeln', 'Was soll die Seite zeigen, wenn keine Daten da sind?\n\nZwei Vorschläge genügen. Bedingungen:\n- kein neuer Aufruf der Schnittstelle\n- der Hinweis steht auch auf Französisch bereit'],
      [31, 'claude', 'fehler-eingrenzen', ''],
      [24, 'claude', 'entwicklung:betroffene-projekte-finden', 'ABC-821'],
      [12, 'user', 'review', 'ABC-821 --streng'],
      [3, 'claude', 'entwicklung:zuerst-der-test', 'Leeres Ergebnis und noch nicht geladene Daten unterscheiden'],
    ],
  },
  {
    name: 'shop#38 Suche',
    folder: 'shop',
    tags: ['shop'],
    state: 'busy',
    skills: [[9, 'claude', 'fehler-eingrenzen', 'Artikelnummern mit Bindestrich']],
  },
  {
    name: 'Doku überarbeiten',
    folder: 'doku',
    tags: ['doku'],
    note: 'Kapitel 3 fehlt',
    state: 'attention',
    skills: Array.from({ length: 14 }, (_, index) => [
      400 - index * 25,
      index % 3 ? 'claude' : 'user',
      index % 2 ? 'texte:kuerzen' : 'texte:korrekturlesen',
      `docs/kapitel-${index + 1}.md`,
    ]),
  },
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
