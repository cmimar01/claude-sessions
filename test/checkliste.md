# Checkliste Bedienung

Prüft das in `docs/index.md` beschriebene Verhalten von Hand, zuerst gegen die GUI, später gegen die TUI. Pro Lauf in einer Kopie dieser Datei abhaken. Wo sich die TUI bekannt anders verhält, steht es in der Zeile.

## Start und Voraussetzungen

| Nr. | Prüfung | GUI | TUI |
|---|---|---|---|
| 1 | Release-Installer (Windows) bzw. AppImage (Linux) installieren und starten: Die App startet; Windows SmartScreen warnt beim ersten Start, weil der Build nicht signiert ist. | | |
| 2 | App starten, mit `claude` unter `~/.local/bin` und zusätzlich im `PATH`: Sessions nutzen die native Installation. | | |
| 3 | Ohne `~/.local/bin/claude(.exe)` eine Session starten: Die App verwendet `claude` aus dem `PATH`, mit bestehender Anmeldung und den Berechtigungen von Claude Code. | | |
| 4 | Mehrere Sessions gleichzeitig öffnen: Jede läuft als eigener `claude`-Prozess im eingebetteten Terminal und behält beim Wechsel ihren Inhalt. | | |
| 5 | Netzwerkverbindungen der App beobachten (ohne die `claude`-Prozesse): Ausser für Updates bei GitHub verbindet sie sich nicht ins Internet. | | |

## Sessions anlegen

| Nr. | Prüfung | GUI | TUI |
|---|---|---|---|
| 6 | «Neue Session», Arbeitsverzeichnis wählen, «Starten»: Die Session erscheint in der Liste und Claude startet in diesem Ordner. | | |
| 7 | Neue Session mit nicht existierendem Ordner starten: Das Formular bleibt offen, es entsteht keine Session. | | |
| 8 | Neue Session ohne Namen anlegen: Sie heisst zuerst wie ihr Ordner und nach dem ersten Prompt wie dessen erste 40 Zeichen. | | |
| 9 | Statt eines Namens einen Link mit Issue-Key einfügen: Die Session heisst sofort `ABC-123` und bekommt den Projekt-Key als Tag. | | |
| 10 | Einen Link zu Pull Request, Issue oder Merge Request einfügen: Die Session heisst `repo#38` und bekommt das Repo als Tag. | | |
| 11 | Einen anderen `http`/`https`-Link einfügen: Die Session heisst nach Host und letztem Pfadsegment. | | |
| 12 | Eine Session aus einem Link mit lesbarer Seite anlegen und warten: Sie wird nach dem Seitentitel umbenannt. Bei privaten Seiten nur, wenn Claude Code Zugang hat. | | |
| 13 | Eine Session aus einem Link vor dem Eintreffen des Titels selbst umbenennen: Der eigene Name bleibt. | | |
| 14 | Eine Session aus einem Link anlegen, dessen Titel nicht lesbar ist: Der Name aus dem Link bleibt. | | |
| 15 | In einer Session aus einem Link nach dem Link fragen, dann nochmals nach Resume, `/clear` und Compact: Claude kennt ihn («Diese Session gehört zu …»), ohne die Seite vorab gelesen zu haben. | | |

## Einstellungen

| Nr. | Prüfung | GUI | TUI |
|---|---|---|---|
| 16 | Zahnrad unten rechts in der Seitenleiste klicken: Die Einstellungen klappen auf, ein zweiter Klick schliesst sie. TUI: E öffnet die Einstellungen, Esc schliesst sie. | | |
| 17 | Alle Einstellungen ändern und die App neu starten: Alle Werte sind erhalten. | | |
| 18 | «Standardpfad» setzen und «Neue Session» öffnen: Der Pfad ist als Arbeitsverzeichnis vorgegeben. | | |
| 19 | «Augenschonendes Terminal» aktivieren: Alle Sessions zeigen sofort hellgraue Schrift auf dunkelgrauem Grund; von Claude Code selbst gesetzte Farben bleiben. Nur GUI; in der TUI bestimmt das Terminal die Farben. | | |
| 20 | «Augenschonendes Terminal» aktivieren: Das Terminal hat mehr Zeilenabstand. Nur GUI; den Zeilenabstand gibt es in der TUI nicht. | | |
| 21 | «Berechtigungen überspringen» aktivieren: Neu gestartete Sessions laufen mit `--dangerously-skip-permissions`, laufende erst nach ihrem nächsten Start. | | |

## Sessions öffnen, filtern, beschriften

| Nr. | Prüfung | GUI | TUI |
|---|---|---|---|
| 22 | Eine beendete Session in der Liste anklicken: Der Prozess startet mit `--resume` und zeigt die bisherige Unterhaltung. TUI: Ein Klick wählt nur aus, Doppelklick oder Enter öffnet. | | |
| 23 | Im Terminal einer beendeten Session Enter drücken: Sie startet neu. | | |
| 24 | Text ins Filterfeld tippen: Aktive und archivierte Sessions zeigen nur Einträge, deren Name, Notiz, Arbeitsverzeichnis oder Tags jedes Wort enthalten; das Archiv klappt auf. | | |
| 25 | Mit `#ref` filtern: Nur Tags werden nach Wortanfang durchsucht, `#refinement` wird gefunden. | | |
| 26 | Beim Anlegen im Feld «Notiz» oder per «Notiz bearbeiten…» eine Notiz speichern (Enter): Sie steht unter dem Namen auf eine Zeile gekürzt, ganz im Tooltip, und der Filter findet sie. Claude kennt sie nicht. TUI: O statt «Notiz bearbeiten…», ohne Tooltip. | | |
| 27 | Notiz bearbeiten und leer speichern: Die Notiz ist entfernt. TUI: O. | | |
| 28 | Per «Tags bearbeiten…» `#refinement bdd` eingeben und Enter drücken: Beide Tags stehen unter dem Namen. TUI: O, Feld «Tags». | | |
| 29 | Auf einen Tag in der Liste klicken: Die Liste wird danach gefiltert. | | |

## Terminal: Text, Dateien, Links

| Nr. | Prüfung | GUI | TUI |
|---|---|---|---|
| 30 | Doppelklick auf einen Dateipfad mit Leerzeichen oder eine `http(s)`-Adresse: Er wird ganz markiert und in die Zwischenablage kopiert; bei mehreren möglichen Enden gewinnt der längste existierende Pfad. TUI: Die Fusszeile zeigt, was kopiert ist; ein anderes Wort wird auch markiert und kopiert. | | |
| 31 | Doppelklick auf einen von Claude Code umbrochenen Pfad: Markiert wird der Teil in der angeklickten Zeile, kopiert der ganze Pfad. | | |
| 32 | Strg+Klick auf einen Dateipfad, etwa `main.js:42`: Der Explorer zeigt die Datei markiert, Ordner werden direkt geöffnet. TUI: Die Fusszeile nennt die Datei; Linux öffnet den Ordner, ohne die Datei zu markieren. | | |
| 33 | Strg+Klick auf einen relativen Pfad (auch mit Leerzeichen oder umbrochen) und auf einen mit `%APPDATA%`: Er wird ab dem Arbeitsverzeichnis der Session bzw. mit aufgelöster Variable geöffnet. | | |
| 34 | Strg+Klick auf einen Pfad, den es nicht gibt: Ein Signalton ertönt. | | |
| 35 | Strg+V oder Rechtsklick ohne Markierung mit Text in der Zwischenablage: Der Text wird in den Prompt eingefügt. TUI: Der Rechtsklick fügt nicht ein, sondern verweist auf Strg+V. Hat Claude Code die Maus, geht er an Claude Code. | | |
| 36 | Strg+V mit einem Bild in der Zwischenablage: Claude Code übernimmt das Bild. TUI: Alt+V, oder Strg+V, wenn das Terminal dabei nichts einfügt. | | |
| 37 | Strg+Klick auf `[Image #N]`: Das Bild öffnet im Standard-Bildbetrachter und liegt im Temp-Ordner unter `claude-sessions`; bei mehrfach vergebener Nummer das jüngste. | | |
| 38 | Strg+Klick auf `[Image #N]` ohne passendes Bild im Transcript: Ein Signalton ertönt. | | |
| 39 | Ein mehr als einen Tag altes Bild im Temp-Ordner `claude-sessions` ablegen und die App starten: Es ist gelöscht. | | |
| 40 | Text markieren und rechtsklicken: Er liegt in der Zwischenablage. TUI: Schon das Loslassen kopiert, der Rechtsklick kopiert nochmals. | | |
| 41 | Bei von Claude Code übernommener Maus Text markieren und loslassen: Er liegt in der Zwischenablage (OSC 52). TUI: Nur die sichtbare Session kann kopieren, die Fusszeile meldet «Von Claude kopiert». | | |
| 42 | Strg+Klick auf einen `http`/`https`-Link oder eine URL im Text: Er öffnet im Browser, auch bei übernommener Maus; andere Protokolle öffnen nicht. TUI: Auch bei übernommener Maus öffnet ihn die TUI, genau einmal. | | |
| 43 | Strg+Enter und Shift+Enter im Prompt: Es entsteht eine neue Zeile, der Prompt wird nicht abgeschickt. | | |
| 44 | Strg+F: Die Suche im Transcript-Modus von Claude Code öffnet, auch bei einer neu gestarteten Session (Sessions starten immer im Fullscreen-Modus); `n`/`N` springt zwischen Treffern, Esc oder `q` schliesst. | | |
| 45 | Alt+Pfeil hoch und runter: Frühere Prompts nur dieser Session erscheinen im Eingabefeld. TUI: Strg+Pfeil geht auch, falls das Terminal Alt+Pfeil selbst braucht. | | |
| 46 | Während Claude arbeitet Esc bzw. Strg+C drücken: Der Status «arbeitet» wird zurückgesetzt. | | |

## Befehle als Session starten

| Nr. | Prüfung | GUI | TUI |
|---|---|---|---|
| 47 | Befehle bis und mit der `claude`-Zeile markieren: Oben rechts erscheint «Als Session starten», auch wenn Claude Code die Maus übernommen hat (dann nach dem Kopieren). TUI: Es erscheint in der Fusszeile, F5 oder ein Klick darauf startet. | | |
| 48 | «Als Session starten» mit Prosa zwischen den Befehlen: Vor dem Start werden zur Bestätigung nur Zeilen gezeigt, deren erstes Wort ein ausführbarer Befehl ist. | | |
| 49 | Mit Vorbereitungsbefehlen und `cd` starten: Die Befehle laufen einmalig im Arbeitsverzeichnis der aktuellen Session (Windows: PowerShell), die neue Session nutzt das Verzeichnis aus `cd`. | | |
| 50 | Einen fehlschlagenden Vorbereitungsbefehl einbauen: Claude startet nicht. | | |
| 51 | Mit `claude -n "Name" --plugin-dir <Pfad>` starten: Die Session heisst «Name»; `--plugin-dir` gilt auch bei Neustart, Fork und im Resume-Befehl. | | |

## Maus der TUI

Zuerst mit `npm run tui:demo`: «Doku überarbeiten» gibt Claude die Maus, «Terraform Staging» nicht. Danach mit echten Sessions.

| Nr. | Prüfung | GUI | TUI |
|---|---|---|---|
| 52 | Auf eine Session, ein Tag, das Filterfeld, das Archiv, eine Aktion und eine Taste in der Fusszeile klicken: Alles wirkt wie mit der Tastatur. Beim Loslassen an einer anderen Stelle passiert nichts. | – | |
| 53 | Mit dem Mausrad über der Liste und über der Box eines Plugins blättern: Die Auswahl bleibt, die nächste Pfeiltaste führt zu ihr zurück. | – | |
| 54 | In einem Dialog auf Felder, Schalter, Einträge und Knöpfe klicken: Sie reagieren, was dahinter liegt nicht. | – | |
| 55 | Ohne übernommene Maus im Bereich von Claude ziehen, auch über den oberen Rand hinaus: Nur sein Text ist markiert, darüber läuft der Verlauf weiter, beim Loslassen ist alles kopiert. Mit Einfügen in einem anderen Programm prüfen. | – | |
| 56 | Mit übernommener Maus im Bereich von Claude ziehen und ausserhalb loslassen: Claude Code beendet seine Markierung und kopiert sie. | – | |
| 57 | Mit gedrückter Umschalttaste ziehen: Das Terminal markiert selbst, über alle Bereiche hinweg. | – | |

## Claude Code und Plugins aktualisieren

| Nr. | Prüfung | GUI | TUI |
|---|---|---|---|
| 58 | Aktualisieren-Knopf oben in der Seitenleiste: Claude Code, Marketplaces und alle Plugins aus konfigurierten Marketplaces werden aktualisiert, `@synced` und `@builtin` nicht. TUI: P. | | |
| 59 | Nach dem Lauf: Ein Kasten in der Seitenleiste zeigt geänderte Versionen und Fehlgeschlagenes. TUI: Ein Hinweis über der Liste, P zeigt alles. | | |
| 60 | Bei laufenden Sessions mit altem Stand (auch nach einem Update ausserhalb der App): Hinter dem Namen steht ↻; «Neu starten» übernimmt den neuen Stand. | | |
| 61 | Nach dem Update und mit «Veraltete Sessions neu starten» im Kontextmenü: Alle markierten Sessions starten neu, die Ansicht wechselt nicht; wartende sofort. | | |
| 62 | Dasselbe bei einer arbeitenden Session und einer mit offener Freigabe: Sie starten erst, wenn Claude die Antwort beendet hat; nach Esc erst am Ende der nächsten Antwort. Nicht abgeschickter Text geht verloren. | | |

## Statussymbole und Liste

| Nr. | Prüfung | GUI | TUI |
|---|---|---|---|
| 63 | Nachrichten an verschiedene Sessions schicken: Die Liste ist nach der letzten eigenen Nachricht sortiert; ein Statuswechsel verschiebt nichts. | | |
| 64 | Berechtigungsfrage oder MCP-Rückfrage auslösen: Rotes ■, Name fett («Braucht Freigabe»). | | |
| 65 | Prompt abschicken: Gelber pulsierender Punkt («Claude arbeitet»), auch während ein Tool läuft. | | |
| 66 | Claude in einer nicht sichtbaren Session fertig werden lassen: Oranges ◆, Name fett («Wartet auf dich»); beim Öffnen der Session erlischt es. | | |
| 67 | Claude in der sichtbaren Session fertig werden lassen: Gedämpfter grüner Punkt («Läuft»). | | |
| 68 | Eine Session beenden: Kein Symbol («Nicht gestartet»). | | |
| 69 | Eine Session mit offener Freigabe öffnen, ohne zu antworten: ■ bleibt. Es verschwindet erst, wenn das Werkzeug läuft, ein Prompt abgeschickt, mit Esc abgebrochen oder die Antwort beendet ist. | | |
| 70 | Eine Session arbeiten lassen und das Gerät nicht bedienen: Es geht nicht in den Standby, der Bildschirm darf ausgehen. Bei nur offener Freigabe oder ohne Arbeit gilt das nicht. Nicht auf Geräten mit Modern Standby (S0) prüfen, dort ist der Schutz nicht zugesichert. | | |
| 71 | Nach dem Start einer Session Claude Code, ein Plugin, `~/.claude/CLAUDE.md`, `~/.claude/rules`, `CLAUDE.md`/`.claude/rules` im Ordner oder darüber oder das `MEMORY.md` des Projekts ändern: Innert rund 10 Sekunden erscheint ein blaues ↻. | | |
| 72 | Eine dieser Dateien mit gleichem Inhalt neu schreiben: Kein ↻. | | |
| 73 | Eine Session selbst eine Memory schreiben lassen: Auch sie bekommt das ↻. | | |

## Freigaben und Benachrichtigungen

| Nr. | Prüfung | GUI | TUI |
|---|---|---|---|
| 74 | Freigaben in mehreren Sessions offen lassen: Der rot umrandete Block «Freigaben» über der Liste zeigt sie, die älteste zuoberst, je mit Session, Werkzeug, Befehl oder Pfad und Wartezeit. | | |
| 75 | Auf eine Zeile im Block klicken: Das Terminal der Session öffnet, dort lässt sich die Freigabe beantworten. TUI: Der Fokus wechselt zu Claude. | | |
| 76 | Claude in derselben Session mehrmals hintereinander fragen lassen: Der Block zeigt die jüngste Frage. | | |
| 77 | Mit der App im Hintergrund eine Freigabe auslösen: Windows meldet sie als Benachrichtigung, ein Klick öffnet die Session. | | |
| 78 | Freigaben und wartende Sessions erzeugen: Der Fenstertitel zeigt die Zahlen, etwa «(1 Freigabe · 2 neu)». | | |
| 79 | Mit dem Fenster im Hintergrund eine Session fertig werden lassen oder eine Freigabe auslösen: Der Taskleisten-Knopf blinkt. TUI: Stattdessen ein Signalton des Terminals. | | |
| 80 | Freigaben und wartende Sessions erzeugen: Ein roter Zähler am App-Icon zeigt die Summe (Linux nur mit Unterstützung der Desktop-Umgebung). Nur GUI; den Zähler am Taskleisten-Icon gibt es in der TUI nicht. | | |

## Kontextmenü und Archiv

| Nr. | Prüfung | GUI | TUI |
|---|---|---|---|
| 81 | Rechtsklick auf einen Eintrag: Das Menü bietet Umbenennen, Notiz bearbeiten, Tags bearbeiten, Resume-Befehl kopieren, Ordner öffnen, Link öffnen (nur bei Sessions aus einem Link), Neu starten, Session beenden, Arbeitsverzeichnis ändern, Als neue Session forken, Veraltete Sessions neu starten, Archivieren/Wiederherstellen und Endgültig entfernen. TUI: M statt Rechtsklick; Umbenennen, Notiz, Tags, Neu starten, Forken und Archivieren haben eigene Buchstaben. | | |
| 82 | «Umbenennen»: Der neue Name steht in der Liste und bleibt nach einem Neustart der App. | | |
| 83 | «Resume-Befehl kopieren»: Der Befehl in der Zwischenablage setzt die Session in einem normalen Terminal fort, samt zusätzlichen Argumenten. | | |
| 84 | «Ordner öffnen»: Das Arbeitsverzeichnis öffnet im Dateimanager. | | |
| 85 | «Link öffnen»: Der Link der Session öffnet im Browser. | | |
| 86 | «Neu starten»: Der Prozess startet neu und setzt die Unterhaltung fort. | | |
| 87 | «Session beenden»: Der Prozess endet, der Eintrag bleibt. | | |
| 88 | «Arbeitsverzeichnis ändern»: Die Session nutzt danach den gewählten Ordner. | | |
| 89 | «Als neue Session forken»: Eine neue Session mit derselben Unterhaltung entsteht, die ursprüngliche bleibt unverändert. | | |
| 90 | «Archivieren» und «Wiederherstellen»: Die Session wandert ins Archiv und zurück; das Archiv zeigt die zuletzt archivierte zuoberst, früher ohne Zeitpunkt archivierte nach letzter Aktivität. | | |
| 91 | «Endgültig entfernen»: Nur der Listeneintrag verschwindet; `claude --resume <id>` führt die Unterhaltung weiter. | | |

## Aufräumen gelöschter Sessions

| Nr. | Prüfung | GUI | TUI |
|---|---|---|---|
| 92 | Das Transcript einer beendeten Session löschen (aktiv und archiviert) und die App neu starten oder 4 Stunden warten: Der Eintrag verschwindet. | | |
| 93 | Dasselbe bei einer laufenden Session und bei einer ohne ersten Prompt: Der Eintrag bleibt. | | |
| 94 | Die App ohne Ordner `~/.claude/projects` starten: Kein Eintrag wird entfernt. | | |

## Updates der App

| Nr. | Prüfung | GUI | TUI |
|---|---|---|---|
| 95 | Installierte App starten und eine neuere Version unter Releases bereitstellen: Beim Start und danach alle 4 Stunden wird sie gefunden, aber nicht geladen. Fenster schliessen und öffnen installiert nichts. | | |
| 96 | Auf die Versionszeile unten in der Seitenleiste klicken («Nach Updates suchen»): Die Prüfung läuft sofort. | | |
| 97 | Bei einer neueren Version: Die Zeile heisst «Version X ist da. Client und Backend jetzt aktualisieren?». Ein Klick lädt sie mit Fortschritt, der Installer zeigt sein Fenster, und die App startet wieder. | | |
| 98 | Dasselbe mit laufenden Sessions: Die App fragt vorher und nennt, wie viele laufen und arbeiten; bei «Abbrechen» läuft alles weiter und nichts wird geladen. Nach dem Update setzt Enter die Sessions fort. | | |
| 99 | Die App aus dem Quellcode starten (`npm ci`, `npm start`): Sie prüft nicht auf Updates. | | |
| 100 | Eine Vorabversion installieren: Sie bietet das nächste stabile Release an, sofern es neuer ist. | | |

## Ablage und Datenschutz

| Nr. | Prüfung | GUI | TUI |
|---|---|---|---|
| 101 | Sessions anlegen, ändern und archivieren: `%APPDATA%\claude-sessions\sessions.json` (Linux: `~/.config/claude-sessions/`) enthält Name, Notiz, Arbeitsverzeichnis, Session-ID, Link, Zeitstempel, Archiv-Flag und -Zeitpunkt, zusätzliche Argumente und offene Vorbereitungsbefehle. | | |
| 102 | Einen Prozess der App (nicht den Hauptprozess) beenden: `crash.log` im selben Ordner erhält Zeitpunkt, Grund und Exit-Code. | | |
| 103 | Nach einem Absturz: Der Minidump liegt lokal unter `Crashpad` im selben Ordner und wird nicht versendet. Ein Absturz des Hauptprozesses schreibt keine Zeile in `crash.log`. | | |
| 104 | `~/.claude/settings.json` vor und nach einem Testlauf vergleichen, ohne dabei in Claude Code etwas einzustellen: Die Datei ist unverändert. | | |

## Fenster und Backend

| Nr. | Prüfung | GUI | TUI |
|---|---|---|---|
| 105 | Mit laufenden Sessions das Fenster schliessen: Eine Benachrichtigung «N Session(s) laufen weiter» nennt, wo man sie beendet, und bleibt sichtbar. Ohne laufende Session erscheint keine. | | |
| 106 | Danach die App wieder öffnen: Die Liste zeigt sofort den Status, die Sessions haben ihren Bildschirm samt Verlauf und nehmen Eingaben an. | | |
| 107 | Mit geschlossenem Fenster eine Freigabe auslösen: Windows meldet sie. | | |
| 108 | «Alles beenden» in den Einstellungen: Die App fragt mit der Zahl der laufenden und arbeitenden Sessions, danach laufen weder `claude`-Prozesse noch Backend. | | |
| 109 | «Alles beenden», während Claude Code und Plugins aktualisiert werden: Die Seitenleiste sagt, warum es nicht geht, alles läuft weiter. | | |
| 110 | Den Backend-Prozess beenden (Prozess-ID in `backend.json`): Die Seitenleiste meldet es, ein neues Backend startet, Enter setzt die Session fort. Gleich nochmals beenden: Die App bietet «Erneut versuchen» an. | | |
| 111 | Die App ein zweites Mal starten: Das offene Fenster kommt nach vorn. | | |
| 112 | Während des Downloads eines Updates das Fenster schliessen: Es wird nichts installiert, die Sessions laufen weiter. | | |
| 113 | Mit geschlossenem Fenster und laufender Session den Windows-Installer von Hand starten, dann die App deinstallieren: Beide fragen vorher; bei «Abbrechen» läuft die Session weiter, sonst endet auch das Backend. | | |
| 114 | Mit laufender Session eine andere Version der App starten: Sie fragt, ob das Backend der alten Version beendet werden soll; «Abbrechen» macht mit ihm weiter. Ohne laufende Session ersetzt sie es ohne Frage. | | |
| 115 | Version 0.6.44 mit ihrem alten Updater auf das neue Release aktualisieren: Die neue Version startet, die Sessions stehen in der Liste. | | |
| 116 | AppImage: Fenster schliessen, während eine Session läuft, und wieder öffnen: Die Session läuft noch. Danach ein Update installieren: Die Datei behält ihren Namen und startet als neue Version. | | |
| 117 | Automatisch, ohne Installation: `npm run dist`, `npm run test:package`, dann `npm run test:gui` mit `GUI_PACKAGED=dist/win-unpacked`. | | |

## Befehl `claude-sessions`

Vorher den `PATH` des Benutzers notieren («Umgebungsvariablen für dieses Konto bearbeiten»).

| Nr. | Prüfung | GUI | TUI |
|---|---|---|---|
| 118 | Installer von Hand starten, neues Terminal öffnen: `claude-sessions` startet in Windows Terminal, PowerShell, cmd und Git Bash. Im `PATH` ist genau ein Eintrag dazugekommen, alle anderen sind unverändert, Variablen wie `%USERPROFILE%` sind noch Variablen. | | |
| 119 | Den Installer nochmals starten: Der Eintrag steht nur einmal da. | | |
| 120 | Den Eintrag löschen und die App über die Versionszeile aktualisieren: Er kommt nicht zurück. | | |
| 121 | Die App deinstallieren: Der Eintrag ist weg, alle anderen sind unverändert. | | |
| 122 | Linux: AppImage mit `--tui` starten und den Befehl aus `docs/index.md` anlegen: Beide öffnen die Terminal-Oberfläche mit den Sessions des Fensters. | | |

## Plugins und Skill-Verlauf

| Nr. | Prüfung | GUI | TUI |
|---|---|---|---|
| 123 | Einen Skill mit `/name argumente` tippen und Claude einen aufrufen lassen: Beide stehen im Skill-Verlauf, die neusten zuunterst, mit Zeit, «Du» bzw. «Claude» und der ersten Zeile der Argumente. Die Box scrollt mit, nach dem Hochscrollen bleibt sie stehen, bis man wieder ganz unten ist. `/model` erscheint nicht. | | |
| 124 | Verlauf auf- und zuklappen (GUI: Titel der Box, TUI: `F6` und Leertaste): Zugeklappt bekommt das Terminal den Platz zurück. Nach einem Neustart der App ist es wie zuletzt. | | |
| 125 | Einen Eintrag mit mehrzeiligen Argumenten anklicken: Sie stehen ganz da. TUI: Enter oder Doppelklick, ein einfacher Klick wählt nur aus. | | |
| 126 | Die Session neu starten und `/clear` ausführen: Der Verlauf bleibt vollständig. Einen Fork anlegen: Seiner ist leer. | | |
| 127 | Eine Session ohne Skills wählen: «Noch kein Skill benutzt.» Die Box muss dafür offen sein. | | |
| 133 | Den linken Rand der Spalte ziehen: Sie wird breiter und schmaler, höchstens halb so breit wie das Fenster. Nach einem Neustart der App hat sie dieselbe Breite. | | — |
| 135 | `F6` aus Claude und aus der Liste drücken, dann `Esc`: Der Fokus geht zur Box und dorthin zurück, wo er war. Die Buchstaben gelten in der Box nur dem Plugin. | | |
| 136 | Das Todo-Plugin aus `docs/plugins.md` in den Plugin-Ordner legen und einschalten: Eine Rückfrage nennt die Rechte. Danach steht seine Box neben dem Skill-Verlauf. | | |
| 137 | Den Prozess des Plugins im Task-Manager beenden: Nur seine Box zeigt einen Fehler, die Sessions laufen weiter. «Neu starten» bringt sie zurück. | | |
| 138 | Terminal unter 140 Zeichen Breite: Die Boxen erscheinen nur mit Fokus und liegen über Claude. | — | |

## Tray-Icon

| Nr. | Prüfung | GUI | TUI |
|---|---|---|---|
| 128 | App öffnen: Das Icon erscheint im Tray, der Tooltip nennt Sessions und wie viele arbeiten. Fenster bzw. Terminal-Oberfläche schliessen, ohne dass eine Session läuft: Das Icon verschwindet nach etwa einer Minute mit dem Backend. | | |
| 129 | Eine Freigabe auslösen: Das Icon bekommt einen gelben Punkt, das Menü nennt Session und Werkzeug. Nach der Antwort ist beides weg. | | |
| 130 | «Claude Code und Plugins aktualisieren» im Menü: Der Eintrag zeigt die Schritte, danach steht das Ergebnis darunter, und veraltete Sessions starten neu wie nach dem Knopf in der Seitenleiste. | | |
| 131 | «Alles beenden…», dann den Eintrag im Untermenü: Sessions, Backend und Icon enden. | | |
| 132 | Terminal-Oberfläche über SSH ohne Display: Kein Icon, kein Eintrag in `backend.log`. | — | |
| 134 | Fenster und Taskleiste zeigen das Icon der App (Kreis mit `>_`), unter Linux nach dem Eintragen des AppImage ins Menü. | | — |
| 135 | In einer Session `/background` eingeben, dann «Alles beenden» und die App neu öffnen: Die Session öffnet sich wieder, eine offene Frage steht noch da, und die Session ist rot. Nach `claude stop <id>` und Enter läuft sie wieder normal. | | |
