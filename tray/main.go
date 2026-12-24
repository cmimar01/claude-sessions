// The icon in the tray for the backend of Claude Sessions. The backend starts it with its address and token in the
// environment, see backend/tray.js. It ends together with the connection.
package main

import (
	"encoding/json"
	"fmt"
	"os"
	"sync"

	"fyne.io/systray"
)

type tray struct {
	mu          sync.Mutex
	conn        *connection
	state       state
	icons       map[bool][]byte
	attention   *bool
	status      *systray.MenuItem
	permissions []*systray.MenuItem
	update      *systray.MenuItem
	result      *systray.MenuItem
	restart     *systray.MenuItem
	endAll      *systray.MenuItem
	endAllYes   *systray.MenuItem
	message     *systray.MenuItem
}

func showText(item *systray.MenuItem, text string) {
	if text == "" {
		item.Hide()
		return
	}
	item.SetTitle(text)
	item.Show()
}

func showEntry(item *systray.MenuItem, entry menuEntry) {
	item.SetTitle(entry.Title)
	if entry.Enabled {
		item.Enable()
	} else {
		item.Disable()
	}
}

// Expects the lock to be held.
func (t *tray) render() {
	m := menuOf(&t.state)
	if t.attention == nil || *t.attention != m.Attention {
		systray.SetIcon(t.icons[m.Attention])
		t.attention = &m.Attention
	}
	systray.SetTooltip(m.Status)
	t.status.SetTitle(m.Status)
	for index, item := range t.permissions {
		text := ""
		if index < len(m.Permissions) {
			text = m.Permissions[index]
		}
		showText(item, text)
	}
	showEntry(t.update, m.Update)
	showText(t.result, m.Result)
	showEntry(t.restart, m.Restart)
	showEntry(t.endAll, m.EndAll)
	t.endAllYes.SetTitle(m.EndAllYes)
	showText(t.message, m.Message)
}

func (t *tray) change(apply func(*state)) {
	t.mu.Lock()
	defer t.mu.Unlock()
	apply(&t.state)
	t.render()
}

// A refusal of the backend shows in the menu, the result of the update comes as an event.
func (t *tray) call(method string) {
	t.change(func(s *state) { s.Message = "" })
	err := t.conn.call(method, func(_ json.RawMessage, failure *callError) {
		if failure != nil {
			t.change(func(s *state) { s.Message = failure.Message })
		}
	})
	if err != nil {
		systray.Quit()
	}
}

func (t *tray) onClick(item *systray.MenuItem, onClick func()) {
	go func() {
		for range item.ClickedCh {
			onClick()
		}
	}()
}

func (t *tray) ready() {
	systray.SetTitle("Claude Sessions")
	t.status = systray.AddMenuItem("", "")
	t.status.Disable()
	for range shownPermissions + 1 {
		item := systray.AddMenuItem("", "")
		item.Disable()
		t.permissions = append(t.permissions, item)
	}
	systray.AddSeparator()
	t.update = systray.AddMenuItem("", "")
	t.result = systray.AddMenuItem("", "")
	t.result.Disable()
	t.restart = systray.AddMenuItem("", "")
	systray.AddSeparator()
	t.endAll = systray.AddMenuItem("", "")
	t.endAllYes = t.endAll.AddSubMenuItem("", "")
	t.message = systray.AddMenuItem("", "")
	t.message.Disable()
	t.change(func(*state) {})

	t.onClick(t.update, func() {
		t.change(func(s *state) { s.UpdatingTools, s.Result = true, nil })
		t.call("update-tools")
	})
	t.onClick(t.restart, func() { t.call("restart-outdated") })
	t.onClick(t.endAllYes, func() { t.call("shutdown") })

	go func() {
		err := t.conn.call("list", func(result json.RawMessage, failure *callError) {
			if failure == nil {
				t.change(func(s *state) { _ = json.Unmarshal(result, s) })
			}
		})
		if err == nil {
			err = t.conn.serve(func(event string, params json.RawMessage) {
				t.change(func(s *state) { _ = s.applyEvent(event, params) })
			})
		}
		systray.Quit()
	}()
}

func main() {
	address, token := os.Getenv("CLAUDE_SESSIONS_TRAY_ADDRESS"), os.Getenv("CLAUDE_SESSIONS_TRAY_TOKEN")
	if address == "" || token == "" {
		fmt.Fprintln(os.Stderr, "Das Backend von Claude Sessions startet dieses Programm.")
		os.Exit(2)
	}
	stream, err := dial(address)
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
	conn, err := openConnection(stream, token)
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
	t := &tray{conn: conn, icons: map[bool][]byte{false: iconBytes(false), true: iconBytes(true)}}
	systray.Run(t.ready, func() {})
}
