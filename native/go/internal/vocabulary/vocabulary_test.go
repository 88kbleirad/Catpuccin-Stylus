package vocabulary_test

import (
	"os"
	"path/filepath"
	"testing"

	"github.com/88kbleirad/Catpuccin-Stylus/native/internal/vocabulary"
)

const generated = "../../../shared/flavors.json"

func TestLoadGeneratedTables(t *testing.T) {
	voc, err := vocabulary.Load(generated)
	if err != nil {
		t.Fatalf("the repository's own generated vocabulary did not load: %v", err)
	}
	flavors := voc.Flavors()
	if len(flavors) != 4 {
		t.Fatalf("expected 4 flavours, got %v", flavors)
	}
	if flavors[0] != "latte" || voc.DefaultFlavor() != "mocha" {
		t.Fatalf("order or default changed: %v (default %s)", flavors, voc.DefaultFlavor())
	}
	if accents := voc.Accents(); len(accents) != 15 {
		t.Fatalf("expected 15 accents, got %d", len(accents))
	}
	if !voc.IsAccent(vocabulary.DefaultAccent) {
		t.Fatalf("the default accent %s is not selectable", vocabulary.DefaultAccent)
	}
	if !voc.HasFlavor("mocha") || voc.HasFlavor("nord") {
		t.Fatal("flavour membership is wrong")
	}
	if !voc.IsRole("surface0") || voc.IsAccent("surface0") {
		t.Fatal("a palette role must not be a selectable accent")
	}
}

func TestRejectsBrokenDocuments(t *testing.T) {
	dir := t.TempDir()
	cases := map[string]string{
		"not json":          "{",
		"no accents":        `{"order":["mocha"],"flavors":{"mocha":{"base":"#111111"}}}`,
		"unknown order":     `{"order":["nord"],"accents":["mauve"],"flavors":{"mocha":{"mauve":"#111111"}}}`,
		"accent not a role": `{"order":["mocha"],"accents":["chartreuse"],"flavors":{"mocha":{"mauve":"#111111"}}}`,
		"no flavours":       `{"order":["latte"],"accents":["mauve"],"flavors":{}}`,
	}
	for name, body := range cases {
		path := filepath.Join(dir, name+".json")
		if err := os.WriteFile(path, []byte(body), 0o600); err != nil {
			t.Fatalf("%s: %v", name, err)
		}
		if _, err := vocabulary.Load(path); err == nil {
			t.Errorf("%s: a broken document was accepted", name)
		}
	}
	if _, err := vocabulary.Load(filepath.Join(dir, "absent.json")); err == nil {
		t.Error("a missing file was accepted")
	}
}
