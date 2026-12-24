package main

import (
	"encoding/json"
	"reflect"
	"strconv"
	"testing"
)

func applied(t *testing.T, events ...[2]string) *state {
	s := &state{}
	for _, event := range events {
		if err := s.applyEvent(event[0], json.RawMessage(event[1])); err != nil {
			t.Fatal(err)
		}
	}
	return s
}

func TestMenuCountsSessionsAndNamesPermissionsUpToALimit(t *testing.T) {
	s := applied(t,
		[2]string{"list-changed", `{"store":{"sessions":[{"id":"a","name":"Eins"}]}}`},
		[2]string{"running-changed", `{"ids":["a","b","c"]}`},
		[2]string{"busy-changed", `{"ids":["a","b"]}`},
		[2]string{"permissions-changed", `{"entries":[{"id":"a","tool":"Bash"},{"id":"x","tool":"1"},{"id":"x","tool":"2"},{"id":"x","tool":"3"},{"id":"x","tool":"4"},{"id":"x","tool":"5"},{"id":"x","tool":"6"}]}`},
	)
	m := menuOf(s)
	if m.Status != "Backend läuft · 3 Sessions, 2 arbeiten" || !m.Attention {
		t.Fatalf("status %q, attention %v", m.Status, m.Attention)
	}
	want := []string{"Freigabe: Eins · Bash", "Freigabe: Session · 1", "Freigabe: Session · 2", "Freigabe: Session · 3", "Freigabe: Session · 4", "… und 2 weitere"}
	if !reflect.DeepEqual(m.Permissions, want) {
		t.Fatalf("permissions %q", m.Permissions)
	}
	if m.EndAllYes != "3 Sessions und Backend beenden" {
		t.Fatalf("end all %q", m.EndAllYes)
	}
}

func TestDuringAnUpdateItShowsTheStepAndAfterwardsTheResult(t *testing.T) {
	s := applied(t, [2]string{"update-tools-progress", `{"text":"2/4 Marketplaces"}`})
	m := menuOf(s)
	if m.Update != (menuEntry{"Aktualisiere: 2/4 Marketplaces", false}) || m.EndAll.Enabled {
		t.Fatalf("update %v, end all %v", m.Update, m.EndAll)
	}
	ended := `{"result":{"changes":["a@m: 1 → 2"],"failures":["b@m: kaputt"],"outdatedCount":1}}`
	m = menuOf(applied(t, [2]string{"update-tools-ended", ended}))
	if m.Result != "Zuletzt: 1 neue Version, 1 Fehler, 1 Session startet neu" || !m.Update.Enabled {
		t.Fatalf("result %q, update %v", m.Result, m.Update)
	}
	m = menuOf(applied(t, [2]string{"update-tools-ended", `{"result":{"changes":[],"failures":["b@m: kaputt"],"outdatedCount":0}}`}))
	if m.Result != "Zuletzt: Nichts aktualisiert, 1 Fehler" {
		t.Fatalf("result %q", m.Result)
	}
}

func TestALongSessionNameIsShortenedSoThatTheToolStaysVisible(t *testing.T) {
	name := "ABC-905 Migration der Adressverwaltung auf die neue\nSchnittstelle samt Umstellung aller Mandanten"
	s := applied(t,
		[2]string{"list-changed", `{"store":{"sessions":[{"id":"a","name":` + strconv.Quote(name) + `}]}}`},
		[2]string{"permissions-changed", `{"entries":[{"id":"a","tool":"Bash"}]}`},
	)
	want := "Freigabe: ABC-905 Migration der Adressverwaltung… · Bash"
	if got := menuOf(s).Permissions[0]; got != want {
		t.Fatalf("permission %q", got)
	}
}
