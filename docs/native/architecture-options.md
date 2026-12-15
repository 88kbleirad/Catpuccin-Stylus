# Native bridge — architecture options

Three ways to give the existing collection a Linux-native Firefox front end were
evaluated. The proof of concept implements option A; the others are recorded so the
decision is not re-litigated from scratch.

## A. WebExtension + native messaging host + Unix socket (chosen)

```
catpuccin-stylus set mocha
   │  newline JSON over $XDG_RUNTIME_DIR/catpuccin-stylus/bridge.sock (0600)
   ▼
native messaging host  ──►  uint32-length frames on stdin/stdout
   ▲                                  │
   │                                  ▼
   └──  extension background page: browser.theme.update(), tabs.insertCSS()
```

- Browser UI and websites move in the same command.
- No TCP listener, no root, no credentials; the socket directory is user-only.
- The CLI compiles adapters with the repository's own build (`build/`, `tools/lib/adapter.mjs`).
- Weakness: the host is started by Firefox (`runtime.connectNative`), so the terminal
  cannot start it alone: the socket exists while the browser runs, and the bridge dies
  with it. `systemd --user` ownership of the socket would not change that, because a
  unit cannot hold the extension's port while the browser is closed — see the decision
  record for what it would and would not buy.

## B. WebExtension + `userChrome.css`/`userContent.css` written by the CLI

- No messaging at all: the CLI writes CSS and restarts Firefox.
- Square chrome and a forced font are easy; **dynamic colours are not**: a static
  stylesheet cannot follow a theme chosen at runtime, and every change needs a restart.
- Rejected for R8 (live switching) and R9 (synchronised UI).

## C. Keep Stylus as the website theming engine

- Smallest amount of new code for websites.
- Rejected by R3: the brief asks for an independent extension without Stylus, and Stylus
  cannot theme the browser chrome at all.

## Decision

Phase 13: option A, with the theme and the injected stylesheets driven by one terminal
command. Details, verification and what remains unproven are in
[decisions/0001-native-bridge.md](decisions/0001-native-bridge.md).

**Phase 14 supersedes this choice for production**: the same verified browser path,
with the socket and the state moved behind a `systemd --user` socket unit and a
per-user daemon, and the native messaging host reduced to a stateless translator. The
comparison of all three options against the nine axes of that brief, and the reason the
host must stay Firefox-spawned while the daemon must not, are in
[architecture.md](architecture.md) and
[decisions/0002-native-architecture.md](decisions/0002-native-architecture.md).
