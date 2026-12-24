package main

import (
	"bytes"
	"encoding/binary"
	"image/png"
	"runtime"

	"github.com/cmimar01/claude-sessions/tray/icon"
)

const iconSize = 64

// Windows wants an .ico, which may hold a PNG. Other systems take the PNG.
func iconBytes(attention bool) []byte {
	var encoded bytes.Buffer
	if err := png.Encode(&encoded, icon.Draw(iconSize, attention)); err != nil {
		panic(err)
	}
	if runtime.GOOS != "windows" {
		return encoded.Bytes()
	}
	var ico bytes.Buffer
	const headerLength = 6 + 16
	fields := []any{
		uint16(0), uint16(1), uint16(1),
		uint8(iconSize), uint8(iconSize), uint8(0), uint8(0), uint16(1), uint16(32), uint32(encoded.Len()), uint32(headerLength),
	}
	for _, field := range fields {
		_ = binary.Write(&ico, binary.LittleEndian, field)
	}
	ico.Write(encoded.Bytes())
	return ico.Bytes()
}
