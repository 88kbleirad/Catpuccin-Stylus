package install

import (
	"fmt"
	"os"
	"path/filepath"
	"sort"

	"github.com/88kbleirad/Catpuccin-Stylus/native/internal/systemd"
)

// Source is what an installation is built from: the shipped unit templates, the generated
// flavor table, the routing table, the generic fallback's metadata and the compiled
// stylesheets. A repository checkout has them in four places; an extracted tarball has them
// side by side. Both are accepted, and nothing is guessed: every file is checked before the
// first write.
type Source struct {
	Root        string
	SocketUnit  string
	ServiceUnit string
	Flavors     string
	Routing     string
	Generic     string
	Generated   string
}

// ResolveSource finds the shipped artifacts. In order: the explicit directory, the
// environment, the working directory (a checkout you are standing in), then the prefix an
// installed binary lives in (`<bin>/../share/catpuccin-stylus`). A directory is accepted in
// either layout (see Source).
func ResolveSource(explicit string) (Source, error) {
	candidates := []string{}
	if explicit != "" {
		candidates = append(candidates, explicit)
	}
	if value := os.Getenv("CATPPUCCIN_STYLUS_SOURCE"); value != "" {
		candidates = append(candidates, value)
	}
	if working, err := os.Getwd(); err == nil {
		candidates = append(candidates, working)
	}
	if executable, err := os.Executable(); err == nil {
		dir := filepath.Dir(executable)
		candidates = append(candidates,
			filepath.Join(dir, "..", "share", "catpuccin-stylus"),
			filepath.Join(dir, "..", "lib", "catpuccin-stylus"),
		)
	}
	tried := []string{}
	for _, candidate := range candidates {
		absolute, err := filepath.Abs(candidate)
		if err != nil {
			continue
		}
		if source, ok := sourceAt(absolute); ok {
			return source, nil
		}
		tried = append(tried, absolute)
	}
	return Source{}, fmt.Errorf("cannot find the shipped artifacts (systemd units, flavors.json, routing.json, generic.json, generated/); tried: %s\npass --source <directory> (a checkout's root, or the directory the units and tables sit in)",
		joinOr(tried, "nothing"))
}

// sourceAt reads one candidate directory in whichever of the two layouts it carries.
func sourceAt(dir string) (Source, bool) {
	for _, layout := range []Source{
		{
			// A checkout: the collection's own tree.
			Root:        dir,
			SocketUnit:  filepath.Join(dir, "native", "systemd", systemd.SocketUnit),
			ServiceUnit: filepath.Join(dir, "native", "systemd", systemd.ServiceUnit),
			Flavors:     filepath.Join(dir, "native", "shared", "flavors.json"),
			Routing:     filepath.Join(dir, "native", "shared", "routing.json"),
			Generic:     filepath.Join(dir, "experimental", "generic.meta.json"),
			Generated:   filepath.Join(dir, "native", "generated"),
		},
		{
			// An extracted distribution: everything the installer needs in one directory.
			Root:        dir,
			SocketUnit:  filepath.Join(dir, "systemd", systemd.SocketUnit),
			ServiceUnit: filepath.Join(dir, "systemd", systemd.ServiceUnit),
			Flavors:     filepath.Join(dir, "flavors.json"),
			Routing:     filepath.Join(dir, "routing.json"),
			Generic:     filepath.Join(dir, "generic.json"),
			Generated:   filepath.Join(dir, "generated"),
		},
	} {
		if layout.complete() {
			return layout, true
		}
	}
	return Source{}, false
}

// complete reports whether every artifact is present and the generated tree carries at
// least one stylesheet.
func (s Source) complete() bool {
	for _, file := range []string{s.SocketUnit, s.ServiceUnit, s.Flavors, s.Routing, s.Generic} {
		info, err := os.Stat(file)
		if err != nil || info.IsDir() {
			return false
		}
	}
	stylesheets := 0
	err := filepath.WalkDir(s.Generated, func(path string, entry os.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if !entry.IsDir() && filepath.Ext(path) == ".css" {
			stylesheets++
		}
		return nil
	})
	return err == nil && stylesheets > 0
}

// GeneratedFiles lists the generated stylesheets as layout-relative names
// (`<flavor>/<slug>.css`), sorted, so the install and its manifest are deterministic.
func (s Source) GeneratedFiles() ([]string, error) {
	names := []string{}
	err := filepath.WalkDir(s.Generated, func(path string, entry os.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if entry.IsDir() {
			return nil
		}
		relative, err := filepath.Rel(s.Generated, path)
		if err != nil {
			return err
		}
		names = append(names, relative)
		return nil
	})
	if err != nil {
		return nil, err
	}
	sort.Strings(names)
	return names, nil
}

func joinOr(values []string, fallback string) string {
	if len(values) == 0 {
		return fallback
	}
	out := values[0]
	for _, value := range values[1:] {
		out += ", " + value
	}
	return out
}
