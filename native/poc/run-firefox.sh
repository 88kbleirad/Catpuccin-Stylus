#!/usr/bin/env bash
# Starts the disposable Firefox the two PoC gates expect: a private X display, a
# temporary HOME, a private runtime directory for the bridge socket, the native
# messaging host registered, the stylesheets compiled and the extension loaded as
# a temporary add-on. Nothing here touches the operator's real Firefox profile.
#
#   export POC_ROOT=/data/tmp/catpuccin-poc     # optional; the default is $TMPDIR/catpuccin-poc
#   export FIREFOX=/path/to/firefox             # required unless firefox is on PATH
#   native/poc/run-firefox.sh &                 # keeps Firefox in the foreground
#   source "$POC_ROOT/env.sh"                   # DISPLAY, HOME, XDG_RUNTIME_DIR, the debug switch
#   node native/poc/verify-css.mjs
#   node native/poc/verify-theme.mjs
#
# `web-ext run` installs `native/extension/` as a temporary add-on, so the PoC
# needs no signing and no permanent profile. Requirements: Xvfb, scrot, xdotool,
# a Firefox release build, and network access for the live tabs.
set -euo pipefail

ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)
POC_ROOT=${POC_ROOT:-${TMPDIR:-/tmp}/catpuccin-poc}
DISPLAY_NAME=${POC_DISPLAY:-:99}
FIREFOX=${FIREFOX:-$(command -v firefox || true)}

if [[ -z "$FIREFOX" || ! -x "$FIREFOX" ]]; then
  echo "FIREFOX must point at an executable Firefox build (got: ${FIREFOX:-<unset>})" >&2
  exit 2
fi
for tool in Xvfb scrot xdotool; do
  command -v "$tool" > /dev/null || { echo "$tool is required" >&2; exit 2; }
done

mkdir -p "$POC_ROOT/home" "$POC_ROOT/run" "$POC_ROOT/shots"
chmod 700 "$POC_ROOT/run"
rm -rf "$POC_ROOT/profile"
mkdir -p "$POC_ROOT/profile"

# A private display per POC_ROOT: a second PoC run must not repaint the first one's
# window, and the screenshots the gates take have to show this run's Firefox.
if ! DISPLAY="$DISPLAY_NAME" xdpyinfo > /dev/null 2>&1; then
  Xvfb "$DISPLAY_NAME" -screen 0 1280x1000x24 -nolisten tcp &
  for _ in $(seq 1 50); do
    DISPLAY="$DISPLAY_NAME" xdpyinfo > /dev/null 2>&1 && break
    sleep 0.2
  done
fi

export DISPLAY="$DISPLAY_NAME"
export HOME="$POC_ROOT/home"
export XDG_RUNTIME_DIR="$POC_ROOT/run"
export CATPPUCCIN_STYLUS_DEBUG=1   # the gates' debug-* requests; the CLI never sends them

# The native messaging host is started by Firefox, so it inherits this environment:
# the socket the terminal side connects to and the debug switch above.
node "$ROOT/native/install.mjs" --home "$HOME"
rm -f "$XDG_RUNTIME_DIR/bridge.sock"

# The gates open github.com (dedicated adapter), senglish.net (dedicated adapter)
# and example.com (generic fallback); the manifest declares exactly those origins
# and build-css.mjs compiles exactly those artifacts.
node "$ROOT/native/build/build-css.mjs" --adapter github.com --adapter senglish.net --generic example.com

cat > "$POC_ROOT/env.sh" <<EOF
export DISPLAY=$DISPLAY
export HOME=$HOME
export XDG_RUNTIME_DIR=$XDG_RUNTIME_DIR
export POC_ROOT=$POC_ROOT
export CATPPUCCIN_STYLUS_SOCKET=$XDG_RUNTIME_DIR/bridge.sock
EOF

echo "waiting for the bridge socket at $XDG_RUNTIME_DIR/bridge.sock"
for _ in $(seq 1 150); do
  [[ -S "$XDG_RUNTIME_DIR/bridge.sock" ]] && break
  sleep 0.4
done
[[ -S "$XDG_RUNTIME_DIR/bridge.sock" ]] || echo "warning: no socket yet; Firefox may still be starting" >&2

exec npm exec --yes web-ext -- run \
  --source-dir "$ROOT/native/extension" \
  --firefox "$FIREFOX" \
  --firefox-profile "$POC_ROOT/profile" \
  --no-reload
