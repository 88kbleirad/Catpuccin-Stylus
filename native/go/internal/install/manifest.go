package install

import (
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
)

// Schema is the record's document version. It moves only with a migration.
const Schema = 1

// LoadManifest reads the ownership record. A missing record is `fs.ErrNotExist`, which is
// the answer "this installation is not installed", not an error.
func LoadManifest(path string) (*Manifest, error) {
	raw, err := os.ReadFile(path)
	if err != nil {
		if errors.Is(err, fs.ErrNotExist) {
			return nil, fs.ErrNotExist
		}
		return nil, err
	}
	manifest := &Manifest{}
	if err := json.Unmarshal(raw, manifest); err != nil {
		return nil, fmt.Errorf("%s is not a readable install record: %w", path, err)
	}
	if manifest.Schema != Schema {
		return nil, fmt.Errorf("%s carries schema %d; this build writes %d", path, manifest.Schema, Schema)
	}
	return manifest, nil
}

// save writes the record atomically (temp file in the same directory, fsync, rename), so a
// reader never sees a half-written manifest and a crash leaves either the previous record
// or the next one.
func (m *Manifest) save(path string) error {
	raw, err := json.MarshalIndent(m, "", "  ")
	if err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return err
	}
	temp := path + ".tmp"
	file, err := os.OpenFile(temp, os.O_CREATE|os.O_TRUNC|os.O_WRONLY, 0o600)
	if err != nil {
		return err
	}
	if _, err := file.Write(append(raw, '\n')); err != nil {
		file.Close()
		os.Remove(temp)
		return err
	}
	if err := file.Sync(); err != nil {
		file.Close()
		os.Remove(temp)
		return err
	}
	if err := file.Close(); err != nil {
		os.Remove(temp)
		return err
	}
	if err := os.Rename(temp, path); err != nil {
		os.Remove(temp)
		return err
	}
	if directory, err := os.Open(filepath.Dir(path)); err == nil {
		_ = directory.Sync()
		directory.Close()
	}
	return nil
}

// entry returns the record of a path, or nil.
func (m *Manifest) entry(path string) *Owned {
	for index := range m.Entries {
		if m.Entries[index].Path == path {
			return &m.Entries[index]
		}
	}
	return nil
}

// put records (or updates) one owned thing. A directory that already exists is not
// recorded as created.
func (m *Manifest) put(owned Owned) {
	if existing := m.entry(owned.Path); existing != nil {
		existing.Kind = owned.Kind
		existing.SHA256 = owned.SHA256
		existing.Mode = owned.Mode
		existing.Link = owned.Link
		existing.Created = existing.Created || owned.Created
		return
	}
	m.Entries = append(m.Entries, owned)
}

// drop removes a path from the record (an uninstall).
func (m *Manifest) drop(path string) {
	kept := m.Entries[:0]
	for _, entry := range m.Entries {
		if entry.Path != path {
			kept = append(kept, entry)
		}
	}
	m.Entries = kept
}

// addBackup records that this installation moved a file of the user's aside before
// writing over it. The list is oldest first, so an uninstall restores the file the user
// actually had before this tool ever touched the path.
func (m *Manifest) addBackup(path, backup string) {
	entry := m.entry(path)
	if entry == nil {
		return
	}
	for _, known := range entry.Backups {
		if known == backup {
			return
		}
	}
	entry.Backups = append(entry.Backups, backup)
}

// ownsLink is owns() for a symlink, which has a target instead of bytes.
func (m *Manifest) ownsLink(path, target string) bool {
	entry := m.entry(path)
	return entry != nil && entry.Kind == KindLink && entry.Link == target
}

// oursToReplace reports whether the record says this path still carries the bytes this
// installation wrote there. It is not the same question as owns(): a file whose content
// changed since the installation is the user's edit now, whatever the source says today,
// so a reinstall replaces a file that is untouched and refuses one that is not.
func (m *Manifest) oursToReplace(path string) bool {
	entry := m.entry(path)
	if entry == nil || entry.SHA256 == "" {
		return false
	}
	current, err := hashFile(path)
	return err == nil && current == entry.SHA256
}
