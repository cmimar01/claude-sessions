---
title: Claude Sessions
---

# Claude Sessions

Claude Sessions ist eine Desktop-App (Electron), die mehrere Claude-Code-Sessions in einem Fenster hält. Jede Session läuft als eigener `claude`-Prozess in einem eingebetteten Terminal. Die Liste links zeigt, welche Session gerade arbeitet und welche auf Eingabe wartet. Die Prozesse gehören einem Backend im Hintergrund: Wer das Fenster schliesst, beendet keine Session. Dieselben Sessions zeigt auch die [Terminal-Oberfläche](#terminal-oberfläche), der Befehl dafür heisst `claude-sessions`.

Die App ist ein Wrapper um die installierte Claude-Code-CLI. Sie ersetzt weder Anmeldung noch Berechtigungen von Claude Code. Ins Internet verbindet sie sich selbst nur für Updates bei GitHub. Details stehen unter [Sicherheit und Datenschutz](sicherheit-und-datenschutz.md).

## Voraussetzungen

- Claude Code ist installiert und angemeldet. Die App sucht zuerst `~/.local/bin/claude(.exe)` (native Installation), sonst `claude` im `PATH`.
- Windows: `curl.exe` unter `%SystemRoot%\System32` (seit Windows 10 vorhanden). Linux: `curl` im `PATH`.

## Installation

**Release-Build:** Unter [Releases](https://github.com/cmimar01/claude-sessions/releases) liegen ein Windows-Installer (`.exe`, NSIS) und ein Linux-AppImage. Die Builds entstehen per GitHub Actions aus `master`: Erhöht ein Merge die Version in `package.json`, setzt der Workflow den Tag `v<version>` auf diesen Commit und baut das Release. Es bleibt ein Entwurf, bis Installer, AppImage und `latest*.yml` hochgeladen sind. Erst dann finden es die installierten Apps. Scheitert ein Build, bleibt der Entwurf liegen. Die Builds sind nicht code-signiert, Windows SmartScreen warnt deshalb beim ersten Start. Ein Ruleset im Repository verbietet, `v*`-Tags anzulegen, zu verschieben oder zu löschen. Nur der Workflow darf es, über einen Deploy-Key.

**Befehl `claude-sessions`:** Der Windows-Installer trägt den Ordner `bin` der App in den `PATH` des Benutzers ein, üblich ist `%LOCALAPPDATA%\Programs\claude-sessions\bin`. Darin liegt nur der Befehl. Alle anderen Einträge bleiben, wie sie sind. Schon offene Terminals kennen den Befehl erst, wenn man sie neu öffnet. Steht der Ordner schon im `PATH`, kommt er nicht ein zweites Mal dazu. Wer den Eintrag löscht, bekommt ihn durch ein Update der App nicht zurück, wohl aber, wenn er den Installer von Hand startet. Die Deinstallation entfernt den Eintrag. Lässt sich der `PATH` nicht ändern, etwa weil eine Richtlinie PowerShell sperrt, installiert der Installer die App trotzdem. Dann trägt man den Ordner selbst ein, unter «Umgebungsvariablen für dieses Konto bearbeiten» im Startmenü.

Unter Linux ändert die App nichts am System. Das AppImage startet mit `--tui` die Terminal-Oberfläche und braucht dafür dieselben Bibliotheken wie für das Fenster. Den Befehl legt man einmal selbst an, mit dem Pfad des eigenen AppImage:

```sh
mkdir -p ~/.local/bin
printf '#!/bin/sh\nexec "$HOME/Applications/claude-sessions.AppImage" --tui "$@"\n' > ~/.local/bin/claude-sessions
chmod +x ~/.local/bin/claude-sessions
```

`~/.local/bin` muss dafür im `PATH` stehen. Ein Update behält den Namen des AppImage, der Befehl gilt also weiter.

Das Fenster meldet sich als `claude-sessions`. Unter Wayland findet der Desktop sein Icon über einen Desktop-Eintrag mit `StartupWMClass=claude-sessions`. Das AppImage bringt einen solchen Eintrag mit. Werkzeuge, die AppImages ins Menü eintragen, übernehmen ihn beim Eintragen. Ein Eintrag aus Version 0.8.0 oder älter trägt noch `StartupWMClass=Claude Sessions`. Dann zeigt die Taskleiste ein Ersatz-Icon, bis man das AppImage neu einträgt oder die Zeile ändert.

**Änderungen an `master`:** Nur über Pull Requests, die per Squash gemergt werden. Ein Ruleset verbietet direkte Pushes, Force-Pushes und das Löschen von `master`, für alle, auch für Admins. Gemergt werden kann erst, wenn der Workflow «Tests» auf Windows und Linux grün ist (`npm test` und `go test`) und der Branch auf dem Stand von `master` ist.

**Vorabversion:** Unter Actions, "Vorabversion", "Run workflow" einen Branch wählen (oder `gh workflow run prerelease.yml --ref <branch>`). Der Lauf baut Installer und AppImage mit der Version `<version>-pre.<laufnummer>` und legt sie als Artefakte am Lauf ab, 14 Tage lang. Tag und Release entstehen nicht, installierte Apps sehen die Vorabversion nicht. Nach der Installation bietet sie das nächste stabile Release an, das neuer ist. Wer testen will, erhöht deshalb vorher die Version im Branch.

**Updates:** Das Backend der installierten App prüft beim Start und danach alle 4 Stunden, ob unter Releases eine neuere Version liegt. Dafür liest es nur eine kleine Datei. Ein Klick auf die Versionszeile unten in der Seitenleiste («Nach Updates suchen») prüft sofort. Gibt es eine neuere Version, steht dort «Version X ist da. Client und Backend jetzt aktualisieren?». Erst der Klick darauf lädt sie. Laufen Sessions, nennt die App vorher ihre Zahl und wie viele arbeiten; «Abbrechen» ändert nichts. Ist die Datei geladen und geprüft, enden Sessions, Backend und Fenster, die neue Version wird installiert und die App startet wieder. Unter Windows zeigt der Installer dabei seinen Fortschritt. Mit Enter gehen die Sessions weiter. Scheitert der Download, laufen die Sessions unberührt weiter, und die Meldung nennt die Seite mit den Releases. Scheitert die Installation danach, nennt die App den Grund beim nächsten Start. Wer nicht klickt, behält seine Version, auch wenn das Fenster geschlossen wird. In der Terminal-Oberfläche startet V das Update. Sie beendet sich dafür, der Installer läuft ohne Fenster, und danach öffnet man sie selbst wieder. Aus dem Quellcode gestartet, prüft die App nicht.

Auf Linux ersetzt das Update das AppImage unter seinem bisherigen Namen, auch wenn darin eine ältere Version steht. Ist es dort nicht schreibbar, nennt die Meldung die Seite mit den Releases.

Hinter einem Proxy gilt die Umgebungsvariable `HTTPS_PROXY` (Ausnahmen in `NO_PROXY`), Zertifikate kommen auch aus dem Zertifikatsspeicher des Systems. Die Proxy-Einstellungen von Windows, Skripte zur Proxy-Konfiguration (PAC) und die Anmeldung am Proxy mit dem Windows-Konto kennt das Backend nicht. Dort lädt man den Installer von Hand.

**Von Hand installieren oder deinstallieren:** Läuft das Backend noch, beendet der Windows-Installer es zuerst. Laufen Sessions, fragt er vorher, ausser im stillen Modus (`/S`), dort enden sie ohne Rückfrage. Während Claude Code und Plugins aktualisiert werden, wartet er oder bricht ab. Reagiert das Backend nicht, hilft ein Neustart des Computers.

**Andere Version des Backends:** Läuft beim Öffnen noch das Backend einer anderen Version, ersetzt die App es ohne Rückfrage, wenn keine Session läuft. Sonst fragt sie. «Abbrechen» macht mit dem alten Backend weiter; versteht die App dieses nicht mehr, schliesst sie sich.

**Aus dem Quellcode:**

```sh
npm ci
npm start      # Fenster
npm run tui    # Terminal-Oberfläche
```

Node.js-Version laut `.nvmrc`: 24. Das Backend läuft dabei mit dem Node.js, das den Befehl ausführt. Der Release-Build bringt sein eigenes Node.js mit (`scripts/fetch-node.js`). Mit der Umgebungsvariable `CLAUDE_SESSIONS_DATA_DIR` legt die App alle ihre Daten in einen anderen Ordner und läuft so neben der installierten App, ohne deren Sessions anzufassen. Nur eingefügte Bilder liegen weiter im gemeinsamen Temp-Ordner.

`npm run tui` arbeitet ohne diese Variable mit den echten Sessions, im selben Ordner wie die installierte App. Vorher die installierte App schliessen oder die Variable setzen: Bis Version 0.6.44 kennt die App kein Backend, und beide würden einander die Liste der Sessions überschreiben.

`npm run tui:demo` ist für die Arbeit am Code: Es öffnet die Terminal-Oberfläche mit erfundenen Sessions, einem nachgeahmten Claude und eigenen Ordnern im Temp-Ordner. Die eigenen Sessions und das installierte Claude Code bleiben unberührt. Nach einer Minute erscheint ein erfundenes Update. Am Schluss räumt die Demo alles weg.

## Bedienung

| Aktion | So geht's |
|---|---|
| Neue Session | «Neue Session», Arbeitsverzeichnis wählen, «Starten». Existiert der Ordner nicht, bleibt das Formular offen und es entsteht keine Session. Ohne Namen heisst die Session zuerst wie ihr Ordner und danach wie die ersten 40 Zeichen des ersten Prompts |
| Session aus einem Link | Statt eines Namens einen `http`/`https`-Link einfügen, etwa zu einem Ticket oder Pull Request. Die Session heisst sofort nach dem Link: `ABC-123` bei einem Issue-Key, `repo#38` bei Pull Requests, Issues und Merge Requests, sonst Host und letztes Pfadsegment. Projekt-Key oder Repo werden zum Tag. Im Hintergrund fragt die App `claude -p` nach dem Seitentitel und benennt die Session danach um, wenn sie bis dahin niemand umbenannt hat. Den Titel einer privaten Seite bekommt der Aufruf nur, wenn Claude Code dort Zugang hat, etwa über einen MCP-Server des Dienstes mit Lese-Tools. Liefert der Aufruf keinen Titel, bleibt der Name aus dem Link. Claude bekommt den Link beim Start der Session als Kontext mit ("Diese Session gehört zu …"), auch nach Resume, `/clear` und Compact. Den Inhalt der Seite liest Claude erst, wenn es ihn braucht, mit seinen eigenen Zugängen. Der Link bleibt an der Session, «Link öffnen» im Kontextmenü öffnet ihn |
| Einstellungen | Zahnrad unten rechts in der Seitenleiste klappt sie auf und wieder zu. Alle Einstellungen bleiben über Neustarts der App erhalten |
| Standardpfad | Feld in den Einstellungen; gilt als Vorgabe für neue Sessions |
| Augenschonendes Terminal | Checkbox in den Einstellungen. Das Terminal zeigt dann hellgraue Schrift auf dunkelgrauem Grund statt Weiss auf Schwarz und hat mehr Zeilenabstand. Gilt sofort für alle Sessions. Farben, die Claude Code selbst setzt, bleiben unverändert |
| Berechtigungen überspringen | Checkbox in den Einstellungen. Sessions starten dann mit `--dangerously-skip-permissions`; laufende Sessions erst nach dem nächsten Start. |
| Als Administrator starten | Nur Windows. Checkbox in den Einstellungen. Jede Session startet dann über `sudo` von Windows mit Administratorrechten, die App selbst braucht keine. Je nach Benutzerkontensteuerung fragt Windows bei jedem Start nach. Laufende Sessions bekommen die Rechte erst nach dem nächsten Start. Die Checkbox erscheint nur, wenn dein Konto zu den Administratoren gehört und `sudo` in den Windows-Einstellungen für Entwickler im Modus «Inline» eingeschaltet ist. Das prüft das Backend bei seinem Start |
| Session öffnen | Eintrag links anklicken; ein beendeter Prozess startet automatisch neu (`--resume`) |
| Pfad oder Link markieren | Doppelklick auf einen Dateipfad oder eine `http(s)`-Adresse im Terminal markiert sie ganz und kopiert sie in die Zwischenablage, auch Pfade mit Leerzeichen. Bei mehreren möglichen Enden gewinnt der längste Pfad, den es auf der Platte gibt. Bei Pfaden, die Claude Code umbricht, markiert die App nur den Teil in der angeklickten Zeile, kopiert aber den ganzen Pfad |
| Datei öffnen | Strg+Klick auf einen Dateipfad im Terminal, etwa ein Scratch-File oder `main.js:42`. Der Explorer zeigt die Datei markiert an, Ordner öffnet er direkt. Relative Pfade gelten ab dem Arbeitsverzeichnis der Session, auch Pfade mit Leerzeichen und solche, die Claude Code umbricht. Umgebungsvariablen wie `%APPDATA%` löst die App auf. Gibt es die Datei nicht, ertönt ein Signalton |
| Sessions filtern | Text ins Feld über der Liste tippen. Aktive und archivierte Sessions zeigen nur noch Einträge, deren Name, Notiz, Arbeitsverzeichnis oder Tags jedes eingegebene Wort enthalten. Ein Wort mit `#` sucht nur in den Tags, nach Wortanfang: `#ref` findet `#refinement`. Das Archiv klappt dabei auf |
| Notiz | Freitext für dich, etwa was in der Session ansteht. Beim Anlegen im Feld «Notiz» oder später per Rechtsklick, «Notiz bearbeiten…», Enter speichert, leer speichern entfernt sie. Die Notiz steht unter dem Namen, gekürzt auf eine Zeile, ganz im Tooltip. Der Filter sucht auch darin. Claude sieht die Notiz nicht |
| Tags vergeben | Rechtsklick auf einen Eintrag, «Tags bearbeiten…», Tags durch Leerzeichen getrennt eintippen (`#refinement #bdd`, das `#` ist optional), Enter speichert. Die Tags stehen unter dem Namen; ein Klick auf einen Tag filtert die Liste danach |
| Beendete Session neu starten | Im Terminal Enter drücken |
| Fenster schliessen | Die Sessions laufen weiter, eine Benachrichtigung nennt ihre Zahl. Beim nächsten Öffnen zeigt die Liste sofort ihren Status, und jede Session hat ihren Bildschirm samt Verlauf noch |
| Alles beenden | Knopf in den Einstellungen. Beendet alle Sessions, das Backend und die App. Laufen noch Sessions, fragt die App vorher und nennt, wie viele davon arbeiten. Während Claude Code und Plugins aktualisiert werden, geht das nicht |
| Text einfügen | Strg+V oder Rechtsklick ohne Markierung |
| Bild einfügen | Strg+V mit Bild in der Zwischenablage |
| Bild ansehen | Strg+Klick auf `[Image #N]` im Terminal. Die App holt das Bild aus dem Transcript der Session, legt es im Temp-Ordner unter `claude-sessions` ab und öffnet es im Standard-Bildbetrachter. Beim Start des Backends und danach alle 4 Stunden löscht die App dort Bilder, die älter als einen Tag sind. Steht dieselbe Nummer mehrmals im Transcript, gilt das jüngste Bild. Ohne Treffer ertönt ein Signalton |
| Kopieren | Text markieren, Rechtsklick. Hat Claude Code die Maus übernommen, kopiert es die eigene Markierung beim Loslassen selbst (OSC 52) |
| Befehle als Session starten | Befehle in der Ausgabe markieren, bis und mit der Zeile, die mit `claude` beginnt; oben rechts erscheint «Als Session starten». Hat Claude Code die Maus übernommen, markiert es selbst und kopiert beim Loslassen; der Knopf erscheint dann, sobald die Kopie in der Zwischenablage liegt. Die App übernimmt aus der Markierung nur Zeilen, deren erstes Wort ein ausführbarer Befehl ist, und zeigt sie vor dem Start zur Bestätigung. Befehle vor der `claude`-Zeile laufen einmalig als Vorbereitung im Arbeitsverzeichnis der aktuellen Session (Windows: PowerShell), schlägt einer fehl, startet Claude nicht. `cd`-Zeilen legen das Arbeitsverzeichnis der neuen Session fest. Die Argumente der `claude`-Zeile, etwa `--plugin-dir`, gelten auch bei jedem Neustart, Fork und im Resume-Befehl; `-n` setzt den Namen |
| Link öffnen | Strg+Klick auf einen Link oder eine URL im Text (nur `http`/`https`). Hat Claude Code die Maus übernommen, öffnet es den Link selbst |
| Neue Zeile im Prompt | Strg+Enter oder Shift+Enter |
| Session durchsuchen | Strg+F öffnet die Suche im Transcript-Modus von Claude Code (Strg+O, dann `/`). `n`/`N` springt zum nächsten oder vorigen Treffer, Esc oder `q` schliesst den Modus. Sessions starten dafür immer im Fullscreen-Modus |
| Skill-Verlauf | Eine der Boxen rechts vom Terminal, siehe «Plugins». Ihr Titel zählt die Skills der Session. Sie zeigt je Skill die Zeit (an älteren Tagen das Datum), wer ihn gestartet hat (du oder Claude) und die erste Zeile der Argumente, die neusten zuunterst. Die Box scrollt mit, ausser du hast nach oben gescrollt. Ein Klick auf einen Eintrag zeigt die Argumente ganz. Neustart, Resume und `/clear` behalten den Verlauf, ein Fork beginnt mit einem eigenen. Eingebaute Befehle wie `/model` und Skills, deren Aufruf fehlgeschlagen ist, erscheinen nicht. In der Terminal-Oberfläche öffnet ihn die Taste S |
| Plugins | Rechts vom Terminal hat jedes eingeschaltete Plugin eine Box. Ein Klick auf den Titel klappt sie auf und zu. Sind alle zu, bleibt ein Streifen. Am linken Rand lässt sich die Breite ziehen, von 160 Pixeln bis zur halben Fensterbreite. Die App merkt sich beides. F6 führt mit der Tastatur zu den Boxen und zurück. Ein- und ausgeschaltet werden Plugins in den Einstellungen. [Plugins](plugins.md) beschreibt die Tasten und wie man selbst eines schreibt |
| Frühere Prompts der Session | Alt+Pfeil hoch / Alt+Pfeil runter |
| Status «arbeitet» zurücksetzen | Esc oder Strg+C |
| Claude Code und Plugins aktualisieren | Knopf oben in der Seitenleiste. Führt nacheinander `claude update`, `claude plugin marketplace update` und `claude plugin update` für jedes Plugin aus einem konfigurierten Marketplace aus. Plugins aus dem claude.ai-Konto (`@synced`) und von Claude Code mitgelieferte (`@builtin`) lassen sich so nicht aktualisieren und bleiben aussen vor. Plugins, die ihr Marketplace nach dem Aktualisieren der Marketplaces nicht mehr führt, deinstalliert es mit `claude plugin uninstall`. Ein Kasten in der Seitenleiste zeigt danach die geänderten Versionen und, was fehlgeschlagen ist. Das Update läuft auch bei geschlossenem Fenster zu Ende. Laufende Sessions mit altem Stand bekommen ein ↻ hinter dem Namen, auch wenn schon vorher ausserhalb der App aktualisiert wurde. Nach dem Update startet das Backend alle markierten Sessions selbst neu, ohne die Ansicht zu wechseln. Dasselbe tut «Veraltete Sessions neu starten» im Kontextmenü, etwa nach einem Update ausserhalb der App. Wartende starten sofort neu. Arbeitende und solche mit offener Freigabe starten neu, sobald Claude die Antwort beendet hat. Bricht man eine Antwort mit Esc ab, wartet die Session bis zum Ende der nächsten Antwort. Text, der im Eingabefeld steht, aber nicht abgeschickt ist, geht beim Neustart verloren |

## Status in der Liste

Die Liste ist nach der letzten eigenen Nachricht sortiert, ein Statuswechsel verschiebt keinen Eintrag. Den Status zeigt das Symbol vor dem Namen:

| Symbol | Status | Bedeutung |
|---|---|---|
| rotes ■, Name fett | Braucht Freigabe | Claude wartet auf eine Berechtigung oder ein MCP-Server auf eine Antwort |
| gelber Punkt, pulsierend | Claude arbeitet | Prompt abgeschickt oder Tool läuft |
| oranges ◆, Name fett | Wartet auf dich | Claude ist fertig, und die Session war in dem Moment nicht im Blick |
| grüner Punkt, gedämpft | Läuft | Prozess läuft, wartet auf Eingabe, bereits gesehen |
| kein Symbol | Nicht gestartet | Kein Prozess |

Solange mindestens eine Session arbeitet (gelber Punkt), fordert die App beim System an, bei Inaktivität nicht in den Standby zu gehen. Der Bildschirm darf ausgehen. Bei einer offenen Freigabe gilt die Anforderung nicht. Auf Geräten mit Modern Standby (S0) schützt Windows damit nur die App selbst, nicht sicher die `claude`-Prozesse. Dort muss in den Energieeinstellungen der Standby bei Inaktivität auf «Nie» stehen. Zuklappen, Ein/Aus-Taste und «Energie sparen» im Startmenü kann die App nicht verhindern.

Ein blaues ↻ hinter dem Namen heisst: Seit dem Start der Session hat sich etwas geändert, das Claude Code nur beim Start liest. Dazu gehören Claude Code selbst, ein Plugin, das für diese Session installiert ist, `~/.claude/CLAUDE.md`, `~/.claude/rules`, die `CLAUDE.md` und `.claude/rules` im Ordner der Session und darüber sowie das `MEMORY.md` des Projekts. Die App prüft das alle 10 Sekunden, egal ob die Änderung vom Knopf, von `claude plugin update` im Terminal oder von einer anderen Session kommt. Sie vergleicht Inhalte, nicht Änderungszeiten: Neu geschriebene Dateien mit gleichem Inhalt zählen nicht. Schreibt eine Session selbst eine Memory, bekommt auch sie das ↻.

«Wartet auf dich» erlischt, sobald die Session geöffnet wird. «Braucht Freigabe» bleibt dagegen stehen, bis die Freigabe beantwortet ist: Claude führt das Werkzeug aus, du schickst einen Prompt, brichst mit Esc ab, oder Claude beendet die Antwort.

Offene Freigaben aller Sessions sammelt der rot umrandete Block «Freigaben» über der Liste, die älteste zuoberst. Jede Zeile nennt Session, Werkzeug, den Befehl oder Pfad und die Wartezeit; ein Klick öffnet das Terminal der Session, dort beantwortest du die Freigabe. Liegt das Fenster im Hintergrund, meldet Windows jede neue Freigabe zusätzlich als Benachrichtigung, ein Klick darauf öffnet die Session. Ist das Fenster geschlossen, meldet das Backend die Freigabe. Ein Klick auf diese Meldung öffnet die App nicht. Fragt Claude in einer Session mehrmals hintereinander, zeigt der Block die jüngste Frage.

Der Fenstertitel zeigt die Zahl der offenen Freigaben und der wartenden Sessions, etwa «(1 Freigabe · 2 neu)», und liegt das Fenster im Hintergrund, blinkt der Taskleisten-Knopf, wenn eine Session hinzukommt. Ein roter Zähler am App-Icon in der Taskleiste zeigt die Summe beider Zahlen. Unter Linux erscheint er nur, wenn die Desktop-Umgebung Zähler am Icon unterstützt.

Das Kontextmenü (Rechtsklick auf einen Eintrag) bietet: Umbenennen, Notiz bearbeiten, Tags bearbeiten, Resume-Befehl kopieren, Ordner öffnen, Link öffnen (nur bei Sessions aus einem Link), Neu starten, Session beenden, Arbeitsverzeichnis ändern, Als neue Session forken, Veraltete Sessions neu starten, Archivieren/Wiederherstellen und Endgültig entfernen. Das Archiv zeigt die zuletzt archivierte Session zuoberst. Vor dieser Sortierung archivierte Sessions reihen sich nach ihrer letzten Aktivität ein. «Entfernen» löscht nur den Listeneintrag; das Transcript von Claude Code bleibt erhalten und ist mit `claude --resume <id>` weiter erreichbar.

Löscht man eine Session ausserhalb der App, etwa in Claude Desktop, verschwindet ihr Transcript. Die App entfernt solche Einträge selbst, beim Start des Backends und danach alle 4 Stunden, aus der Liste und aus dem Archiv. Ausgenommen sind laufende Sessions und solche, die noch keinen Prompt bekommen haben, denn Claude Code legt das Transcript erst mit dem ersten Prompt an. Fehlt der Ordner `~/.claude/projects` ganz, entfernt die App nichts.

**Sessions im Hintergrund von Claude Code:** Mit `/background` gibt man eine Session an einen Dienst von Claude Code ab. Sie läuft dort weiter, auch wenn die App alle Sessions beendet oder aktualisiert wird. Beim Öffnen verbindet sich die App mit ihr (`claude attach`), statt sie neu zu starten. Beenden, Neu starten, Archivieren und Entfernen trennen nur die Verbindung. Ganz beendet sie `claude stop <id>`, danach setzt Enter sie wie gewohnt fort. Ob sie arbeitet oder auf eine Antwort wartet, liest die App jede Sekunde aus den Notizen von Claude Code. Statt des Werkzeugs steht bei einer Freigabe dann «Rückfrage».

## Terminal-Oberfläche

`claude-sessions` zeigt die Sessions in einem Terminal, links die Liste, rechts Claude. Der Befehl geht in Windows Terminal, PowerShell, cmd und Git Bash. `claude-sessions --session <Kennung>` öffnet gleich diese Session und übernimmt dafür von einer anderen offenen Oberfläche, ohne zu fragen. Das ist für andere Programme gedacht, die Kennungen stehen als `id` in `sessions.json`. `claude-sessions --version` nennt die Version, `claude-sessions --help` die Aufrufe.

Fenster und Terminal-Oberfläche benutzen dasselbe Backend, aber nur eine der beiden ist verbunden. Ist die andere offen, fragt die neue, ob sie übernehmen soll. Beim Wechsel beendet sich die bisherige, die Sessions laufen weiter. Wer die Terminal-Oberfläche oder das Terminal schliesst, beendet ebenfalls keine Session.

### Andere Programme

Ein eigenes Programm kann sich neben Fenster oder Terminal-Oberfläche mit dem Backend verbinden, ohne sie zu verdrängen. Es meldet sich wie sie mit dem Token aus `backend.json`, aber als `kind: 'program'` (siehe `client/connection.js`). Läuft kein Backend, startet `claude-sessions --background` eines. Ohne Verbindung und ohne laufende Session endet es nach einer Minute.

| Aufruf | Wirkung |
|---|---|
| `list` | Sessions und ihr Status. Änderungen meldet das Backend als Ereignis |
| `start-session` mit `cwd`, wahlweise `name`, `link`, `tags`, `prompt` | legt eine Session an und startet sie, auch wenn niemand sie öffnet. Antwortet mit der Kennung |
| `send-message` mit `id`, `text` | schickt Claude eine Nachricht. Eine beendete Session geht damit weiter |
| `remove` mit `id` | beendet die Session und entfernt den Eintrag, wie «Entfernen» |

`send-message` antwortet, sobald Claude die Nachricht angenommen hat. Abgelehnt wird sie, wenn Claude arbeitet (`session-busy`), auf eine Antwort wartet (`session-asks`), noch nicht bereit ist (`not-ready`) oder die Session im Hintergrund von Claude Code läuft (`in-background`). Hat jemand seit der letzten Nachricht in der Session getippt, lautet der Code `input-unclear`, damit sich nichts vermischt. Mit `isInputEmpty: true` geht sie trotzdem hinein. `unconfirmed` heisst, dass sie getippt ist, Claude sie aber nicht bestätigt hat.

Das Terminal muss mindestens 60 Spalten und 15 Zeilen haben. Ab 100 Spalten stehen Liste und Claude nebeneinander, darunter ist nur eines davon zu sehen.

### Tasten

In der Liste wirken einzelne Buchstaben sofort. Das Feld «Aktionen» nennt sie, die unterste Zeile die übrigen Tasten.

| Taste in der Liste | Wirkung |
|---|---|
| ↑ ↓, Bild↑ Bild↓, Pos1, Ende | Session wählen. Läuft sie, zeigt die rechte Seite ihren Bildschirm |
| Enter oder F2 | Zu Claude wechseln. Läuft die Session nicht, startet sie. Auf der Zeile «Archiv» klappt Enter das Archiv auf und zu |
| F3 | Zur nächsten wartenden Session |
| / | Filtern, auch mit `#tag`. Enter behält den Filter, Esc löscht ihn |
| N | Neue Session. Tab vervollständigt den Pfad |
| U | Umbenennen |
| O | Notiz und Tags |
| R | Neu starten |
| F | Forken |
| A | Archivieren, bei einer archivierten Session wiederherstellen |
| M | Mehr zur Session: K kopiert den Resume-Befehl, O öffnet den Ordner, L den Link, B beendet die Session, V ändert das Arbeitsverzeichnis, N startet veraltete Sessions neu, E entfernt die Session endgültig |
| P | Claude Code und Plugins aktualisieren, danach das Ergebnis zeigen |
| E | Einstellungen und Suche nach Updates der App |
| V | Neue Version der App installieren, wenn eine da ist |
| S, F6 | Zu den Plugins, etwa zum Skill-Verlauf. Esc oder F6 führt zurück, F6 geht auch aus Claude. Die weiteren Tasten stehen unter [Plugins](plugins.md#bedienung) |
| X oder zweimal Strg+C | Terminal-Oberfläche schliessen, die Sessions laufen weiter |
| Q | Alles beenden: alle Sessions, das Backend und die Terminal-Oberfläche. Laufen Sessions, fragt sie vorher |

| Taste bei Claude | Wirkung |
|---|---|
| F2 oder Strg+Q | Zurück zur Liste |
| F3 | Zur nächsten wartenden Session |
| F4 | Vollbild ein und aus |
| Umschalt+Enter oder Strg+Enter | Neue Zeile im Prompt |
| Strg+↑ / Strg+↓ oder Alt+↑ / Alt+↓ | Frühere Prompts der Session |
| Strg+F | Session durchsuchen |
| Alt+V | Bild aus der Zwischenablage einfügen. In Windows Terminal geht auch Strg+V |

Alle anderen Tasten gehen an Claude Code, auch Esc und Strg+C.

### Was vom Terminal abhängt

- **Umschalt+Enter** unterscheidet sich nur in Windows Terminal von Enter, unter Linux nur in Terminals mit dem Kitty-Tastaturprotokoll. Anderswo schickt es den Prompt ab. Unter Linux gilt dort dasselbe für Strg+Enter. Strg+J fügt überall eine neue Zeile ein.
- **Klassische Konsole aus Windows Terminal heraus:** Ein Konsolenfenster, das aus Windows Terminal gestartet wurde, erbt dessen Variable `WT_SESSION`. Die Terminal-Oberfläche hält es dann für Windows Terminal, und das Einfügen langer Texte dauert dort mehrere Sekunden. Dagegen hilft, die Variable vor dem Start zu löschen: `set WT_SESSION=` in cmd, `Remove-Item Env:WT_SESSION` in PowerShell.
- **Git Bash ohne Unterstützung für Pseudokonsolen** meldet, die Terminal-Oberfläche laufe nur in einem Terminal. Dort hilft der Aufruf `MSYS=enable_pcon claude-sessions` oder `winpty claude-sessions.cmd`.
- **Fenstermanager** wie GlazeWM fangen Tasten wie Alt+Pfeil ab, bevor das Terminal sie bekommt. Strg+Pfeil bewirkt dasselbe.
- **Kopieren** übernimmt das Terminal (OSC 52). Windows Terminal kann das, andere müssen es unterstützen.

### Maus und Zwischenablage

- **Liste:** Ein Klick wählt eine Session, ein Doppelklick öffnet sie. Ein Klick auf einen Tag filtert danach, ein Klick auf eine Freigabe geht zu ihrer Session. Das Mausrad blättert. In den Boxen der Plugins wählt ein Klick einen Eintrag, ein Doppelklick wirkt wie Enter, und ein Klick auf den Titel einer zugeklappten Box öffnet sie. Auch Aktionen, Tasten in der untersten Zeile sowie Felder und Knöpfe der Dialoge lassen sich anklicken. Ein Klick auf die andere Seite wechselt dorthin.
- **Bei Claude, wenn Claude Code die Maus übernommen hat:** Klicken, Ziehen und Mausrad gehen an Claude Code. Kopiert es etwas, landet das in der Zwischenablage.
- **Bei Claude, sonst:** Ziehen markiert Text nur auf der rechten Seite, auch über mehrere Zeilen und zurück in den Verlauf. Loslassen kopiert ihn. Rechtsklick kopiert eine Markierung. Ohne Markierung fügt er anders als im Fenster nichts ein, dafür gibt es Strg+V.
- **Pfade, Bilder und Links:** Das gilt auch, wenn Claude Code die Maus übernommen hat. Ein Doppelklick markiert und kopiert einen ganzen Pfad oder eine Adresse. Strg+Klick öffnet Ordner, Bild oder Webadresse und zeigt eine Datei in ihrem Ordner, auf dem Rechner, auf dem die Terminal-Oberfläche läuft. Gibt es das Ziel nicht, ertönt ein Signalton.
- **Als Session starten:** Enthält die Markierung oder die Kopie eine `claude`-Zeile, erscheint das in der untersten Zeile. F5 oder ein Klick darauf startet sie.
- **Umschalt+Ziehen** bleibt die Markierung von Windows Terminal selbst. Sie geht über beide Seiten hinweg.

### Unterschiede zum Fenster

- Eine neue Freigabe oder wartende Session meldet sich mit einem Signalton und im Titel des Terminals. Windows-Benachrichtigungen, das Blinken und den Zähler in der Taskleiste gibt es nicht, solange die Terminal-Oberfläche offen ist.
- Schrift, Schriftgrösse und Zeilenabstand bestimmt das Terminal. Die Einstellung «Augenschonendes Terminal» gibt es nur im Fenster.
- Ordner tippt man ein, statt sie in einem Dialog zu wählen.
- Startet die Terminal-Oberfläche das Backend, bekommen die Sessions die Umgebungsvariablen dieses Terminals, siehe [Backend](#backend).
- Stürzt die Terminal-Oberfläche ab, bringt sie das Terminal wieder in den normalen Zustand. Beendet jemand unter Windows alle ihre Prozesse gewaltsam, geht das nicht. Dann hilft es, den Tab zu schliessen.

## Backend

Das Backend ist ein eigener Prozess ohne Fenster. Fenster und Terminal-Oberfläche starten es, wenn noch keines läuft, und verbinden sich mit ihm. Es hält die `claude`-Prozesse, ihren Status und ihre Bildschirme. Die Sessions bekommen die Umgebungsvariablen, die beim Start des Backends galten. Damit eine Änderung wirkt, etwa am `PATH`, einmal «Alles beenden» und die App neu öffnen. Läuft keine Session mehr und ist weder Fenster noch Terminal-Oberfläche offen, beendet es sich nach kurzer Zeit selbst.

Endet das Backend unerwartet, enden auch die Sessions. Überlebt ein `claude`-Prozess, beendet ihn das neue Backend, bevor es Sessions startet. Es beendet nur Prozesse, die sicher vom alten Backend stammen. Programme, die Claude geöffnet hat, etwa ein Editor oder ein Server, laufen weiter. Ist bei einem Prozess nicht klar, ob er dazugehört, startet seine Session nicht, und das Terminal nennt den Prozess. Lässt sich auch beim nächsten Start des Backends nichts über ihn herausfinden, gilt er als fremd, und die Session startet wieder. Die Seitenleiste meldet das Ende des Backends, die App startet ein neues, und Enter im Terminal setzt eine Session fort. Endet auch das neue innert einer Minute, versucht es die App nicht weiter und bietet stattdessen den Knopf «Erneut versuchen» an.

Schlägt eine Aktion fehl, steht der Grund in einem Kasten in der Seitenleiste.

### Tray-Icon

Solange das Backend läuft, zeigt es ein Icon im Tray, auch wenn kein Fenster und keine Terminal-Oberfläche offen ist. Wartet eine Session auf eine Freigabe, trägt das Icon einen gelben Punkt. Das Icon ist ein eigenes kleines Programm (`claude-sessions-tray`, Go), das das Backend startet und das mit ihm endet. Ohne Display, etwa über SSH, startet es nicht. Unter Linux braucht der Desktop einen Tray nach StatusNotifierItem, bei KDE ist er dabei, GNOME braucht dafür eine Erweiterung.

Das Menü bietet nichts, was an Fenster oder Terminal-Oberfläche gebunden ist:

| Eintrag | Wirkung |
| --- | --- |
| Backend läuft · n Sessions, m arbeiten | Nur Anzeige, auch als Tooltip |
| Freigabe: Session · Werkzeug | Nur Anzeige, höchstens fünf Zeilen. Beantwortet wird die Freigabe in der Session |
| Claude Code und Plugins aktualisieren | Wie der Knopf in der Seitenleiste. Während des Updates steht dort der aktuelle Schritt, danach eine Zeile mit dem Ergebnis |
| Veraltete Sessions neu starten (n) | Wie im Kontextmenü |
| Alles beenden… | Im Untermenü bestätigt, beendet alle Sessions und das Backend. Ist ein Fenster oder eine Terminal-Oberfläche offen, startet sie danach ein neues, leeres Backend |

Aus dem Quellcode baut `npm run tray` das Programm nach `build/tray/`, dafür braucht es Go laut `tray/go.mod`. Ohne diesen Schritt startet das Backend kein Icon. Der Release-Build baut es selbst.

## Wo die App Daten ablegt

| Datei | Inhalt | Zugriff |
|---|---|---|
| `%APPDATA%\claude-sessions\sessions.json` (Linux: `~/.config/claude-sessions/`) | Name, Notiz, Arbeitsverzeichnis, Session-ID, Link, Zeitstempel, Archiv-Flag und -Zeitpunkt, zusätzliche `claude`-Argumente und noch nicht ausgeführte Vorbereitungsbefehle pro Session, bis zum Start der erste Prompt einer Session aus einem Plugin, frühere Session-IDs nach `/clear`, welche Plugins eingeschaltet und offen sind, ihre Einstellungen und die Breite ihrer Spalte | lesen, schreiben |
| `%APPDATA%\claude-sessions\backend.json` | Adresse, Prozess-ID und Zugangstoken des laufenden Backends | lesen, schreiben |
| `%APPDATA%\claude-sessions\running.json` | Prozess-ID, Session-ID und Startzeit der laufenden Prozesse, damit nach einem Absturz keiner übrig bleibt. Besteht nur, solange eine Session läuft | lesen, schreiben |
| `%APPDATA%\claude-sessions\backend.log`, `gui.log` | Fehler und wichtige Ereignisse von Backend und Fenster, ohne Prompts und Terminal-Inhalte. Ab 1 MB beginnt eine neue Datei, die alte bleibt als `.log.1` | schreiben |
| `%APPDATA%\claude-sessions\plugins\` | Eigene Plugins, jedes in einem Unterordner | lesen; ausführen erst, wenn du sie einschaltest |
| `%APPDATA%\claude-sessions\plugins.log` | Was eigene Plugins ausgeben. Ab 1 MB beginnt eine neue Datei | schreiben |
| `%APPDATA%\claude-sessions\crash.log` | Zeitpunkt, Grund und Exit-Code, wenn ein Prozess der App endet. Ein Absturz des Hauptprozesses hinterlässt hier keine Zeile, nur einen Dump | schreiben |
| `%APPDATA%\claude-sessions\updates` | Während eines Updates der Installer und eine Kopie von Node.js, nach einer gescheiterten Installation der Grund (`failed.json`). Das Backend löscht alles beim nächsten Start | lesen, schreiben |
| `%APPDATA%\claude-sessions\Crashpad\` | Minidumps bei Abstürzen. Sie enthalten Speicherinhalte der App und bleiben lokal | schreiben |
| `~/.claude/projects/*/<id>.jsonl` | Transcripts von Claude Code | Existenzprüfung; Inhalt nur bei Strg+Klick auf `[Image #N]`, um das Bild zu lesen, und für den Skill-Verlauf der gewählten Session |
| `~/.claude/history.jsonl` | Prompt-Verlauf von Claude Code | lesen bei Alt+Pfeil, gefiltert auf die eigene Session |
| `~/.claude/sessions/*.json` | Laufende Prozesse von Claude Code | lesen beim Start einer Session: Läuft sie im Hintergrund von Claude Code? Wenn ja, danach jede Sekunde ihr Status |

Die App schreibt nichts in `~/.claude` und ändert keine Einstellungen von Claude Code dauerhaft.
