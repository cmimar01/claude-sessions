package main

import (
	"fmt"
	"strings"
)

const shownPermissions = 5
const maxLineLength = 80
const maxNameLength = 40

type menuEntry struct {
	Title   string
	Enabled bool
}

// What the menu shows. An empty title hides its line.
type menu struct {
	Attention   bool
	Status      string
	Permissions []string
	Update      menuEntry
	Result      string
	Restart     menuEntry
	EndAll      menuEntry
	EndAllYes   string
	Message     string
}

func counted(number int, one, several string) string {
	if number == 1 {
		return "1 " + one
	}
	return fmt.Sprintf("%d %s", number, several)
}

func shortenedTo(text string, maxLength int) string {
	line := strings.Join(strings.Fields(text), " ")
	runes := []rune(line)
	if len(runes) <= maxLength {
		return line
	}
	return strings.TrimRight(string(runes[:maxLength-1]), " ") + "…"
}

func shortened(text string) string {
	return shortenedTo(text, maxLineLength)
}

func statusOf(s *state) string {
	if len(s.Running) == 0 {
		return "Backend läuft · keine Sessions"
	}
	status := "Backend läuft · " + counted(len(s.Running), "Session", "Sessions")
	switch len(s.Busy) {
	case 0:
		return status
	case 1:
		return status + ", 1 arbeitet"
	default:
		return fmt.Sprintf("%s, %d arbeiten", status, len(s.Busy))
	}
}

// As in tui/tools-update.js.
func resultOf(result *toolsResult) string {
	if result == nil {
		return ""
	}
	if result.Error != "" {
		return shortened("Aktualisierung fehlgeschlagen: " + result.Error)
	}
	var parts []string
	if len(result.Changes) > 0 {
		parts = append(parts, counted(len(result.Changes), "neue Version", "neue Versionen"))
	} else if len(result.Failures) > 0 {
		parts = append(parts, "Nichts aktualisiert")
	} else {
		parts = append(parts, "Alles war schon aktuell")
	}
	if len(result.Failures) > 0 {
		parts = append(parts, counted(len(result.Failures), "Fehler", "Fehler"))
	}
	if result.OutdatedCount > 0 {
		parts = append(parts, counted(result.OutdatedCount, "Session startet neu", "Sessions starten neu"))
	}
	return "Zuletzt: " + strings.Join(parts, ", ")
}

func menuOf(s *state) menu {
	var permissions []string
	for index, entry := range s.Permissions {
		if index == shownPermissions {
			permissions = append(permissions, fmt.Sprintf("… und %d weitere", len(s.Permissions)-shownPermissions))
			break
		}
		permissions = append(permissions, shortened(fmt.Sprintf("Freigabe: %s · %s", shortenedTo(s.nameOf(entry.ID), maxNameLength), entry.Tool)))
	}
	update := menuEntry{"Claude Code und Plugins aktualisieren", true}
	if s.UpdatingTools {
		progress := s.Progress
		if progress == "" {
			progress = "Versionen lesen"
		}
		update = menuEntry{shortened("Aktualisiere: " + progress), false}
	}
	endAllYes := "Backend beenden"
	if len(s.Running) > 0 {
		endAllYes = counted(len(s.Running), "Session", "Sessions") + " und Backend beenden"
	}
	return menu{
		Attention:   len(s.Permissions) > 0,
		Status:      statusOf(s),
		Permissions: permissions,
		Update:      update,
		Result:      resultOf(s.Result),
		Restart:     menuEntry{fmt.Sprintf("Veraltete Sessions neu starten (%d)", len(s.Outdated)), len(s.Outdated) > 0},
		EndAll:      menuEntry{"Alles beenden…", !s.UpdatingTools},
		EndAllYes:   endAllYes,
		Message:     shortened(s.Message),
	}
}
