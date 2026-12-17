#!/usr/bin/env bash
# The Phase 16 runner: the same isolated environment as the Phase 13 proof-of-concept
# runner, with the Go host of native/go in place of the Node one.
#
#   export POC_ROOT=/var/tmp/catp16/poc      # optional; the default is $TMPDIR/catpuccin-poc
#   export FIREFOX=/var/tmp/catp16/firefox/firefox   # required unless firefox is on PATH
#   native/poc/run-firefox-go.sh &           # builds, starts Xvfb + the daemon, runs Firefox
#   source "$POC_ROOT/gates.sh"              # env.sh + the socket the gates talk to
#   node native/poc/verify-css.mjs           # the Phase 13 gates, unchanged
#   node native/poc/verify-theme.mjs
#
# What is different from run-firefox.sh:
#
#   * the native host is the Go binary (native/go), registered through a symlink named
#     `catpuccin-stylus-host` so Firefox's argv[0] dispatch works without a manifest
#     argument;
#   * the state authority is the Go daemon, started here and left running, so the gates
#     exercise the real architecture: extension ↔ host ↔ daemon;
#   * the gates talk to the host's *debug bridge* ($CATPPUCCIN_STYLUS_SOCKET), which
#     exists only because this runner sets CATPPUCCIN_STYLUS_DEBUG=1;
#   * everything is staged under $POC_ROOT, including the data directory the host reads
#     (routing.json, generic.json, generated/), so nothing in the repository is written;
#   * the browser's own interface is installed before the browser starts —
#     `catpuccin-stylus chrome install` writes userChrome.css into the profile (Phase 18),
#     so every live gate runs with the sheet present;
#   * Marionette is enabled (a private port, $POC_MARIONETTE_PORT) because the chrome
#     gate measures the browser's computed styles, which no other surface exposes;
#   * the build under test names itself in $FIREFOX_VERSION, which the chrome gate prints
#     in its section title so a measurement carries the browser it came from.
#
# POC_NO_BROWSER=1 stops after the environment is up, which is what the multi-profile
# gate uses: it starts the browsers itself.
set -euo pipefail

ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)
POC_ROOT=${POC_ROOT:-${TMPDIR:-/tmp}/catpuccin-poc}
FIREFOX=${FIREFOX:-$(command -v firefox || true)}
FIREFOX_VERSION=
if [[ -x "$FIREFOX" ]]; then FIREFOX_VERSION=$("$FIREFOX" --version | head -1); fi
DISPLAY_NAME=${POC_DISPLAY:-:99}
POC_NO_BROWSER=${POC_NO_BROWSER:-0}
MARIONETTE_PORT=${POC_MARIONETTE_PORT:-2828}

# Go's build cache and temporary directory follow GOCACHE/GOTMPDIR when the caller sets
# them; the runner only insists that the compiler is available.
for tool in Xvfb scrot xdotool node go; do
  command -v "$tool" > /dev/null || { echo "$tool is required" >&2; exit 2; }
done

XVFB_PID=
DAEMON_PID=
WEBEXT_PID=
cleanup_children() {
  for child in "$WEBEXT_PID" "$DAEMON_PID" "$XVFB_PID"; do
    [[ -z "$child" ]] || kill -TERM "$child" 2>/dev/null || true
  done
}
trap cleanup_children EXIT
trap 'exit 0' TERM INT
mkdir -p "$POC_ROOT/home" "$POC_ROOT/run" "$POC_ROOT/shots" "$POC_ROOT/bin" "$POC_ROOT/data/catpuccin-stylus"
chmod 700 "$POC_ROOT/run"
rm -rf "$POC_ROOT/profile"
mkdir -p "$POC_ROOT/profile"

echo "building the native binary"
(cd "$ROOT/native/go" && go build -trimpath -o "$POC_ROOT/bin/catpuccin-stylus" ./cmd/catpuccin-stylus)
ln -sf "$POC_ROOT/bin/catpuccin-stylus" "$POC_ROOT/bin/catpuccin-stylus-host"

# A private display per POC_ROOT: a second run must not repaint the first one's window.
if ! DISPLAY="$DISPLAY_NAME" xdpyinfo > /dev/null 2>&1; then
  Xvfb "$DISPLAY_NAME" -screen 0 1280x1000x24 -nolisten tcp &
  XVFB_PID=$!
  for _ in $(seq 1 50); do
    DISPLAY="$DISPLAY_NAME" xdpyinfo > /dev/null 2>&1 && break
    sleep 0.2
  done
fi

export DISPLAY="$DISPLAY_NAME"
export HOME="$POC_ROOT/home"
export XDG_RUNTIME_DIR="$POC_ROOT/run"
export XDG_STATE_HOME="$POC_ROOT/state"
export XDG_CONFIG_HOME="$POC_ROOT/config"
export XDG_DATA_HOME="$POC_ROOT/data-parent"
export CATPPUCCIN_STYLUS_DEBUG=1
export CATPPUCCIN_STYLUS_HOST_SOCKET="$XDG_RUNTIME_DIR/bridge.sock"
export CATPPUCCIN_STYLUS_HOST_PROFILE="${CATPPUCCIN_STYLUS_HOST_PROFILE:-profile-a}"
export CATPPUCCIN_STYLUS_TEST_EXTENSION="$POC_ROOT/test-extension"
node "$ROOT/native/extension/test/assemble.mjs" --out "$CATPPUCCIN_STYLUS_TEST_EXTENSION"
# Marionette drives the browser's own window from the chrome gate; the sandbox flag is
# what lets a chrome-context script reach `Services`.
export MOZ_REMOTE_ALLOW_SYSTEM_ACCESS=1
# Firefox inherits this environment, and so does the host it spawns. Nothing here may
# name the socket the *gates* talk to, or the host would dial its own debug bridge: the
# gates' variable lives in gates.sh instead.
mkdir -p "$XDG_STATE_HOME" "$XDG_CONFIG_HOME" "$XDG_DATA_HOME"
DATA_DIR="$XDG_DATA_HOME/catpuccin-stylus"
mkdir -p "$DATA_DIR"

# The native messaging manifest Firefox reads, pointing at the Go host through the
# symlink whose name is what makes it a host start.
node "$ROOT/native/install.mjs" --home "$HOME" --host-path "$POC_ROOT/bin/catpuccin-stylus-host"

# The compiled stylesheets the host ships to the browser, and the tables it needs to
# decide which one belongs to which domain.
node "$ROOT/native/build/build-css.mjs" --all --data-dir "$DATA_DIR"
cp "$ROOT/native/shared/flavors.json" "$DATA_DIR/flavors.json"

# The state authority: one daemon for every browser this environment starts.
rm -f "$XDG_RUNTIME_DIR/catpuccin-stylus/control.sock"
"$POC_ROOT/bin/catpuccin-stylus" daemon \
  --socket "$XDG_RUNTIME_DIR/catpuccin-stylus/control.sock" \
  --state "$XDG_STATE_HOME/catpuccin-stylus/state.json" \
  --config "$XDG_CONFIG_HOME/catpuccin-stylus/config.json" \
  --flavors "$DATA_DIR/flavors.json" \
  > "$POC_ROOT/daemon.log" 2>&1 &
DAEMON_PID=$!
echo "$DAEMON_PID" > "$POC_ROOT/daemon.pid"

cat > "$POC_ROOT/env.sh" <<EOF
export DISPLAY=$DISPLAY
export HOME=$HOME
export XDG_RUNTIME_DIR=$XDG_RUNTIME_DIR
export XDG_STATE_HOME=$XDG_STATE_HOME
export XDG_CONFIG_HOME=$XDG_CONFIG_HOME
export XDG_DATA_HOME=$XDG_DATA_HOME
export POC_ROOT=$POC_ROOT
export FIREFOX=$FIREFOX
export FIREFOX_VERSION='$FIREFOX_VERSION'
export FONTCONFIG_FILE='${FONTCONFIG_FILE:-}'
export FONTCONFIG_PATH='${FONTCONFIG_PATH:-}'
export CATPPUCCIN_STYLUS_DEBUG=1
export CATPPUCCIN_STYLUS_HOST_SOCKET=$CATPPUCCIN_STYLUS_HOST_SOCKET
export CATPPUCCIN_STYLUS_HOST_PROFILE=$CATPPUCCIN_STYLUS_HOST_PROFILE
export POC_MARIONETTE_PORT=$MARIONETTE_PORT
export CATPPUCCIN_STYLUS_TEST_EXTENSION='$CATPPUCCIN_STYLUS_TEST_EXTENSION'
EOF

# The gates only: CATPPUCCIN_STYLUS_SOCKET is Phase 13's name for "the socket I talk to",
# which in this architecture is the host's debug bridge. A production process must never
# see it (see native/go/internal/state/store.go).
cat > "$POC_ROOT/gates.sh" <<EOF
source $POC_ROOT/env.sh
export CATPPUCCIN_STYLUS_SOCKET=$CATPPUCCIN_STYLUS_HOST_SOCKET
EOF

echo "installing the chrome sheet into the profile the browser will run"
"$POC_ROOT/bin/catpuccin-stylus" chrome install --profile "$POC_ROOT/profile"

echo "waiting for the daemon socket at $XDG_RUNTIME_DIR/catpuccin-stylus/control.sock"
for _ in $(seq 1 150); do
  [[ -S "$XDG_RUNTIME_DIR/catpuccin-stylus/control.sock" ]] && break
  sleep 0.2
done
[[ -S "$XDG_RUNTIME_DIR/catpuccin-stylus/control.sock" ]] || { echo "the daemon never listened" >&2; exit 1; }
echo "environment ready: daemon pid $DAEMON_PID, data $DATA_DIR"

if [[ "$POC_NO_BROWSER" == "1" ]]; then
  echo "POC_NO_BROWSER=1: the environment is up and no browser was started"
  wait "$DAEMON_PID"
fi

# web-ext does not pass the signal on to the browser it started, so stopping this script
# would leave Firefox (and the host it spawned) behind. The host knows which socket it
# owns and which Firefox started it, so the browser is found through the host and stopped
# on the way out.
stop_browser() {
  for host in $(pgrep -f "catpuccin-stylus-host" 2>/dev/null); do
    if tr '\0' '\n' < "/proc/$host/environ" 2>/dev/null | grep -qx "CATPPUCCIN_STYLUS_HOST_SOCKET=$CATPPUCCIN_STYLUS_HOST_SOCKET"; then
      parent=$(awk '{print $4}' "/proc/$host/stat" 2>/dev/null)
      if [[ -n "$parent" && "$parent" != "1" ]]; then
        kill -TERM "$parent" 2>/dev/null
        # Firefox ignores a polite SIGTERM on this build; a browser that outlives this
        # script would keep a host (and a socket) behind it.
        timeout 2 pidwait -p "$parent" 2>/dev/null || kill -KILL "$parent" 2>/dev/null || true
      fi
    fi
  done
  cleanup_children
}
trap stop_browser EXIT
trap 'exit 0' TERM INT

# --verbose is what puts the browser's own stderr into this script's output: web-ext
# forwards Firefox's stderr only at debug level (lib/firefox/index.js), and a native
# messaging host's stderr is the browser's stderr. Without it a gate that loses the
# host leaves an evidence file with web-ext's start-up lines and nothing about the loss.
npm exec --yes web-ext -- run \
  --verbose \
  --source-dir "$CATPPUCCIN_STYLUS_TEST_EXTENSION" \
  --firefox "$FIREFOX" \
  --firefox-profile "$POC_ROOT/profile" \
  --arg=--marionette \
  --pref=marionette.port="$MARIONETTE_PORT" \
  --no-reload &
WEBEXT_PID=$!
wait "$WEBEXT_PID"
