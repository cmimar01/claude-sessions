// Writes the icon of the app for electron-builder and the window: go run ./cmd/app-icon ../build/icon.png
package main

import (
	"image/png"
	"log"
	"os"

	"github.com/cmimar01/claude-sessions/tray/icon"
)

// electron-builder wants at least 256 pixels.
const appIconSize = 512

func main() {
	file, err := os.Create(os.Args[1])
	if err != nil {
		log.Fatal(err)
	}
	defer file.Close()
	if err := png.Encode(file, icon.Draw(appIconSize, false)); err != nil {
		log.Fatal(err)
	}
}
