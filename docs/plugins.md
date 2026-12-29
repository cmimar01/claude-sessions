---
title: Plugins
---

# Plugins

Ein Plugin bekommt am rechten Rand eine eigene Box, im Fenster und in der Terminal-Oberfläche. Der Skill-Verlauf ist ein solches Plugin und liegt der App bei. Weitere kann jeder selbst schreiben, ohne die App zu ändern.

## Einschalten

1. In den Einstellungen «Plugin-Ordner öffnen» wählen (Terminal-Oberfläche: E, «Plugins…», O). Das ist `%APPDATA%\claude-sessions\plugins`, unter Linux `~/.config/claude-sessions/plugins`.
2. Den Ordner des Plugins hineinlegen.
3. Die Einstellungen neu öffnen und das Plugin einschalten.

Vor dem Einschalten läuft nichts vom Plugin, die App liest nur seine `plugin.json`.

**Ein Plugin läuft mit deinen Rechten.** Es kann alles lesen und ändern, was du auch kannst. Jedes läuft in einem eigenen Prozess. Das schützt die Sessions, wenn ein Plugin abstürzt oder hängt, aber nicht vor einem bösartigen Plugin. Schalte nur ein, was du kennst.

## Bedienung

| Taste | Wirkung |
|---|---|
| F6 | Zu den Plugins und zurück. In der Terminal-Oberfläche geht auch S in der Liste |
| Tab, Shift+Tab | Nächste, vorherige Box |
| ↑ ↓ Pos1 Ende | Eintrag wählen |
| Enter | Aktion des Eintrags ausführen oder seinen Text ganz zeigen |
| Leertaste | Box auf- und zuklappen (im Fenster auf einem Eintrag oder auf dem Titel) |
| Esc | Zurück |
| Buchstaben und Ziffern | Knöpfe des Plugins, nur solange seine Box den Fokus hat |

In der Terminal-Oberfläche stehen die Knöpfe des gewählten Plugins mit ihren Tasten in einer eigenen Box «Aktionen» unten rechts. Hat die Spalte den Fokus nicht, holt ihn ein Klick darauf, erst der nächste führt etwas aus.

Ist das Terminal schmaler als 140 Zeichen oder Claude im Vollbild, erscheinen die Boxen nur, solange sie den Fokus haben. Sie liegen dann über Claude.

## Ein Plugin schreiben

Der Name des Ordners ist die Kennung: Kleinbuchstaben, Ziffern und Bindestriche. Darin liegen drei Dateien:

```
plugins/
  todo/
    plugin.json   Angaben, die die App liest, ohne etwas auszuführen
    backend.js    Daten holen, Aktionen ausführen
    view.js       aus den Daten eine Box machen
```

`plugin.json`:

```json
{
  "api": 1,
  "name": "Todo",
  "description": "Zeigt die offenen Punkte aus TODO.md der Session.",
  "scope": "session",
  "refreshAfterTools": true,
  "settings": [
    { "name": "file", "label": "Datei", "type": "text", "default": "TODO.md", "hint": "Im Ordner der Session" }
  ]
}
```

| Feld | Bedeutung |
|---|---|
| `api` | Version der Schnittstelle, für die das Plugin geschrieben ist, zurzeit `1`. Passt sie nicht, lässt es sich nicht einschalten, und die Einstellungen nennen den Grund |
| `scope` | `session` (Vorgabe): Die Box gehört zur gewählten Session und lädt mit jeder neu. `app`: Sie ist für alle gleich |
| `refreshAfterTools` | Neu laden, wenn Claude ein Tool benutzt hat oder fertig ist |
| `settings` | Felder für die Einstellungen, `type` ist `text` oder `checkbox` |

`backend.js` läuft in Node.js und darf alles verwenden, was Node.js mitbringt, dazu Pakete aus einem eigenen `node_modules`:

```js
const fs = require('fs/promises');
const path = require('path');

module.exports = ({ app }) => ({
  async load({ session, sessions, settings }) {
    if (!session) return null;
    const file = path.join(session.cwd, settings.file);
    const text = await fs.readFile(file, 'utf8').catch(() => '');
    return { file, items: text.split('\n').filter((line) => line.startsWith('- [ ] ')) };
  },
  actions: {
    async done({ value, session, settings }) {
      const file = path.join(session.cwd, settings.file);
      const text = await fs.readFile(file, 'utf8');
      await fs.writeFile(file, text.replace(value, value.replace('[ ]', '[x]')));
      return { message: 'Erledigt' };
    },
  },
});
```

- `session` ist die gewählte Session mit `id`, `name`, `cwd`, `link`, `tags`, `note` und `archived`, oder `null`. `sessions` sind alle.
- Nach jeder Aktion lädt die App die Box neu. Ändert sich sonst etwas, ruft das Plugin `app.refresh()` auf.
- Eine Aktion kann `{ message, openLink, openFolder, openSession, newSession }` zurückgeben: eine kurze Meldung, einen `http`/`https`-Link und einen Ordner zum Öffnen, die `id` einer Session, die die App öffnet, oder eine neue Session, die sie anlegt und öffnet. Eine archivierte öffnet sie nicht.
- `newSession` ist `{ cwd, name, link, prompt }`. Nötig ist nur `cwd`. `prompt` schickt Claude beim ersten Start gleich ab, das kann auch ein Skill sein, zum Beispiel `/review 12`. `link` ist danach der Link der Session. Hat der Benutzer inzwischen anderswo weitergemacht, legt die App die Session nur an, und sie startet, sobald er sie öffnet.
- Ein geworfener Fehler erscheint beim Laden in der Box, bei einer Aktion als Meldung.
- Laden darf 30 Sekunden dauern, eine Aktion 2 Minuten.

`view.js` bekommt, was `load` geliefert hat, und die Bausteine. Es liefert eine Beschreibung, die App zeichnet sie für beide Oberflächen. `null` heisst: keine Box.

```js
module.exports = (state, { panel, row, button, action }) =>
  state &&
  panel(
    { title: `Todo (${state.items.length})`, empty: 'Nichts offen.' },
    state.items.map((item) =>
      row({ id: item, title: item.slice(6) }, button('Erledigt', action('done', item), { key: 'd' })),
    ),
  );
```

| Baustein | Bedeutung |
|---|---|
| `panel({ title, empty, buttons, followEnd }, ...rows)` | Die Box. `empty` steht da, wenn sie keine Einträge hat, `buttons` gelten für die ganze Box. `followEnd` ist für Verläufe mit dem neusten Eintrag unten: Die Box beginnt am Ende und scrollt mit, solange das Ende zu sehen ist |
| `row({ id, title, hint, keepEnd, onSelect }, ...parts)` | Ein Eintrag. Mit einer festen `id` bleibt die Auswahl beim Neuladen. `hint` ergänzt den Tooltip, `keepEnd` kürzt einen langen Titel vorne statt hinten, `onSelect` ist die Aktion für Klick und Enter |
| `text(text)` | Text in der zweiten Zeile |
| `pill(text, tone)` | Text mit Farbe: `muted`, `ok`, `warn`, `error`, `accent` |
| `time(at)` | Zeitpunkt, heute als Uhrzeit, sonst als Datum |
| `expandable(text)` | Längerer Text. Zu sehen ist die erste Zeile, Klick oder Enter zeigt alles. Hat der Eintrag auch `onSelect`, lösen beide stattdessen die Aktion aus, und der Text bleibt gekürzt |
| `button(label, action, { key, confirm })` | Knopf. `key` ist eine Taste von `a` bis `z` oder `0` bis `9`, `confirm` eine Frage, die vorher erscheint |
| `action(name, value)` | Aufruf einer Aktion aus `backend.js`. `value` muss sich als JSON schreiben lassen |

### Fehler finden

Was das Plugin mit `console.log` oder `app.log` ausgibt, steht in `plugins.log` neben dem Plugin-Ordner. Endet sein Prozess, zeigt die Box den Grund und den Knopf «Neu starten». Er lädt auch geänderten Code. Eine geänderte `plugin.json` liest die App beim Öffnen der Einstellungen.
