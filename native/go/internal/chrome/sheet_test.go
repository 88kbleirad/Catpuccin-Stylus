package chrome

import (
	"regexp"
	"strings"
	"testing"
)

// The sheet is the product asset, so its two invariants are asserted here rather than
// trusted: it squares and refonts, and it never carries a colour. A colour would make
// the file fight the Theme API, which is exactly what the design forbids.
func TestSheetDeclaresOnlyRadiiAndFont(t *testing.T) {
	body := stripComments(sheet)
	for _, declaration := range declarations(body) {
		property, _, _ := strings.Cut(declaration, ":")
		property = strings.TrimSpace(property)
		switch {
		case strings.HasPrefix(property, "--") && strings.Contains(property, "radius"):
		case property == "font-family":
		default:
			t.Errorf("the sheet may only declare radius tokens and font-family, found %q", property)
		}
	}
}

func TestSheetHasNoColour(t *testing.T) {
	body := stripComments(sheet)
	patterns := []string{
		`#[0-9a-fA-F]{3,8}\b`,
		`(?i)\b(?:rgb|rgba|hsl|hsla|color-mix)\(`,
		`(?i)\b(?:color|background|background-color|border-color|fill|stroke)\s*:`,
	}
	for _, pattern := range patterns {
		if match := regexp.MustCompile(pattern).FindString(body); match != "" {
			t.Errorf("the sheet must stay flavour-agnostic, found %q", match)
		}
	}
}

// The browser declares its own radius tokens — and the document root's font — at a
// priority a normal declaration loses to. Measured on Firefox 162 against this sheet with
// every `!important` stripped: 26 of the 36 radius tokens keep the browser's value (none
// is squared) and the root keeps the browser's stack
// (docs/native/evidence/phase-18/measurements.txt, the chrome gate's control profile), so
// every declaration here carries the priority deliberately rather than by habit.
func TestSheetOverridesWhatTheBrowserDeclaresItself(t *testing.T) {
	body := stripComments(sheet)
	for _, declaration := range declarations(body) {
		property, value, _ := strings.Cut(declaration, ":")
		if !strings.Contains(value, "!important") {
			t.Errorf("%s must carry !important to win against the browser's own rule, found %q", strings.TrimSpace(property), strings.TrimSpace(value))
		}
	}
	// And the declarations that overwrite a token must set it to zero: 0 is the
	// square policy, anything else is a redesign.
	for _, declaration := range declarations(body) {
		property, value, _ := strings.Cut(declaration, ":")
		if !strings.HasPrefix(strings.TrimSpace(property), "--") {
			continue
		}
		if value = strings.TrimSpace(strings.TrimSuffix(strings.TrimSpace(value), "!important")); value != "0" {
			t.Errorf("%s is a radius token and must be squared, found %q", strings.TrimSpace(property), value)
		}
	}
}

// A status dot is a circle by design, not by radius: the two circle tokens stay.
func TestSheetKeepsTheCircles(t *testing.T) {
	for _, token := range []string{"--border-radius-circle", "--badge-border-radius"} {
		if strings.Contains(sheet, token+":") {
			t.Errorf("%s must not be squared", token)
		}
	}
}

func TestPrefNameIsTheOneFirefoxReads(t *testing.T) {
	if Pref != "toolkit.legacyUserProfileCustomizations.stylesheets" {
		t.Errorf("the preference name is the interface with Firefox, found %q", Pref)
	}
}

func stripComments(css string) string {
	return regexp.MustCompile(`(?s)/\*.*?\*/`).ReplaceAllString(css, "")
}

func declarations(css string) []string {
	var out []string
	for _, block := range strings.Split(css, "}") {
		_, body, ok := strings.Cut(block, "{")
		if !ok {
			continue
		}
		for _, declaration := range strings.Split(body, ";") {
			if declaration = strings.TrimSpace(declaration); declaration != "" {
				out = append(out, declaration)
			}
		}
	}
	return out
}
