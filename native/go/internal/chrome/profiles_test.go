package chrome

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

const modernINI = `[General]
StartWithLastProfile=1
Version=2

[Profile0]
Name=default
IsRelative=1
Path=aaaa.default
Default=1

[Profile1]
Name=work
IsRelative=1
Path=bbbb.work
`

func TestParseINISkipsWhatItCannotRead(t *testing.T) {
	sections := parseINI("# a comment\n; another\n\n[Profile0]\nName = default \nIsRelative=1\nno-equals-here\nPath=aaaa.default\n[Profile1]\nPath = /absolute/place\n")
	if len(sections) != 2 {
		t.Fatalf("expected 2 sections, got %d", len(sections))
	}
	if sections[0].name != "Profile0" || sections[0].get("Name") != "default" || sections[0].get("Path") != "aaaa.default" {
		t.Errorf("section 0 read as %+v", sections[0])
	}
	if sections[1].get("Path") != "/absolute/place" {
		t.Errorf("section 1 read as %+v", sections[1])
	}
}

func TestProfilesFromINIResolvesPathsAndDefaults(t *testing.T) {
	profiles := profilesFromINI("/root", modernINI)
	if len(profiles) != 2 {
		t.Fatalf("expected 2 profiles, got %d", len(profiles))
	}
	if profiles[0].Dir != filepath.Join("/root", "aaaa.default") || !profiles[0].Default {
		t.Errorf("profile 0 read as %+v", profiles[0])
	}
	if profiles[1].Dir != filepath.Join("/root", "bbbb.work") || profiles[1].Default {
		t.Errorf("profile 1 read as %+v", profiles[1])
	}
	if profiles[1].Name != "work" {
		t.Errorf("profile 1 name read as %q", profiles[1].Name)
	}
}

func TestProfilesFromINIUnderstandsEveryDefaultSpelling(t *testing.T) {
	// Without an IsRelative key the path is relative, which is what Firefox writes and
	// what Mozilla's own reader assumes; IsRelative=0 keeps the path as it stands.
	absolute := `[Profile0]
Name=one
Path=one

[Profile1]
Name=two
IsRelative=0
Path=/elsewhere/two
`
	if profiles := profilesFromINI("/root", absolute); profiles[0].Dir != filepath.Join("/root", "one") {
		t.Errorf("a missing IsRelative means relative, got %q", profiles[0].Dir)
	}
	if profiles := profilesFromINI("/root", absolute); profiles[1].Dir != "/elsewhere/two" {
		t.Errorf("IsRelative=0 must not be joined, got %q", profiles[1].Dir)
	}

	installMarked := absolute + `
[Install0]
Default=/elsewhere/two
`
	profiles := profilesFromINI("/root", installMarked)
	if !profiles[1].Default || profiles[0].Default {
		t.Errorf("an [Install…] Default=<path> must mark that profile, got %+v", profiles)
	}

	legacy := `[General]
Default=Profile1

[Profile0]
Name=alpha
IsRelative=1
Path=one

[Profile1]
Name=beta
IsRelative=1
Path=two
`
	profiles = profilesFromINI("/root", legacy)
	if !profiles[1].Default || profiles[0].Default {
		t.Errorf("the legacy [General] Default=<section> must mark that profile, got %+v", profiles)
	}
}

func TestProfilesFromINIIgnoresSectionsWithoutAPath(t *testing.T) {
	profiles := profilesFromINI("/root", "[Install4f96]\nDefault=aaaa.default\nLocked=1\n")
	if len(profiles) != 0 {
		t.Errorf("an [Install…] section is not a profile, got %+v", profiles)
	}
}

func TestDiscoverReadsEveryRootThatHasAProfilesINI(t *testing.T) {
	home := t.TempDir()
	root := filepath.Join(home, ".mozilla", "firefox")
	snap := filepath.Join(home, "snap", "firefox", "common", ".mozilla", "firefox")
	for _, dir := range []string{filepath.Join(root, "aaaa.default"), filepath.Join(snap, "snap.default")} {
		if err := os.MkdirAll(dir, 0o700); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.WriteFile(filepath.Join(root, "profiles.ini"), []byte(modernINI), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(snap, "profiles.ini"), []byte("[Profile0]\nName=snap\nIsRelative=1\nPath=snap.default\nDefault=1\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	profiles, err := Discover(home)
	if err != nil {
		t.Fatal(err)
	}
	if len(profiles) != 3 {
		t.Fatalf("expected 3 profiles across two roots, got %+v", profiles)
	}
	// The two profiles whose directories exist are marked existing; the third is not.
	existing := 0
	for _, profile := range profiles {
		if profile.Exists {
			existing++
		}
	}
	if existing != 2 {
		t.Errorf("expected 2 profiles on disk, got %d in %+v", existing, profiles)
	}
	if _, err := Discover(filepath.Join(home, "nowhere")); err != nil {
		t.Errorf("a home with no roots is not an error: %v", err)
	}
}

func TestResolvePrefersAnExplicitDirectory(t *testing.T) {
	dir := t.TempDir()
	profile, err := Resolve("/nonexistent-home", dir, "")
	if err != nil {
		t.Fatal(err)
	}
	if profile.Dir != dir {
		t.Errorf("expected %q, got %q", dir, profile.Dir)
	}
	if _, err := Resolve("/nonexistent-home", filepath.Join(dir, "missing"), ""); err == nil {
		t.Errorf("a --profile that does not exist must fail")
	}
}

func TestResolveNeedsAChoiceWhenNothingIsMarkedDefault(t *testing.T) {
	home := t.TempDir()
	root := filepath.Join(home, ".mozilla", "firefox")
	if err := os.MkdirAll(root, 0o700); err != nil {
		t.Fatal(err)
	}
	ini := "[Profile0]\nName=alpha\nIsRelative=1\nPath=one\n\n[Profile1]\nName=beta\nIsRelative=1\nPath=two\n"
	if err := os.WriteFile(filepath.Join(root, "profiles.ini"), []byte(ini), 0o600); err != nil {
		t.Fatal(err)
	}
	_, err := Resolve(home, "", "")
	if err == nil || !strings.Contains(err.Error(), "alpha") || !strings.Contains(err.Error(), "beta") {
		t.Errorf("an ambiguous machine must name the candidates, got %v", err)
	}
	if _, err := Resolve(home, "", "two"); err == nil {
		t.Errorf("a name that exists only as a directory must not resolve as --name")
	}
	profile, err := Resolve(home, "", "beta")
	if err != nil || profile.Name != "beta" {
		t.Errorf("--name beta must resolve, got %+v %v", profile, err)
	}
}

func TestRootsAreTheThreeDocumentedLinuxTrees(t *testing.T) {
	roots := Roots("/home/someone")
	for _, want := range []string{".mozilla/firefox", "snap/firefox/common/.mozilla/firefox", ".var/app/org.mozilla.firefox/.mozilla/firefox"} {
		found := false
		for _, root := range roots {
			if strings.HasSuffix(root, want) {
				found = true
			}
		}
		if !found {
			t.Errorf("no root ends in %q: %v", want, roots)
		}
	}
}
