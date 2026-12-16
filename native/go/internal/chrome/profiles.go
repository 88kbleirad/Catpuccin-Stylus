package chrome

import (
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"sort"
	"strings"
)

// Profile is one Firefox profile on this machine: what profiles.ini says about it and
// what the filesystem says.
//
// `Dir` is where the sheet would go; `Path` is the value profiles.ini holds, kept so
// the report can show what was read rather than what was resolved.
type Profile struct {
	Name    string `json:"name"`
	Dir     string `json:"dir"`
	Root    string `json:"root"`
	Path    string `json:"path"`
	Default bool   `json:"default"`
	Exists  bool   `json:"exists"`
}

// Roots are the mozilla directories a Linux install may use, in the order they are
// tried: the documented default first, then the two sandboxed installs, whose whole
// tree moves (docs/native/implementation-plan.md §4.4). Discovery never assumes one
// of them exists — a root without a profiles.ini is skipped.
func Roots(home string) []string {
	return []string{
		filepath.Join(home, ".mozilla", "firefox"),
		filepath.Join(home, "snap", "firefox", "common", ".mozilla", "firefox"),
		filepath.Join(home, ".var", "app", "org.mozilla.firefox", ".mozilla", "firefox"),
	}
}

// Discover reads every profiles.ini under home's candidate roots.
func Discover(home string) ([]Profile, error) {
	var profiles []Profile
	for _, root := range Roots(home) {
		raw, err := os.ReadFile(filepath.Join(root, "profiles.ini"))
		if err != nil {
			if errors.Is(err, fs.ErrNotExist) {
				continue
			}
			return nil, fmt.Errorf("cannot read %s: %w", filepath.Join(root, "profiles.ini"), err)
		}
		profiles = append(profiles, profilesFromINI(root, string(raw))...)
	}
	return profiles, nil
}

// Resolve picks the profile a command acts on: an explicit directory, then a name,
// then the default profiles.ini marks. Nothing is guessed — an ambiguous or empty
// machine is an error that lists what was found.
func Resolve(home, dir, name string) (Profile, error) {
	if dir != "" {
		absolute, err := filepath.Abs(dir)
		if err != nil {
			return Profile{}, err
		}
		info, err := os.Stat(absolute)
		if err != nil {
			return Profile{}, fmt.Errorf("--profile %s: %w", dir, err)
		}
		if !info.IsDir() {
			return Profile{}, fmt.Errorf("--profile %s is not a directory", dir)
		}
		return Profile{Name: filepath.Base(absolute), Dir: absolute, Exists: true}, nil
	}
	profiles, err := Discover(home)
	if err != nil {
		return Profile{}, err
	}
	if name != "" {
		for _, profile := range profiles {
			if profile.Name == name {
				return profile, nil
			}
		}
		return Profile{}, fmt.Errorf("no profile named %q in %s", name, strings.Join(Roots(home), ", "))
	}
	for _, profile := range profiles {
		if profile.Default {
			return profile, nil
		}
	}
	return Profile{}, fmt.Errorf("no default profile found; pass --profile DIR or one of --name: %s", names(profiles))
}

func names(profiles []Profile) string {
	if len(profiles) == 0 {
		return "(none discovered)"
	}
	list := make([]string, 0, len(profiles))
	for _, profile := range profiles {
		marker := ""
		if profile.Default {
			marker = "*"
		}
		list = append(list, marker+profile.Name)
	}
	sort.Strings(list)
	return strings.Join(list, ", ")
}

// --- profiles.ini -------------------------------------------------------------

type iniSection struct {
	name string
	keys map[string]string
}

func (s iniSection) get(key string) string { return s.keys[key] }

// parseINI reads the subset of INI profiles.ini uses: `[Section]`, `key=value`,
// `#`/`;` comments and blank lines. Anything else is skipped rather than guessed at,
// because a file a wrong parser mangles is a file whose profiles go missing.
func parseINI(text string) []iniSection {
	var sections []iniSection
	current := -1
	for _, line := range strings.Split(text, "\n") {
		line = strings.TrimSpace(strings.TrimSuffix(line, "\r"))
		if line == "" || strings.HasPrefix(line, "#") || strings.HasPrefix(line, ";") {
			continue
		}
		if strings.HasPrefix(line, "[") && strings.HasSuffix(line, "]") {
			sections = append(sections, iniSection{name: strings.TrimSpace(line[1 : len(line)-1]), keys: map[string]string{}})
			current = len(sections) - 1
			continue
		}
		if current < 0 {
			continue
		}
		key, value, ok := strings.Cut(line, "=")
		if !ok {
			continue
		}
		sections[current].keys[strings.TrimSpace(key)] = strings.TrimSpace(value)
	}
	return sections
}

// profilesFromINI turns one profiles.ini into profiles, in file order.
//
// Three ways to be the default exist in the wild: `Default=1` inside the profile's
// own section (what current Firefox writes), `Default=<path>` inside an
// `[Install…]` section, and the legacy `[General] Default=<section>`. The one the
// file uses wins; a name is only ever matched against a section that has a Path.
func profilesFromINI(root, text string) []Profile {
	sections := parseINI(text)
	var profiles []Profile
	byPath := map[string]int{}
	byName := map[string]int{}
	for _, section := range sections {
		path := section.get("Path")
		if path == "" || strings.HasPrefix(section.name, "Install") || section.name == "General" {
			continue
		}
		dir := path
		if section.get("IsRelative") != "0" {
			dir = filepath.Join(root, path)
		}
		name := section.get("Name")
		if name == "" {
			name = filepath.Base(path)
		}
		info, err := os.Stat(dir)
		profiles = append(profiles, Profile{
			Name:    name,
			Dir:     dir,
			Root:    root,
			Path:    path,
			Default: section.get("Default") == "1",
			Exists:  err == nil && info.IsDir(),
		})
		byPath[path] = len(profiles) - 1
		byName[section.name] = len(profiles) - 1
	}
	if len(profiles) == 0 {
		return nil
	}
	marked := false
	for _, profile := range profiles {
		if profile.Default {
			marked = true
		}
	}
	if marked {
		return profiles
	}
	for _, section := range sections {
		value := section.get("Default")
		if value == "" || !(strings.HasPrefix(section.name, "Install") || section.name == "General") {
			continue
		}
		if index, ok := byPath[value]; ok {
			profiles[index].Default = true
			return profiles
		}
		if index, ok := byName[value]; ok {
			profiles[index].Default = true
			return profiles
		}
	}
	return profiles
}
