package icon

import (
	"image"
	"image/png"
	"os"
	"testing"
)

func TestTheIconOfTheAppIsTheDrawnOne(t *testing.T) {
	file, err := os.Open("../../build/icon.png")
	if err != nil {
		t.Fatal(err)
	}
	defer file.Close()
	stored, err := png.Decode(file)
	if err != nil {
		t.Fatal(err)
	}
	drawn := Draw(stored.Bounds().Dx(), false)
	if !equalPixels(stored, drawn) {
		t.Fatal("build/icon.png differs from the drawing, write it again with go run ./cmd/app-icon ../build/icon.png")
	}
}

func equalPixels(a, b image.Image) bool {
	if a.Bounds() != b.Bounds() {
		return false
	}
	for y := a.Bounds().Min.Y; y < a.Bounds().Max.Y; y++ {
		for x := a.Bounds().Min.X; x < a.Bounds().Max.X; x++ {
			r1, g1, b1, a1 := a.At(x, y).RGBA()
			r2, g2, b2, a2 := b.At(x, y).RGBA()
			if r1 != r2 || g1 != g2 || b1 != b2 || a1 != a2 {
				return false
			}
		}
	}
	return true
}
