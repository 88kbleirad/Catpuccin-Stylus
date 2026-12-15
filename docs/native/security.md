# Security boundaries

§5 of the Phase 14 brief, stated as boundaries that can be checked rather than as
intentions. Every "verified" row is an assertion in `native/exp/`
([architecture gate](evidence/phase-14/architecture-gate.txt),
[socket-activation gate](evidence/phase-14/socket-activation.txt)); every "designed"
row is what Phase 15 must implement and what its gate must assert.

## 1. Threat model

| asset | what a compromise costs |
| --- | --- |
| the selection in `state.json` | a wrong flavour, a site left unthemed; recoverable by one command |
| the socket | whoever holds it can change the theme and the exclusions — nothing else |
| the browser's own API surface | `theme`, `tabs.insertCSS`/`removeCSS` on the origins the extension declares |
| what is **not** an asset here | no credentials, no cookies, no browsing history, no page text, no filesystem access beyond the four XDG directories |

| adversary | in or out of scope |
| --- | --- |
| another local user on the machine | **out** — must not be able to reach the socket or read the state |
| a web page the user visits | **out** — must not reach the socket, must not be able to remove the theme silently |
| an extension other than ours | **out** — `allowed_extensions` names exactly one id |
| an attacker on the network | **out** — no network listener exists to attack |
| another process running as the same user | **in scope as trust, not as defense**: it can talk to the socket, because it can also just edit `state.json`. The design makes that harmless (see §7) rather than pretending to prevent it |
| a hostile `state.json` (hand-edited, or written by something else) | **in** — the daemon validates on load and degrades field by field |

## 2. Verified boundaries

| boundary | how it is established | evidence |
| --- | --- | --- |
| no root, ever | the daemon runs in the user's session, the socket unit is `--user`, nothing is written outside XDG paths | §1–§9 of the architecture gate run as an unprivileged user; `systemd-run --user` in the socket gate |
| exactly one extension may talk to the host | `allowed_extensions` names one id, and the extension manifest declares the same id | `tools/native/verify-host.mjs` §4 reads both files back and compares them |
| the host's debug surface is off unless asked for | `debug-*` messages are refused with `debug messages are disabled`; the bridge socket exists only under `--allow-debug`/`CATPPUCCIN_STYLUS_DEBUG=1`, is 0600, and is a test surface the shipped unit never enables | `verify-host.mjs` §3 (refusal) and the Phase 13 gates' runner, which is the only thing that turns it on |
| a process that cannot speak the protocol gets no state | an unparseable frame, a message with no `type`, and an unknown type are each answered with `error` and the stream stays aligned | `verify-host.mjs` §1; the Go tests in `internal/host` cover the same paths in-process |
| one socket, 0600 | the *unit* owns the node and its mode | socket gate §1: `SocketMode=0600` reaches the node as `0600` |
| one directory, 0700 | created by the unit (`DirectoryMode=0700`) or by a fallback daemon that creates it itself | socket gate §1 (unit), architecture gate §1 (fallback daemon, `700`) |
| no state file another user can read | written 0600, temp sibling 0600 | architecture gate §3 |
| the peer's identity is checked by the kernel | `SO_PEERCRED` (`GetsockoptUcred`) on every accepted connection; a foreign uid is closed without a reply | implemented in `native/exp/go/server.go`; **not asserted here** — it needs a second uid, which this environment does not have |
| every request is validated before it can change anything | method allowlist, typed params, flavour/accent/domain vocabularies, 64 KiB line cap, one `id` grammar | architecture gate §2 — 18 refused requests, revision still 0 |
| the socket has no network twin | `AF_UNIX` only; no `net.Listen("tcp")` anywhere in the runtime | code review + the prototype's single `net.Listen("unix", …)`; the gate asserts the socket path, not the absence of a port |
| a flood of clients is bounded | a connection cap (16) with `too-many-clients` and an immediate close; one line cap; no unbounded buffer | designed (the cap is reported by `status`); the refusals are not yet asserted |
| no history, no page content, no URL | the daemon's vocabulary has no URL field; `status` reports counts and a uid-free profile hash only; the host translates `exclude-domain` from a domain string, which the extension derives from a tab *inside* the browser | designed; the Phase 13 extension already refuses non-`http(s)` tabs (`feasibility.md` §2.9) |

## 3. What the unit must say, and why it must say it

Two properties are **not** systemd defaults, and the socket-activation experiment
showed both:

| property | default | why the default is wrong here |
| --- | --- | --- |
| `SocketMode=` | `0666` (subject to the umask; systemd-socket-activate produced `0644`) | the theme socket must be `0600`; leaving it to the umask makes the boundary depend on the installer's environment |
| `RemoveOnStop=` | `off` | stopping the unit would leave a socket node behind whose owner is not obvious; with `RemoveOnStop=yes` the node goes with the unit (asserted) |

`DirectoryMode=0700` is also not optional: the node's directory is what keeps `$TMPDIR`
fallbacks honest, and systemd's own default for it is `0755`.

## 4. Unit hardening (designed, Phase 19's gate)

The daemon needs: the state directory, `SIGHUP`, and inherited listeners. It needs
nothing else, so the shipped unit should say so:

| directive | effect |
| --- | --- |
| `NoNewPrivileges=yes`, `CapabilityBoundingSet=` | no privilege, no capability |
| `RestrictAddressFamilies=AF_UNIX` | no socket other than the Unix one — a network syscall fails, not "is unused" |
| `PrivateTmp=yes`, `ProtectSystem=strict`, `ProtectHome=read-only`, `ReadWritePaths=%S/catpuccin-stylus` | the only writable path is the one the state file needs |
| `MemoryDenyWriteExecute=yes`, `LockPersonality=yes`, `RestrictNamespaces=yes`, `RestrictSUIDSGID=yes` | hardening that costs a state-only service nothing |
| `SystemCallFilter=@system-service`, `SystemCallArchitectures=native` | the service's syscall surface |
| `UMask=0077` | anything the daemon creates is private even if a mode is missed |
| `ExecStart` with an absolute path, `Type=exec`, `BusName=` unset | no name on the session bus to be spoofed |

These are **not** exercised by Phase 14. The socket gate runs the daemon as a plain
`systemd-run` command, so the table is a requirement for Phase 19, where `doctor` must
also print the unit's `ActiveState`/`SocketMode` so a user can see what is in force.

## 5. No arbitrary shell execution, no dynamic code

* the daemon and the host never call `sh`, `exec` or a package manager; the host
  manifest's `path` is absolute and points at an installed binary;
* no `eval`, no dynamic module load, no plugin directory: adding a site is a *build*
  action (`src/sites/<slug>/` → `generated/`), never a runtime one;
* the extension receives only compiled CSS the terminal side already built, and it
  inserts it with `cssOrigin: "user"` (verified in Phase 13 §2.4). The daemon cannot
  ask the browser to run anything: its vocabulary has no "execute" method;
* a CSS path is never built from client input: the daemon hands out a *flavour name*
  from the generated vocabulary, and the host maps it to
  `generated/<flavor>/<slug>.css` after checking the file is one of the routing table's
  slugs. A crafted flavour cannot traverse a path because an unknown flavour is refused
  before any file is opened.

## 6. What is never collected

Stated so a reviewer can check it against the code:

* **no page text, no DOM, no form values**: the extension's content side does not
  exist — it uses `tabs.insertCSS` and never `executeScript` outside the debug hooks;
* **no URLs sent to the daemon**: exclusion is decided inside the browser from a tab's
  hostname, and only the resulting *domain string* (or a count) ever leaves it. The
  `status` result carries no hostname;
* **no cookies, no history, no bookmarks, no credentials**;
* **no telemetry**: nothing is sent anywhere; the daemon's logs are local stderr and
  contain paths and counts, never a URL;
* **the extension's permissions stay what Phase 13 declared** — `theme`,
  `nativeMessaging`, `storage`, `tabs`, and the site origins the adapters need
  ([requirements.md](requirements.md) R3). A production extension adds origins only
  when an adapter that needs them is added, which is a reviewable diff.

## 7. Same-user processes: why trust is the right answer

A process running as the user can already write `state.json`, so the socket cannot be
made more privileged than the file. The design keeps that harmless:

* **the daemon holds no secret**: everything it knows is in a world-readable-by-owner
  file, so impersonating the CLI gains nothing;
* **a forged request can only select a flavour, toggle a switch, or exclude a domain**
  — operations the user can see the effect of, and undo with one command;
* **no destructive path exists**: there is no "delete my profile", no file API, no
  shell, no URL fetch. The worst outcome is a wrong theme;
* **the audit trail is the state itself**: `updatedBy` and `updatedAt` say when and
  from which role the last change came.

That is why there is no token, no peer-pid allowlist and no `SO_PEERCRED` *policy*
beyond uid equality: every one of them would be security theatre over a file the
attacker could edit anyway.

## 8. Residual risks, named

| risk | status | owner |
| --- | --- | --- |
| a foreign uid connecting successfully | unverified: the check exists, the environment has one uid | Phase 15's unit test or CI job with a second account |
| the unit directives in §4 | designed, unexecuted | Phase 19 (`doctor` + an installed-unit gate) |
| the connection cap and line cap | implemented, not asserted for the refusal path | Phase 15's gate |
| the installer's writable locations | designed (Phase 19); installing a host manifest into `~/.mozilla` is a user-writable location by Firefox's design | Phase 19/20 |
| `experimental` adapters being served | policy exists (`experimentalAdapters`), not yet enforced by the host | Phase 16 |
| a compromised *signed* extension | bounded by the fact that the daemon accepts no stylesheet and no command from the browser side | accepted |
