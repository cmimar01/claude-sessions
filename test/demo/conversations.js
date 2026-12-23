// What the demo claude shows of the past of each sample session, by the beginning of its name. An entry is
// [kind, text, result]: `user`, `text`, `tool` with its result, `add` and `remove` for the lines of a change, `plain` for
// a line as it is, and `path` for one below the working directory, broken at the width as Claude Code does it.
const forTheMouse = (file, longPath) => [
  ['text', 'Zum Ausprobieren mit der Maus. Doppelklick kopiert, Strg+Klick öffnet (die Demo sagt nur, was sie öffnen würde):'],
  ['plain', `Datei    ${file}`],
  ['plain', 'Adresse  https://example.com/anleitung?kapitel=3'],
  ['plain', 'Bild     [Image #1]'],
  ['path', longPath],
  ['text', 'Diese zwei Zeilen markieren, dann startet F5 sie als neue Session:'],
  ['plain', 'cd ../shop'],
  ['plain', 'claude -n "Nachtest der Suche"'],
];
// The one of a claude that leaves the mouse to the terminal, and shows its history there.
const WITHOUT_MOUSE = 'Terraform';

const conversations = {
  'ABC-821': [
    ['user', 'Warum lädt die Haushaltsseite endlos, wenn keine Daten da sind?'],
    ['text', 'Ich sehe mir zuerst den betroffenen Code an.'],
    ['tool', 'Read(src/app/haushalt.ts)', '142 Zeilen gelesen'],
    ['tool', 'Search(pattern: "load")', '6 Treffer in 3 Dateien'],
    ['text', 'Die Abfrage startet bei leerem Ergebnis neu, weil «leer» und «noch nicht geladen» gleich aussehen. Ich trenne die beiden Fälle:'],
    ['tool', 'Update(src/app/haushalt.ts)', '1 Zeile entfernt, 2 Zeilen hinzugefügt'],
    ['remove', '88    if (!daten.length) laden();'],
    ['add', '88    if (daten === null) laden();'],
    ['add', '89    else if (!daten.length) zeigeLeer();'],
    ['text', 'Ich prüfe das mit einem Test.'],
  ],
  'shop#38': [
    ['user', 'Die Suche soll auch Artikelnummern mit Bindestrich finden.'],
    ['tool', 'Search(pattern: "normalizeQuery")', '4 Treffer in 2 Dateien'],
    ['text', 'Der Bindestrich wird vor der Suche entfernt, im Index steht er aber noch. Ich passe beide Seiten an.'],
  ],
  Doku: [
    ['user', 'Schreib bitte Kapitel 3 fertig, es fehlt noch der Teil zur Installation.'],
    ['tool', 'Read(docs/kapitel-3.md)', '61 Zeilen gelesen'],
    ['tool', 'Write(docs/kapitel-3.md)', '118 Zeilen geschrieben'],
    ...forTheMouse('docs/kapitel-3.md:12', 'docs/Entwürfe zum dritten Kapitel/Installation unter Linux.md'),
    ['text', 'Kapitel 3 ist fertig. Offen ist nur noch: Soll die Installation unter Linux auch hinein?'],
  ],
  Terraform: [
    ['user', 'Was ändert sich auf Staging, wenn ich den Branch ausrolle?'],
    ['tool', 'Bash(terraform plan -out=staging.plan)', 'Plan: 2 to add, 1 to change, 0 to destroy'],
    ['text', 'Es kommen eine Warteschlange und ihr Alarm dazu. Die Datenbank bekommt nur ein neues Tag, sie startet nicht neu.'],
    ['text', 'Hier nehme ich die Maus nicht: Ziehen markiert, das Mausrad zeigt den Verlauf.'],
    ...forTheMouse('main.tf:7', 'module/Warteschlange und Alarm für Staging/variables.tf'),
  ],
  'ABC-905': [
    ['user', 'Zieh die Adressverwaltung auf die neue Schnittstelle um. Fang mit den Kontakten an.'],
    ['tool', 'Read(db/schema.sql)', '412 Zeilen gelesen'],
    ['text', 'Ich schreibe zuerst die Migration der Tabelle «kontakte» und lasse die alte Tabelle vorerst stehen.'],
  ],
  Übersetzung: [
    ['user', 'Sind in den japanischen Texten alle Platzhalter noch da?'],
    ['tool', 'Read(i18n/ja.json)', '230 Zeilen gelesen'],
    ['text', 'In zwei Texten fehlte einer. Jetzt stimmen sie:'],
    ['add', '17    "gruss": "こんにちは、{name}さん",'],
    ['add', '42    "anzahl": "{count} 件の結果 🌏",'],
  ],
};

const conversationOf = (name) => Object.entries(conversations).find(([start]) => name.startsWith(start))?.[1] ?? [];

const takesMouse = (name) => !name.startsWith(WITHOUT_MOUSE);

module.exports = { conversationOf, takesMouse };
