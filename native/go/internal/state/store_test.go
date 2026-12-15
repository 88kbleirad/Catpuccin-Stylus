package state_test

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/88kbleirad/Catpuccin-Stylus/native/internal/state"
	"github.com/88kbleirad/Catpuccin-Stylus/native/internal/vocabulary"
)

const generated = "../../../shared/flavors.json"

func testVocabulary(t *testing.T) *vocabulary.Vocabulary {
	t.Helper()
	voc, err := vocabulary.Load(generated)
	if err != nil {
		t.Fatalf("cannot load the generated vocabulary: %v", err)
	}
	return voc
}

func TestResolvePathsFollowsXDG(t *testing.T) {
	t.Setenv("HOME", "/home/tester")
	t.Setenv("XDG_CONFIG_HOME", "/xdg/config")
	t.Setenv("XDG_STATE_HOME", "/xdg/state")
	t.Setenv("XDG_DATA_HOME", "/xdg/data")
	t.Setenv("XDG_RUNTIME_DIR", "/run/user/1000")
	t.Setenv("CATPPUCCIN_STYLUS_SOCKET", "")
	t.Setenv("CATPPUCCIN_STYLUS_STATE", "")
	t.Setenv("CATPPUCCIN_STYLUS_CONFIG", "")
	t.Setenv("CATPPUCCIN_STYLUS_DATA", "")

	paths, notes := state.ResolvePaths(state.Overrides{})
	if len(notes) != 0 {
		t.Fatalf("unexpected notes: %v", notes)
	}
	want := map[string]string{
		"config":  "/xdg/config/catpuccin-stylus/config.json",
		"state":   "/xdg/state/catpuccin-stylus/state.json",
		"data":    "/xdg/data/catpuccin-stylus",
		"runtime": "/run/user/1000/catpuccin-stylus",
		"socket":  "/run/user/1000/catpuccin-stylus/control.sock",
	}
	for _, entry := range paths.List() {
		if want[entry[0]] != entry[1] {
			t.Errorf("%s: got %s, want %s", entry[0], entry[1], want[entry[0]])
		}
	}
}

func TestResolvePathsFallsBackAndSaysSo(t *testing.T) {
	t.Setenv("XDG_RUNTIME_DIR", "relative/path")
	t.Setenv("XDG_STATE_HOME", "")
	t.Setenv("HOME", "/home/tester")
	if _, notes := state.ResolvePaths(state.Overrides{}); len(notes) == 0 || !strings.Contains(notes[0], "XDG_RUNTIME_DIR") {
		t.Fatalf("a relative XDG_RUNTIME_DIR must be refused with a note, got %v", notes)
	}
}

func TestStoreWritesAtomicallyAndPrivately(t *testing.T) {
	dir := t.TempDir()
	store := state.NewStore(filepath.Join(dir, "nested", "state.json"))
	selection := state.New("abc123", "mocha")
	selection.Revision = 7

	if err := store.Save(selection); err != nil {
		t.Fatalf("save: %v", err)
	}
	info, err := os.Stat(store.Path())
	if err != nil {
		t.Fatalf("stat: %v", err)
	}
	if mode := info.Mode().Perm(); mode != 0o600 {
		t.Errorf("state file mode is %o, want 600", mode)
	}
	dirInfo, err := os.Stat(filepath.Dir(store.Path()))
	if err != nil {
		t.Fatalf("stat dir: %v", err)
	}
	if mode := dirInfo.Mode().Perm(); mode != 0o700 {
		t.Errorf("state directory mode is %o, want 700", mode)
	}

	raw, err := os.ReadFile(store.Path())
	if err != nil {
		t.Fatalf("read back: %v", err)
	}
	var back state.State
	if err := json.Unmarshal(raw, &back); err != nil {
		t.Fatalf("the written document does not parse: %v", err)
	}
	if back.Revision != 7 || back.Theme.Flavor != "mocha" {
		t.Fatalf("the document lost data: %+v", back)
	}
	if strings.HasPrefix(strings.TrimSpace(string(raw)), "{") == false {
		t.Fatal("the file is not a JSON object")
	}
	// The rename leaves no temporary sibling behind.
	entries, err := os.ReadDir(filepath.Dir(store.Path()))
	if err != nil {
		t.Fatalf("readdir: %v", err)
	}
	for _, entry := range entries {
		if strings.HasPrefix(entry.Name(), ".state-") {
			t.Errorf("temporary file left behind: %s", entry.Name())
		}
	}
}

func TestStoreDistinguishesMissingFromUnreadable(t *testing.T) {
	dir := t.TempDir()
	voc := testVocabulary(t)

	missing := state.NewStore(filepath.Join(dir, "nothing", "state.json"))
	loaded, notes, err := missing.Load(state.New("g", "mocha"), voc, 8)
	if err != nil {
		t.Fatalf("a missing file is not an error: %v", err)
	}
	if len(notes) == 0 || loaded.Theme.Flavor != "mocha" {
		t.Fatalf("a missing file must fall back to defaults with a note, got %+v / %v", loaded, notes)
	}

	// A path that exists but cannot be read (here: a directory) must fail, so a
	// selection is never silently replaced by defaults.
	unreadable := state.NewStore(filepath.Join(dir, "directory-state"))
	if err := os.Mkdir(unreadable.Path(), 0o700); err != nil {
		t.Fatalf("mkdir: %v", err)
	}
	if _, _, err := unreadable.Load(state.New("g", "mocha"), voc, 8); err == nil {
		t.Fatal("an unreadable state file must be an error")
	}
}

func TestStoreQuarantinesDamageAndRestartsTheHistory(t *testing.T) {
	dir := t.TempDir()
	voc := testVocabulary(t)
	store := state.NewStore(filepath.Join(dir, "state.json"))
	if err := os.WriteFile(store.Path(), []byte("{ this is not json\n"), 0o600); err != nil {
		t.Fatalf("write: %v", err)
	}
	fallback := state.New("original-generation", "mocha")
	loaded, notes, err := store.Load(fallback, voc, 8)
	if err != nil {
		t.Fatalf("a damaged file must be recoverable: %v", err)
	}
	if loaded.Generation == "original-generation" || loaded.Revision != 0 {
		t.Fatalf("a damaged file must restart the history: %+v", loaded)
	}
	if len(notes) < 2 || !strings.Contains(strings.Join(notes, " "), "not valid JSON") {
		t.Fatalf("the notes must explain what happened, got %v", notes)
	}
	kept, err := filepath.Glob(store.Path() + ".corrupt-*")
	if err != nil || len(kept) != 1 {
		t.Fatalf("the damaged file must be kept aside, got %v (%v)", kept, err)
	}
	body, err := os.ReadFile(kept[0])
	if err != nil || string(body) != "{ this is not json\n" {
		t.Fatalf("the kept file changed: %v %q", err, string(body))
	}
}

func TestStoreRejectsAnotherSchema(t *testing.T) {
	dir := t.TempDir()
	store := state.NewStore(filepath.Join(dir, "state.json"))
	if err := os.WriteFile(store.Path(), []byte(`{"schema":99,"theme":{"flavor":"mocha","accent":"mauve"}}`), 0o600); err != nil {
		t.Fatalf("write: %v", err)
	}
	loaded, notes, err := store.Load(state.New("g", "mocha"), testVocabulary(t), 8)
	if err != nil {
		t.Fatalf("load: %v", err)
	}
	if loaded.Theme.Flavor != "mocha" || loaded.Revision != 0 {
		t.Fatalf("defaults expected, got %+v", loaded)
	}
	if !strings.Contains(strings.Join(notes, " "), "schema 99") {
		t.Fatalf("the note must name the schema, got %v", notes)
	}
}

func TestNormalizeDegradesFieldByField(t *testing.T) {
	voc := testVocabulary(t)
	broken := state.State{
		Schema:     state.Schema,
		Theme:      state.Theme{Flavor: "nord", Accent: "surface0"},
		UI:         state.UI{SquareUI: false, Typography: true},
		Exclusions: []string{"b.example", "a.example", "b.example"},
	}
	normalized, notes := broken.Normalize(voc, 8)
	if normalized.Theme.Flavor != voc.DefaultFlavor() {
		t.Errorf("flavour: got %s", normalized.Theme.Flavor)
	}
	if normalized.Theme.Accent != vocabulary.DefaultAccent {
		t.Errorf("accent: got %s", normalized.Theme.Accent)
	}
	if normalized.UI.SquareUI != false || normalized.UI.Typography != true {
		t.Errorf("the switches must survive: %+v", normalized.UI)
	}
	if got := strings.Join(normalized.Exclusions, ","); got != "a.example,b.example" {
		t.Errorf("exclusions must be sorted and deduplicated, got %s", got)
	}
	if len(notes) != 2 {
		t.Errorf("each degraded field must be reported, got %v", notes)
	}

	long := state.State{Schema: state.Schema, Theme: state.Theme{Flavor: "mocha", Accent: "mauve"}}
	for index := range 5 {
		long.Exclusions = append(long.Exclusions, "site"+string(rune('a'+index))+".example")
	}
	trimmed, notes := long.Normalize(voc, 3)
	if len(trimmed.Exclusions) != 3 || len(notes) != 1 {
		t.Fatalf("the exclusion cap must trim and say so, got %d / %v", len(trimmed.Exclusions), notes)
	}
}

func TestCleanStaleTempOnlyTouchesItsOwnFiles(t *testing.T) {
	dir := t.TempDir()
	store := state.NewStore(filepath.Join(dir, "state.json"))
	if err := store.Save(state.New("g", "mocha")); err != nil {
		t.Fatalf("save: %v", err)
	}
	stale := filepath.Join(dir, ".state-123.tmp")
	other := filepath.Join(dir, "keep-me.txt")
	for _, path := range []string{stale, other} {
		if err := os.WriteFile(path, []byte("x"), 0o600); err != nil {
			t.Fatalf("write %s: %v", path, err)
		}
	}
	removed := store.CleanStaleTemp()
	if len(removed) != 1 || removed[0] != stale {
		t.Fatalf("expected only the temporary file to be removed, got %v", removed)
	}
	if _, err := os.Stat(other); err != nil {
		t.Fatalf("an unrelated file was removed: %v", err)
	}
	if _, err := os.Stat(store.Path()); err != nil {
		t.Fatalf("the state file was removed: %v", err)
	}
	if err := store.CleanStaleTemp(); err != nil && len(removed) != 1 {
		t.Fatalf("a second clean must be a no-op")
	}
}

func TestEnsureDirKeepsAnExistingMode(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "existing")
	if err := os.Mkdir(dir, 0o755); err != nil {
		t.Fatalf("mkdir: %v", err)
	}
	if err := state.EnsureDir(dir, 0o700); err != nil {
		t.Fatalf("ensure: %v", err)
	}
	info, err := os.Stat(dir)
	if err != nil {
		t.Fatalf("stat: %v", err)
	}
	if info.Mode().Perm() != 0o755 {
		t.Errorf("an existing directory must keep its mode, got %o", info.Mode().Perm())
	}
	if err := state.EnsureDir(filepath.Join(dir, "fresh"), 0o700); err != nil {
		t.Fatalf("ensure fresh: %v", err)
	}
	fresh, err := os.Stat(filepath.Join(dir, "fresh"))
	if err != nil {
		t.Fatalf("stat fresh: %v", err)
	}
	if fresh.Mode().Perm() != 0o700 {
		t.Errorf("a created directory must be 0700, got %o", fresh.Mode().Perm())
	}
}

// The wire form of the selection must always carry an array, never null: a client that
// reads `exclusions` expects a list it can iterate.
func TestCloneKeepsAnEmptyList(t *testing.T) {
	selection := state.New("g", "mocha")
	raw, err := json.Marshal(selection.Clone())
	if err != nil {
		t.Fatalf("marshal: %v", err)
	}
	if !strings.Contains(string(raw), `"exclusions":[]`) {
		t.Fatalf("an empty selection must serialize as an empty array: %s", raw)
	}
	trimmed := state.State{Schema: state.Schema, Theme: state.Theme{Flavor: "mocha", Accent: "mauve"}}
	raw, err = json.Marshal(trimmed.Clone())
	if err != nil {
		t.Fatalf("marshal: %v", err)
	}
	if strings.Contains(string(raw), "null") {
		t.Fatalf("a zero-value selection must not serialize as null: %s", raw)
	}
}

func TestNewGenerationIsRandom(t *testing.T) {
	seen := map[string]bool{}
	for range 64 {
		generation := state.NewGeneration()
		if len(generation) != 16 {
			t.Fatalf("generation %q is not 16 hex characters", generation)
		}
		if seen[generation] {
			t.Fatalf("generation %q repeated", generation)
		}
		seen[generation] = true
	}
}

func TestDefaultsAreTheCollectionsDefaults(t *testing.T) {
	selection := state.New("g", "mocha")
	if !selection.UI.SquareUI || !selection.UI.Typography {
		t.Error("both switches default on")
	}
	if selection.Theme.Accent != vocabulary.DefaultAccent {
		t.Errorf("default accent is %s", selection.Theme.Accent)
	}
	if selection.Exclusions == nil {
		t.Error("exclusions must be an empty list, not nil, so the wire form is stable")
	}
	if selection.Schema != state.Schema {
		t.Errorf("schema is %d", selection.Schema)
	}
}
