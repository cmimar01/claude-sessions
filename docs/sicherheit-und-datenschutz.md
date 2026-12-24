---
title: Sicherheit und Datenschutz
---

# Sicherheit und Datenschutz

Stand der Prüfung: Version 0.6.11 (Commit `2dc4782`), November 2026. Erste Prüfung: Version 0.5.0 (Commit `cd7d43a`).

**Befund:** Die App schickt keine Inhalte an Dritte. Ihre einzige eigene Internetverbindung geht für Updates zu GitHub: Sie liest dort die neuste Version und lädt sie auf Klick. Alles, was sie speichert oder liest, bleibt lokal im Benutzerprofil. Was Claude Code selbst an Anthropic überträgt, ändert sich durch die App nicht: Es gelten dieselben Regeln wie beim Start von `claude` im Terminal. Einen Befund mit hohem Risiko im Code gibt es nicht. Die offenen Punkte betreffen die Herkunft des Release-Builds; das gilt für die erste Installation und für jedes Update.

Seit der Prüfung sind das Backend dazugekommen, das die `claude`-Prozesse hält, die Terminal-Oberfläche, der Befehl `claude-sessions` im `PATH`, ein mitgeliefertes Node.js und eigene Updates anstelle von `electron-updater`. Sie sind unten beschrieben, aber nicht Teil der Prüfung.

## Datenflüsse

| Fluss | Ziel | Inhalt |
|---|---|---|
| Terminal-Ein-/Ausgabe | lokaler `claude`-Prozess (Pseudo-Terminal) | Tastatureingaben, Ausgabe von Claude Code |
| Hook-Ereignisse | `http://127.0.0.1:<zufälliger Port>/<zufälliges Token>/…` | JSON der Claude-Code-Hooks `SessionStart`, `UserPromptSubmit`, `PermissionRequest`, `PostToolUse`, `PostToolUseFailure`, `Stop`, `Notification` |
| Verbindung zwischen Fenster oder Terminal-Oberfläche und Backend | lokale Named Pipe (Windows) bzw. Unix-Socket (Linux) | Tastatureingaben, Ausgabe der Terminals, Sessionliste |
| Protokolle | `backend.log` und `gui.log` im App-Datenordner | Fehler und Ereignisse, ohne Prompts, Terminal-Inhalte, Tokens und Hook-Daten |
| Sessionliste | `sessions.json` im App-Datenordner | Name, Pfad, Session-ID, Zeitstempel |
| Laufendes Backend | `backend.json` und `running.json` im App-Datenordner | Adresse, Prozess-ID und Token des Backends; Prozess-IDs, Startzeiten und Session-IDs der `claude`-Prozesse |
| Absturzdaten | `crash.log` und `Crashpad\` im App-Datenordner | Grund und Exit-Code beendeter Prozesse; Minidumps mit Speicherinhalten der App, darunter Terminal-Ausgaben. Nichts wird hochgeladen |
| Prompt-Verlauf | Lesen aus `~/.claude/history.jsonl` | nur Prompts der gewählten Session |
| Sessions im Hintergrund | Lesen aus `~/.claude/sessions` | beim Start einer Session, bei einer im Hintergrund danach jede Sekunde: Prozess, Art, Session-ID, Kurz-ID und Status der laufenden Prozesse von Claude Code |
| Skill-Verlauf | Lesen aus dem Transcript in `~/.claude/projects` | Name, Zeit und Argumente der Skills der gewählten Session; die App zeigt sie nur an und speichert sie nicht |
| Zwischenablage | lokal | Schreiben beim Kopieren und bei OSC 52 aus dem Terminal; Lesen beim Einfügen und, wenn Claude Code die Maus übernommen hat, beim Drücken und Loslassen der Maus, um «Als Session starten» anzubieten. Der Inhalt verlässt die App nur, wenn du ihn einfügst oder die Befehle bestätigst. Die Terminal-Oberfläche schreibt nur (OSC 52) und liest nie: Beim Einfügen schickt ihr das Terminal den Text, ein Bild liest Claude Code selbst |
| Eingefügte Bilder | Lesen aus dem Transcript in `~/.claude/projects`, Schreiben nach `<Temp>/claude-sessions` | nur auf Strg+Klick auf `[Image #N]`; das Bild liegt danach unverschlüsselt im Temp-Ordner, bis das Backend es nach einem Tag löscht (beim Start und alle 4 Stunden) |
| Titel zu einem Link | `claude -p` im Arbeitsverzeichnis der Session | nur bei einer Session aus einem Link: der Link. Claude Code liest die Seite mit seinen eigenen Zugängen (MCP-Server, WebFetch) und schickt ihren Inhalt wie bei jedem Prompt an Anthropic |
| Links | Standardbrowser | nur `http`/`https`, nur auf Strg+Klick oder «Link öffnen» |
| Geöffnete Dateien und Ordner | Explorer bzw. Standardprogramm (Linux: `xdg-open`) | nur auf Strg+Klick oder «Ordner öffnen»; der Pfad geht als Argument an das Programm, ohne Shell |
| Updates | `github.com` und `*.githubusercontent.com`, Releases von `cmimar01/claude-sessions` | Abfrage von `latest.yml` (Linux: `latest-linux.yml`) beim Start des Backends und alle 4 Stunden; Download der neuen Version nach `updates` im App-Datenordner nur auf Klick; GitHub sieht IP-Adresse und Zeitpunkt |

Die App enthält keine Telemetrie und lädt keine Skripte oder Styles aus dem Netz in die Oberfläche. Die Content-Security-Policy (`default-src 'self'`) verhindert das auch technisch. Für Updates gilt sie nicht, weil diese im Backend laufen.

## Geprüfte Punkte

**Electron-Härtung.** Das Fenster lädt nur lokale Dateien. Es gelten die Electron-Standards `contextIsolation`, `sandbox` und `nodeIntegration: false`; die Oberfläche erreicht den Hauptprozess nur über die in `preload.js` freigegebenen Funktionen. Session-Namen und Pfade werden per `textContent` gesetzt, nicht als HTML.

**Backend.** Die `claude`-Prozesse gehören einem eigenen Prozess ohne Fenster, der weiterläuft, wenn das Fenster geschlossen wird. Von aussen ist er nicht erreichbar, er lauscht auf keinem Netzwerkport ausser dem Hook-Server. Die Verbindung geht über eine lokale Pipe. Beide Seiten weisen sich mit einem Token aus, das bei jedem Start des Backends neu entsteht und in `backend.json` im App-Datenordner steht. Programme desselben Benutzers können diese Datei lesen und damit Sessions bedienen. Sie könnten aber auch `claude` selbst starten. Das Token schützt also vor anderen Benutzern des Rechners und vor einem fremden Prozess, der sich als Backend ausgibt, nicht vor Programmen im eigenen Konto. Nach einem Absturz liest das neue Backend einmal die Liste der laufenden Prozesse und die Befehlszeilen derer, die das alte gestartet hat oder die eine von dessen Session-IDs enthalten. Es beendet einen `claude`-Prozess nur, wenn Prozess-ID, Startzeit und Session-ID zu `running.json` passen, und von seinen Unterprozessen nur solche mit derselben Session-ID in der Befehlszeile. Unter Linux löscht `claude` seine eigene Befehlszeile. Dort genügt es, dass der Unterprozess höchstens zwei Sekunden nach seinem Elternprozess gestartet ist. Im Zweifel beendet das Backend nichts und sperrt die Session, bis der alte Prozess weg ist. Lässt sich auch beim nächsten Start des Backends nichts über ihn herausfinden, gilt er als fremd: Er läuft weiter, die Session ist wieder frei, und `backend.log` nennt seine Nummer. Eine Shell mit Vorbereitungsbefehlen beendet es nur, wenn Prozess-ID, Startzeit und Elternprozess passen, ihre Unterprozesse nicht.

**Tray-Icon.** Das Backend übergibt dem Programm Adresse und Token in Umgebungsvariablen. Diese kann nur derselbe Benutzer lesen, wie `backend.json`. Das Backend nimmt vom Icon nur die Aufrufe für Liste, Update, Neustart veralteter Sessions und «Alles beenden» an und schickt ihm nur Status-Ereignisse, keine Terminal-Ausgabe.

**Terminal-Oberfläche.** Sie verbindet sich über dieselbe Pipe und mit demselben Token wie das Fenster und hat dieselben Rechte. Was Claude ausgibt, zeichnet sie als Text und Farben neu. Steuerzeichen aus der Ausgabe erreichen das Terminal nicht. Kopiert Claude Code etwas (OSC 52), schreibt sie es mit einer eigenen Sequenz in die Zwischenablage, nur aus der sichtbaren Session und nur bis zu einer festen Grösse. Eine Anfrage, die Zwischenablage zu lesen, beantwortet sie nicht.

**Befehl im `PATH`.** Der Windows-Installer ergänzt den `PATH` des Benutzers (`HKCU\Environment`) um den Ordner `bin` der App. Das erledigt ein PowerShell-Skript (`build/user-path.ps1`), das mit `-ExecutionPolicy Bypass` nur für diesen Aufruf läuft. Es liest und schreibt nur diesen einen Wert. Der `PATH` des Systems bleibt unverändert, Administratorrechte braucht es nicht.

**Hook-Server.** Damit die Liste den Status «arbeitet» kennt, startet das Backend einen HTTP-Server, der nur auf `127.0.0.1` lauscht, also von aussen nicht erreichbar ist. Anfragen ohne das beim Start erzeugte Zufallstoken (UUID) im Pfad werden ignoriert. Das Token steht in der Kommandozeile des `claude`-Prozesses und ist damit für Programme desselben Windows-Benutzers sichtbar. Ein solches Programm könnte höchstens die Statusanzeige verfälschen und den Link einer Session abfragen. Befehle ausführen oder andere Daten abziehen kann es über diesen Weg nicht. Die Hook-Daten von `PermissionRequest`, `PostToolUse` und `PostToolUseFailure` enthalten Werkzeug-Ein- und Ausgaben (z. B. gelesene Dateiinhalte). Sie gehen unverschlüsselt über die Loopback-Schnittstelle, verlassen den Rechner aber nicht und werden nicht gespeichert.

**Claude-Code-Konfiguration.** Die App übergibt die Hooks pro Prozess mit `--settings`. Bestehende Einstellungen, Berechtigungen und der Permission-Modus bleiben unverändert; die App schreibt keine Datei in `~/.claude`. Der Knopf «Claude Code und Plugins aktualisieren» ruft `claude update` und `claude plugin … update` auf. Diese Befehle ändern die Installation von Claude Code und den Plugin-Cache in `~/.claude/plugins` und laden dafür aus den Quellen, die Claude Code selbst konfiguriert hat. Für die Markierung ↻ liest die App alle 10 Sekunden die Plugin-Versionen aus `~/.claude/plugins/installed_plugins.json`. Sie liest ausserdem den Inhalt von `~/.claude/CLAUDE.md`, `~/.claude/rules`, den `CLAUDE.md` und `.claude/rules` im Ordner jeder Session und darüber sowie dem `MEMORY.md` des Projekts. Davon behält sie nur einen SHA-1-Hash im Arbeitsspeicher, nichts wird gespeichert oder gesendet. Eine Datei liest sie nur neu, wenn sich ihre Änderungszeit geändert hat. Den Memory-Ordner eines Projekts ermittelt sie beim Start einer Session mit `git rev-parse`. Ausnahme: Ist «Berechtigungen überspringen» aktiv, startet die App jede Session mit `--dangerously-skip-permissions`. Claude führt dann Befehle und Dateiänderungen ohne Rückfrage aus. Die Einstellung ist standardmässig aus. Die Hooks antworten mit leerem Inhalt. Einzige Ausnahme ist `SessionStart` bei einer Session aus einem Link: Dann gelangt der Satz "Diese Session gehört zu <Link>" in den Kontext von Claude.

**Prozessstart.** `claude` wird direkt gestartet, nicht über eine Shell. Session-Namen landen dadurch nicht in einer Befehlszeile, die eine Shell auswertet. Eine Shell (Windows: PowerShell, Linux: `sh`) startet die App nur für «Als Session starten», und zwar mit genau den Vorbereitungsbefehlen, die vorher im Bestätigungsdialog standen. Weil diese Befehle aus der Ausgabe von Claude stammen, steht im Dialog «Abbrechen» als Vorgabe. Die Umgebungsvariablen werden unverändert weitergegeben, ausser `CLAUDE_CODE_CHILD_SESSION`.

**Titel zu einem Link.** Der Seiteninhalt stammt von Dritten und kann Anweisungen an Claude enthalten. Die App startet den Aufruf deshalb im Plan-Modus (`--permission-mode plan`), auch wenn «Berechtigungen überspringen» aktiv ist. Die Laufzeit lässt dort nur MCP-Tools zu, die ihr Server als lesend markiert (`readOnlyHint`). Andere Tools bräuchten eine Freigabe, und die lehnt ein Aufruf ohne Terminal ab. Von den eingebauten Werkzeugen steht nur WebFetch zur Verfügung, Shell und Dateizugriff fehlen. Hooks laufen nicht mit (`disableAllHooks`), der Aufruf hinterlässt kein Transcript (`--no-session-persistence`). Die App übernimmt nur den Titel aus der strukturierten Antwort, gekürzt auf 60 Zeichen.

**Updates.** Das Backend prüft bei seinem Start und danach alle 4 Stunden die GitHub Releases. Es lädt und installiert eine neuere Version nur, wenn der Benutzer darauf klickt, und fragt vorher, wenn Sessions laufen. Die Prüfung läuft nur in der installierten App, nicht beim Start aus dem Quellcode. Erlaubt sind nur `https` und Adressen von GitHub, auch bei Weiterleitungen, und die Grösse ist begrenzt. Adresse und Dateiname entstehen aus der geprüften Versionsnummer, nicht aus Angaben in `latest.yml`. Der Download muss dem SHA-512-Hash aus `latest.yml` entsprechen, sonst wird er gelöscht. Das schützt vor beschädigten Downloads, nicht vor einem manipulierten Release, denn Hash und Installer stammen aus demselben Release. Eine Signaturprüfung gibt es nicht, weil die Builds nicht signiert sind.

**Abhängigkeiten.** Zur Laufzeit braucht die App sechs Pakete: `@xterm/xterm`, `@xterm/headless`, drei xterm-Addons und `node-pty`. Dazu kommt Node.js, mit dem das Backend läuft. Es liegt samt Lizenz im Paket. Der Build lädt es von `nodejs.org` in einer festen Version und bricht ab, wenn die SHA-256-Prüfsumme nicht der in `scripts/fetch-node.js` entspricht. Sicherheitsupdates von Node.js kommen deshalb nur mit einer neuen Version der App. `npm audit --omit=dev` meldet für die Pakete keine Schwachstelle (Stand 22. Dezember 2026). Sechs mittelschwere Meldungen betreffen nur das Build-Werkzeug `electron-builder` (ReDoS in `minimatch`) und landen nicht im ausgelieferten Programm.

## Offene Punkte

**Herkunft des Installers.** Das Repository liegt in einem persönlichen GitHub-Konto, die Releases sind nicht code-signiert. Wer den Installer nutzt, vertraut dem Konto und dem Build in GitHub Actions, und mit jedem Update auch dem nächsten Release: Wer das Konto oder die Pipeline übernimmt, kann allen installierten Apps Code als Update anbieten. Installiert wird es erst auf Klick, erkennen lässt es sich dabei nicht. Die Actions sind über Versions-Tags (`@v4`) eingebunden, nicht über Commit-Hashes. Wer das vermeiden will, baut aus dem geprüften Quellstand selbst (`npm ci && npm start`); dann prüft die App nicht auf Updates.

**Firmenrichtlinien.** Ob nicht signierte Software aus einem privaten Konto auf Firmengeräten zulässig ist, entscheidet die interne IT, nicht diese Prüfung.

**Lokale Klartextdateien.** `sessions.json` enthält Session-Namen, Notizen und Pfade im Klartext. Wer Namen oder Notizen mit Kunden- oder Personenbezug vergibt, legt diese Information unverschlüsselt im Benutzerprofil ab, wie es Claude Code mit seinen Transcripts ohnehin tut. Bleibt das Namensfeld leer, übernimmt die App die ersten 40 Zeichen des ersten Prompts als Namen; damit steht auch dieser Prompt-Anfang in `sessions.json`.

**Entfernen heisst nicht Löschen.** «Endgültig entfernen» löscht nur den Listeneintrag. Transcript und Prompt-Verlauf in `~/.claude` bleiben bestehen und müssen bei Bedarf dort gelöscht werden.

## Empfehlungen für den Betrieb

1. Beim ersten Einsatz aus dem Quellcode starten oder den Installer nur aus der Releases-Seite dieses Repositorys beziehen. Wo Updates aus einem privaten Konto nicht zulässig sind, aus dem Quellcode starten.
2. Für Sessions mit vertraulichem Kontext neutrale Namen wählen, statt das Feld leer zu lassen.
3. Nach Abschluss eines Mandats Transcripts in `~/.claude/projects` gezielt löschen, nicht nur den Listeneintrag.
