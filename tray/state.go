package main

import "encoding/json"

type permission struct {
	ID   string `json:"id"`
	Tool string `json:"tool"`
}

type toolsResult struct {
	Error         string   `json:"error"`
	Changes       []string `json:"changes"`
	Failures      []string `json:"failures"`
	OutdatedCount int      `json:"outdatedCount"`
}

type store struct {
	Sessions []struct {
		ID   string `json:"id"`
		Name string `json:"name"`
	} `json:"sessions"`
}

// What the tray knows of the backend, from the answer to `list` and the events after it.
type state struct {
	Store         store        `json:"store"`
	Running       []string     `json:"running"`
	Busy          []string     `json:"busy"`
	Permissions   []permission `json:"permissions"`
	Outdated      []string     `json:"outdated"`
	UpdatingTools bool         `json:"updatingTools"`
	Progress      string       `json:"-"`
	Result        *toolsResult `json:"-"`
	Message       string       `json:"-"`
}

func (s *state) nameOf(id string) string {
	for _, session := range s.Store.Sessions {
		if session.ID == id {
			return session.Name
		}
	}
	return "Session"
}

func (s *state) applyEvent(event string, params json.RawMessage) error {
	switch event {
	case "list-changed":
		var changed struct {
			Store store `json:"store"`
		}
		err := json.Unmarshal(params, &changed)
		s.Store = changed.Store
		return err
	case "running-changed", "busy-changed", "outdated-changed":
		var changed struct {
			IDs []string `json:"ids"`
		}
		err := json.Unmarshal(params, &changed)
		switch event {
		case "running-changed":
			s.Running = changed.IDs
		case "busy-changed":
			s.Busy = changed.IDs
		default:
			s.Outdated = changed.IDs
		}
		return err
	case "permissions-changed":
		var changed struct {
			Entries []permission `json:"entries"`
		}
		err := json.Unmarshal(params, &changed)
		s.Permissions = changed.Entries
		return err
	case "update-tools-progress":
		var progress struct {
			Text string `json:"text"`
		}
		err := json.Unmarshal(params, &progress)
		s.UpdatingTools, s.Progress, s.Result = true, progress.Text, nil
		return err
	case "update-tools-ended":
		var ended struct {
			Result toolsResult `json:"result"`
		}
		err := json.Unmarshal(params, &ended)
		s.UpdatingTools, s.Progress, s.Result = false, "", &ended.Result
		return err
	}
	return nil
}
