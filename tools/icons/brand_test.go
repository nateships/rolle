package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"image"
	"image/color"
	"image/png"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
)

// These tests keep the brand kit, the generated icons, and the code that uses
// them in agreement. Each test replaces a rule that was only prose in
// docs/brand. A failure names the file to change.

// root is the repository root, as seen from this package.
const root = "../.."

func read(t *testing.T, path string) []byte {
	t.Helper()
	data, err := os.ReadFile(filepath.Join(root, filepath.FromSlash(path)))
	if err != nil {
		t.Fatal(err)
	}
	return data
}

// same fails when a copy differs from its source.
func same(t *testing.T, source, copy string) {
	t.Helper()
	if !bytes.Equal(read(t, source), read(t, copy)) {
		t.Errorf("%s differs from %s: copy the source over it", copy, source)
	}
}

type variant struct {
	name       string
	inks       [3]color.NRGBA
	background color.NRGBA
}

var variants = []variant{
	{"appicon", cloudCards, charcoal},
	{"appicon-dark", cloudCards, charcoal},
	{"appicon-light", cloudCards, ivory},
	{"mark", cloudCards, color.NRGBA{}},
	{"trayicon", templateCards, color.NRGBA{}},
}

// The generator is the source of the stack artwork. The build directory and
// the brand kit hold its output.
func TestCommittedSVGFilesComeFromTheGenerator(t *testing.T) {
	for _, v := range variants {
		want := svg(v.inks, v.background)
		for _, path := range []string{"apps/desktop/build/" + v.name + ".svg", "docs/brand/icons/" + v.name + ".svg"} {
			if string(read(t, path)) != want {
				t.Errorf("%s is stale: run `mise run icons`, then copy apps/desktop/build/%s.svg to docs/brand/icons/", path, v.name)
			}
		}
	}
	same(t, "docs/brand/icons/mark.svg", "docs/public/mark.svg")
}

// pixelsMatch compares a committed PNG with a fresh render. Go can fuse a
// multiply and an add on some CPUs, so an edge pixel can differ between
// machines. A stale file differs in a much larger area.
func pixelsMatch(t *testing.T, path string, want *image.NRGBA) {
	t.Helper()
	decoded, err := png.Decode(bytes.NewReader(read(t, path)))
	if err != nil {
		t.Fatalf("%s: %v", path, err)
	}
	if decoded.Bounds() != want.Bounds() {
		t.Errorf("%s is %v, want %v: run `mise run icons`", path, decoded.Bounds(), want.Bounds())
		return
	}
	differ := 0
	for y := 0; y < want.Bounds().Dy(); y++ {
		for x := 0; x < want.Bounds().Dx(); x++ {
			if color.NRGBAModel.Convert(decoded.At(x, y)) != want.NRGBAAt(x, y) {
				differ++
			}
		}
	}
	if total := want.Bounds().Dx() * want.Bounds().Dy(); differ > total/200 {
		t.Errorf("%s is stale (%d of %d pixels differ): run `mise run icons` and commit the result", path, differ, total)
	}
}

func TestCommittedPNGFilesComeFromTheGenerator(t *testing.T) {
	for _, v := range variants {
		size := 1024
		if v.name == "trayicon" {
			size = 44
		}
		pixelsMatch(t, "apps/desktop/build/"+v.name+".png", render(size, v.inks, v.background))
	}
	for _, size := range []int{16, 24, 32, 48, 64, 128, 256, 512, 1024} {
		pixelsMatch(t, fmt.Sprintf("apps/desktop/build/icons/icon-%d.png", size), render(size, cloudCards, charcoal))
	}
	pixelsMatch(t, "apps/desktop/build/icons/tray-22.png", render(22, templateCards, color.NRGBA{}))
	pixelsMatch(t, "apps/desktop/build/trayicon-color.png", render(44, cloudCards, color.NRGBA{}))
	pixelsMatch(t, "apps/desktop/build/trayicon-color-active.png", withDot(render(44, cloudCards, color.NRGBA{})))
}

type tokens struct {
	Color map[string]string `json:"color"`
}

func brandTokens(t *testing.T) tokens {
	t.Helper()
	var tok tokens
	if err := json.Unmarshal(read(t, "docs/brand/tokens.json"), &tok); err != nil {
		t.Fatal(err)
	}
	return tok
}

// kebab turns a token name such as onPrimary into on-primary.
func kebab(name string) string {
	return strings.ToLower(regexp.MustCompile(`[A-Z]`).ReplaceAllString(name, "-$0"))
}

// cssValue returns the value of a custom property, or "" when the file does
// not declare it.
func cssValue(css []byte, property string) string {
	m := regexp.MustCompile(`(?m)^\s*` + regexp.QuoteMeta(property) + `:\s*([^;]+);`).FindSubmatch(css)
	if m == nil {
		return ""
	}
	return string(m[1])
}

// docs/brand/tokens.json holds the palette. The generator, the CSS tokens, the
// desktop theme, the docs theme, and each copy of the stack artwork use the
// same values.
func TestPaletteHasOneValueEverywhere(t *testing.T) {
	tok := brandTokens(t)
	stack := []string{tok.Color["stackBack"], tok.Color["stackMiddle"], tok.Color["stackFront"]}
	for i, want := range stack {
		if got := hex(cloudCards[i]); got != want {
			t.Errorf("tools/icons/main.go cloudCards[%d] = %s, docs/brand/tokens.json has %s", i, got, want)
		}
	}

	tokensCSS := read(t, "docs/brand/tokens.css")
	for name, want := range tok.Color {
		if got := cssValue(tokensCSS, "--rolle-"+kebab(name)); got != want {
			t.Errorf("docs/brand/tokens.css --rolle-%s = %q, docs/brand/tokens.json has %s", kebab(name), got, want)
		}
	}

	theme := read(t, "apps/desktop/frontend/src/index.css")
	for i, name := range []string{"blue", "orange", "green"} {
		if got := cssValue(theme, "--color-brand-"+name); !strings.EqualFold(got, stack[i]) {
			t.Errorf("apps/desktop/frontend/src/index.css --color-brand-%s = %q, docs/brand/tokens.json has %s", name, got, stack[i])
		}
	}

	docsTheme := string(read(t, "docs/blume.config.ts"))
	for _, name := range []string{"stackFront", "background", "text", "muted"} {
		if !strings.Contains(docsTheme, `"`+tok.Color[name]+`"`) {
			t.Errorf("docs/blume.config.ts does not use %s %s from docs/brand/tokens.json", name, tok.Color[name])
		}
	}

	// Each file below draws the three-card stack.
	for _, path := range []string{
		"internal/aws/callback.html",
		"apps/desktop/frontend/src/components/GopherRig.tsx",
		"docs/components/landing/GopherRig.astro",
		"docs/public/mark.svg",
		"docs/brand/animation-kit/rolle-gopher-layered.svg",
		"docs/brand/animation-kit/preview.html",
		"docs/brand/wordmark/lockup-dark.svg",
		"docs/brand/wordmark/lockup-light.svg",
		"docs/brand/wordmark/wordmark-preview.svg",
	} {
		content := strings.ToUpper(string(read(t, path)))
		for _, want := range stack {
			if !strings.Contains(content, strings.ToUpper(want)) {
				t.Errorf("%s does not paint the stack with %s from docs/brand/tokens.json", path, want)
			}
		}
	}

	// Each file below uses the orange and the green of the stack as accents.
	for _, path := range []string{
		"docs/brand/og-card.html",
		"docs/components/landing/Hero.astro",
		"docs/components/landing/dashboard-demo.css",
	} {
		content := strings.ToUpper(string(read(t, path)))
		for _, want := range stack[1:] {
			if !strings.Contains(content, strings.ToUpper(want)) {
				t.Errorf("%s does not use the stack accent %s from docs/brand/tokens.json", path, want)
			}
		}
	}
}

// The app and the docs site use copies of the brand kit masters.
func TestBrandCopiesMatchTheMasters(t *testing.T) {
	same(t, "docs/brand/wordmark/wordmark-ivory.svg", "apps/desktop/frontend/src/assets/brand/wordmark-ivory.svg")
	same(t, "docs/brand/wordmark/wordmark-charcoal.svg", "apps/desktop/frontend/src/assets/brand/wordmark-charcoal.svg")
	same(t, "docs/brand/wordmark/wordmark-ivory.svg", "docs/public/brand/wordmark-ivory.svg")
	same(t, "docs/brand/fonts/MuseoModerno-Variable.ttf", "docs/public/fonts/MuseoModerno-Variable.ttf")
}

// An icon or a logo master is outlines only: no text, no font, no bitmap.
func TestIconAndLogoMastersNeedNoFont(t *testing.T) {
	var paths []string
	for _, pattern := range []string{"apps/desktop/build/*.svg", "docs/brand/icons/*.svg", "docs/brand/wordmark/wordmark-ivory.svg", "docs/brand/wordmark/wordmark-charcoal.svg", "docs/brand/wordmark/wordmark-blue.svg", "docs/brand/wordmark/lockup-*.svg", "docs/brand/wordmark/icon-r.svg", "docs/public/mark.svg"} {
		found, err := filepath.Glob(filepath.Join(root, filepath.FromSlash(pattern)))
		if err != nil || len(found) == 0 {
			t.Fatalf("%s matches no file (%v)", pattern, err)
		}
		paths = append(paths, found...)
	}
	for _, path := range paths {
		data, err := os.ReadFile(path)
		if err != nil {
			t.Fatal(err)
		}
		for _, banned := range []string{"<text", "font-family", "<image"} {
			if bytes.Contains(data, []byte(banned)) {
				t.Errorf("%s contains %q: an icon or logo master holds paths only", path, banned)
			}
		}
	}
}

// The gopher is by Renee French under CC BY 4.0, and the font is under the
// OFL. The credit and the license go where the artwork and the font go.
func TestAttributionStaysWithTheArtwork(t *testing.T) {
	for _, path := range []string{"README.md", "docs/brand/ATTRIBUTION.md"} {
		content := string(read(t, path))
		for _, want := range []string{"Renee French", "CC BY 4.0"} {
			if !strings.Contains(content, want) {
				t.Errorf("%s does not contain %q", path, want)
			}
		}
	}
	same(t, "docs/brand/ATTRIBUTION.md", "docs/brand/animation-kit/ATTRIBUTION.md")
	for _, dir := range []string{"docs/brand/fonts", "docs/public/fonts"} {
		if len(read(t, dir+"/OFL-MuseoModerno.txt")) == 0 {
			t.Errorf("%s/OFL-MuseoModerno.txt is empty", dir)
		}
	}
}

// rig.json names the layers and pivots of the gopher rig. The master SVG has
// an element for each name, and the desktop component has a part for each.
func TestRigManifestMatchesTheMasterAndTheComponent(t *testing.T) {
	var rig struct {
		Pivots            map[string][2]float64 `json:"pivots"`
		Layers            []string              `json:"layers"`
		DefaultPaintOrder []string              `json:"defaultPaintOrder"`
	}
	if err := json.Unmarshal(read(t, "docs/brand/animation-kit/rig.json"), &rig); err != nil {
		t.Fatal(err)
	}
	names := append(append([]string{}, rig.Layers...), rig.DefaultPaintOrder...)
	for name := range rig.Pivots {
		names = append(names, name)
	}
	if len(names) == 0 {
		t.Fatal("rig.json names no layer")
	}
	master := string(read(t, "docs/brand/animation-kit/rolle-gopher-layered.svg"))
	component := string(read(t, "apps/desktop/frontend/src/components/GopherRig.tsx"))
	for _, name := range names {
		if !strings.Contains(master, `id="`+name+`"`) {
			t.Errorf("rolle-gopher-layered.svg has no element with id %q from rig.json", name)
		}
		if !strings.Contains(component, `data-part="`+name+`"`) {
			t.Errorf("GopherRig.tsx has no part %q from rig.json: rebuild the component from the master", name)
		}
	}
}

// The Open Graph image is 1200 by 630.
func TestSocialCardSize(t *testing.T) {
	config, err := png.DecodeConfig(bytes.NewReader(read(t, "docs/public/og-brand.png")))
	if err != nil {
		t.Fatal(err)
	}
	if config.Width != 1200 || config.Height != 630 {
		t.Errorf("docs/public/og-brand.png is %dx%d, want 1200x630: render docs/brand/og-card.html at that size", config.Width, config.Height)
	}
}
