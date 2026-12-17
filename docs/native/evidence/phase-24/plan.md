# Phase 24 — plan

## Why this phase exists

Phase 23 pushed the release candidate and ran the two workflows on it. Two gate defects
were found and fixed (they are recorded in `../phase-23/remote-ci.md` §4). What remained
was not a gate defect but a **product** one: on the CI platform — Ubuntu 26.04.1, systemd
259, `kernel.apparmor_restrict_unprivileged_userns=1`, uid 1001 — the installed service
unit never starts.

```
INSTALLED_LIFECYCLE FAILED: Error: installed service activation failed; status: the connection ended: …
ExecMainStatus=218; Result=exit-code
```

`218` is systemd's `EXIT_CAPABILITIES`. A throwaway diagnostic workflow
(`.github/workflows/diag-userns.yml` on the branch `diag/userns-probe`, deleted after use)
bisected the unit's directive set against the runner's own user manager; the outputs are
retained in [`userns-probe.txt`](userns-probe.txt). The answer:

* `CapabilityBoundingSet=` — fatal on its own (`218`);
* the file-system block (PrivateTmp/ProtectSystem/ProtectHome/ReadWritePaths plus the
  kernel protections) — fatal as a set (`218`), while `PrivateTmp=yes` alone starts and
  leaves `/tmp` **shared** (systemd accepted the directive and applied nothing);
* every other directive the unit carries (NoNewPrivileges, RestrictAddressFamilies,
  RestrictNamespaces, RestrictRealtime, RestrictSUIDSGID, LockPersonality,
  MemoryDenyWriteExecute, SystemCallFilter, SystemCallArchitectures, UMask) — passes.

The same container that develops this project shows the second half of the problem: its
host user manager *applies* the file-system block, while the user manager the installed
gate runs it in applies nothing — and the gate, before this phase, could not tell the
difference, because it never measured either.

## Objective

Make the installed unit's sandbox true wherever it is installed:

1. the daemon starts on every platform the channel supports;
2. a directive the platform cannot enforce is not in the unit at all — a unit that claims
   isolation it does not have is worse than one that states what it has;
3. the measurement is recorded where a reader looks: the install report, the installation
   record, `doctor`, and the gate;
4. the gate that installs the chain verifies the unit against the manager that will run
   it, and records the platform's own manager as evidence that the difference cannot hide
   again.

## Work

| # | Step | Where |
| --- | --- | --- |
| 1 | Measure whether the manager applies the file-system block (start one unit, read its own `/proc/self/mountinfo`) | `native/go/internal/systemd/sandbox.go` |
| 2 | Mark the block in the shipped template so the installer can remove it | `native/systemd/catpuccin-stylus.service` |
| 3 | Drop the capability directives (measured redundant for a user service) | same template |
| 4 | Probe during install, render the unit accordingly, record set + reason | `native/go/internal/install/{install,layout}.go` |
| 5 | Report the in-force set | `native/go/cmd/catpuccin-stylus/doctor.go` |
| 6 | Probe the host manager in the launcher, assert the unit against the manager in the gate | `tools/native/verify-installed-systemd.mjs`, `tools/native/verify-installed.mjs` |
| 7 | Contract gate follows the template's new shape | `tools/native/verify-systemd.mjs` |
| 8 | Record the measurements and the conditional rule | `docs/native/security.md` §4, this directory |

## Acceptance criteria

* the unit starts under the manager that will run it, on the CI platform and locally;
* no capability directive is in the shipped template, and nothing else was removed;
* the file-system block is inside its markers and is written into the unit exactly when
  the probe measured both mounts;
* `install` reports the set it measured, the record keeps it, `doctor` prints it, and the
  gate fails if the unit and the manager disagree;
* the two gates that verify the chain (browser and native) are green in remote CI on the
  same commit.
