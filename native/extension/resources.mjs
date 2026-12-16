// The release resource list is explicit: test modules and injected probes never ship.
export const RESOURCES = Object.freeze([
  "background.js",
  "flavors.js",
  "manifest.json",
  "status.html",
  "status.js",
  "theme-map.js",
]);

// Frozen identity shared with the installed Native Messaging allowed_extensions entry.
// Changing this ID creates a different Firefox extension and breaks existing installs.
export const EXTENSION_ID = "catpuccin-stylus@local";
