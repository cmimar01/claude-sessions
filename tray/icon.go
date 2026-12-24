package main

import (
	"bytes"
	"encoding/binary"
	"image"
	"image/color"
	"image/png"
	"math"
	"runtime"
)

const iconSize = 64
const supersampling = 4

var (
	backgroundColor = color.NRGBA{0xd9, 0x77, 0x57, 0xff}
	markColor       = color.NRGBA{0xff, 0xff, 0xff, 0xff}
	badgeColor      = color.NRGBA{0xf5, 0xc2, 0x11, 0xff}
	badgeRingColor  = color.NRGBA{0x30, 0x30, 0x30, 0xff}
)

type point struct{ x, y float64 }

func distanceToSegment(p, a, b point) float64 {
	dx, dy := b.x-a.x, b.y-a.y
	t := math.Max(0, math.Min(1, ((p.x-a.x)*dx+(p.y-a.y)*dy)/(dx*dx+dy*dy)))
	return math.Hypot(p.x-(a.x+t*dx), p.y-(a.y+t*dy))
}

// The colour at a point of the icon, which spans 0 to 1: a circle with a prompt `>_`, with a badge for a permission.
func colorAt(p point, attention bool) (color.NRGBA, bool) {
	if attention {
		badge := math.Hypot(p.x-0.78, p.y-0.22)
		if badge < 0.17 {
			return badgeColor, true
		}
		if badge < 0.22 {
			return badgeRingColor, true
		}
	}
	if math.Hypot(p.x-0.5, p.y-0.5) > 0.47 {
		return color.NRGBA{}, false
	}
	chevron := math.Min(distanceToSegment(p, point{0.28, 0.32}, point{0.46, 0.5}), distanceToSegment(p, point{0.46, 0.5}, point{0.28, 0.68}))
	cursor := distanceToSegment(p, point{0.52, 0.68}, point{0.72, 0.68})
	if math.Min(chevron, cursor) < 0.055 {
		return markColor, true
	}
	return backgroundColor, true
}

func drawIcon(attention bool) *image.NRGBA {
	img := image.NewNRGBA(image.Rect(0, 0, iconSize, iconSize))
	samples := float64(supersampling * supersampling)
	for y := 0; y < iconSize; y++ {
		for x := 0; x < iconSize; x++ {
			var r, g, b, a float64
			for sy := 0; sy < supersampling; sy++ {
				for sx := 0; sx < supersampling; sx++ {
					p := point{(float64(x) + (float64(sx)+0.5)/supersampling) / iconSize, (float64(y) + (float64(sy)+0.5)/supersampling) / iconSize}
					if c, isInside := colorAt(p, attention); isInside {
						r, g, b, a = r+float64(c.R), g+float64(c.G), b+float64(c.B), a+1
					}
				}
			}
			if a > 0 {
				img.SetNRGBA(x, y, color.NRGBA{uint8(r / a), uint8(g / a), uint8(b / a), uint8(255 * a / samples)})
			}
		}
	}
	return img
}

// Windows wants an .ico, which may hold a PNG. Other systems take the PNG.
func iconBytes(attention bool) []byte {
	var encoded bytes.Buffer
	if err := png.Encode(&encoded, drawIcon(attention)); err != nil {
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
