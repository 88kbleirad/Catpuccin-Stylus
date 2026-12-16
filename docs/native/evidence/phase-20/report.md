# Phase 20 — production coverage and installed runtime integration

Historical Phase 20 snapshot. The systemd and optional-permission gaps below are
superseded by [Phase 20.1 validation](../phase-20.1/report.md); its strict installed
gate no longer provides the foreground fallback described in this older report.

Production permission/routing implementation and reachable browser/lifecycle checks completed on Linux x86-64, 2026-12-16. Full installed systemd integration remains **BLOCKED** by the environment; this report does not claim an installed-unit PASS. Signing, publication, release artifacts, tags, push and merge remain deferred.

## Scope and checkpoint

Phase 19 was checkpointed separately as local commit `b64d287` in the preceding session after reproducing its doctor verdicts. Its limits remain in decision 0007. Phase 20 continues the user's production-coverage checkpoint rather than the older plan's distribution phase. Existing Stylus adapters, their classifications, generic domain guard and experimental distribution boundary remain the sources of policy.

| Acceptance criterion | Evidence and result |
| --- | --- |
| Production permission model | PASS: 23 HTTPS domain/subdomain patterns, 1 optional broad pattern; no `tabs` permission; 17 adapters, 27 dedicated domains and 2 configured generic domains; static coverage gate 138 assertions |
| Dedicated/generic/excluded/restricted routing | PASS: actual event-page handler with modeled browser APIs, 974 assertions over all four flavors, both experimental policies, adapter domains/subdomains, boundary hosts, protocol restrictions, exclusions, disabled covered domains and generic off |
| Eligible websites automatically themed | PASS on public GitHub, senglish.net and example.com: live CSS gate 105 assertions; adapter classification is 8 supported, 3 partial, 6 experimental, not 17 authenticated live-verified sites |
| Chrome and content, no reload/restart for switching | PASS: theme gate 15 painted surfaces, coverage gate 31 assertions across two windows/four flavors, document markers retained; chrome gates on Firefox 128/162 |
| Rapid switching and background recovery | PASS: 12-switch burst, one record per tab, at most 12 inserts per tab, adoption with zero insertions, one removal restores native paint; rapid gate 32 assertions |
| Generated stylesheet update | PASS: modify isolated generated generic CSS, clear background memory/reconnect host, observe new property, exclude, then native paint and empty marker; exact old bytes persisted in session storage |
| Daemon/host/profile recovery | PASS: profile gate 28 assertions, all four flavors in two profiles, closing/relaunching one profile, daemon restart with revision/generation and selected state preserved |
| Installed runtime lifecycle | Reachable PASS 33 assertions on both Firefox 128/162; full systemd chain BLOCKED, exit 2; see installed.md |
| No application stylesheet accumulation | PASS for tested switches/recovery/update paths: removing current sheet restores native paint and marker disappears; legacy orphan without removal bytes remains visible and blocks another insertion |
| Existing regression contracts | Native protocol PASS 146, host process PASS 71, focused config/chrome/host/install caller checks PASS; existing Stylus jobs retained in CI |

## Decisions: claim, evidence, mechanism, alternatives and limits

**Permission breadth.** The routing table and adapter metadata name the application surface; the 23-pattern minimum antichain covers its domains and their subdomains. `permissions.contains` is the authority at runtime and is invalidated when grants change. Experimental adapters default to deny in the daemon config, independently enforced in the extension. The status-page opt-in calls `permissions.request` directly from its click handler to retain the user gesture. Broad mandatory access and the information exposed by `tabs` were unnecessary alternatives. Static coverage and modeled routing pass; live website gates use actual Firefox grants. Optional permission prompting/revocation was not exercised through a real user confirmation UI. Generic application still requires a domain in `generic.json`; granting optional broad access alone does not broaden that list.

**CSS removal across updates.** Firefox removes inserted CSS by exact bytes. Reading only the regenerated file loses the old removal key after background memory loss. Current sheet bytes and identity are journaled before insertion in `storage.session`, keyed by tab id, with no URLs, titles or page content. Navigation, exclusion and closure discard the entry. Adoption refreshes the journal; a legacy sheet whose bytes cannot be recovered remains tracked with a visible reload request, and another sheet is refused. Reloading automatically would violate the live-switch contract; silently layering CSS would leak it. Both modeled orphan refusal and actual generated-file replacement/recovery/removal pass. A full extension disable/uninstall clears session storage and is outside the recovery guarantee; a legacy orphan may require the user's page reload. No automatic reload is issued.

**Runner isolation.** The old runner compiled only GitHub/senglish into tracked `native/generated`, deleting the remaining adapters. `build-css --all --data-dir DIR` now emits generated CSS and routing/generic metadata into the runner's data directory. The production build compiles all 17 adapters and the existing generic artifact for each flavor. The runner tracks its own browser, daemon and Xvfb for cleanup, including failed startup. This avoids serializing browser tests around a mutable repository output. Builds and live gates passed with isolated data directories.

**Readiness and compatibility.** Chrome measurements wait on Firefox delayed startup, fonts/layout and popup completion events. Minimum-version inspection found Firefox 128's older arrowpanel tokens and component-local panel radius; these are now squared at their actual declaration scope. The shared Marionette helper uses UTF-8 byte lengths, command ids and deadlines. The independent installed gate reuses it. See compatibility.md for inspected browser CSS, alternatives, raw measurements and limitations.

**Installer and malformed-message fixes.** Firefox persists managed preferences into `prefs.js`, so removing `user.js` alone failed to restore effective state. The installer now records/restores the saved value and original `user.js` while preserving unrelated edits. A host refusal written by the reader could deadlock behind an output lock while the same reader was needed for the extension ACK; refusals now travel through the ordered worker. The deterministic pipe regression exercises that ordering without retries. See installed.md for the exact scoped commands and compatibility of legacy records.

## Final live observations

Command after the last extension/runner edit:

```sh
FIREFOX=/var/tmp/catp16/firefox/firefox \
  NATIVE_EVIDENCE_DIR=/var/tmp/catp20-parent-evidence \
  node tools/native/verify-browser.mjs \
  native/poc/verify-css.mjs native/poc/verify-theme.mjs \
  native/poc/verify-rapid-switch.mjs native/poc/verify-coverage.mjs \
  tools/native/verify-profiles.mjs
```

Result: PASS, CSS 105 / theme 15 / rapid 32 / coverage 31 / profiles 28 assertions. Public GitHub rounded-element count was 205 → 0, document height 8431 → 8431 px. SVG fill, canvas pixel `[1,2,3,255]`, media geometry/font/filter, explicit emoji font, focused button and its 2px outline remained unchanged in the controlled live probe. Existing public GitHub media geometry/fonts/filters also matched before/after. These measurements are scoped to the inspected public page and controlled media probe, not every media state on every adapter.

The final combined run already held Latte at the start of the coverage measurement; its Latte observation includes a no-op selection. Each sample measures wall time around the command and the per-tab record reaching the desired flavor, including bridge/polling overhead. These four single observations are not a latency distribution.

| Flavor | Two-window content convergence |
| --- | --- |
| Latte (already selected) | 53 ms |
| Frappé | 1023 ms |
| Macchiato | 299 ms |
| Mocha | 244 ms |

| Process | RSS | Threads | Open descriptors |
| --- | --- | --- | --- |
| Daemon | 8040 KiB | 8 | 7 |
| Native host | 13868 KiB | 11 | 8 |

These are one `/proc` snapshot after the coverage scenario, not a resource growth/soak benchmark. Browser-wide RSS and CPU were not measured. Repeated removal and child/bridge cleanup establish the tested resource lifecycle; they do not establish absence of every possible leak.

Firefox 128.0 ESR chrome PASS 124 assertions; Firefox 162.0 chrome PASS 125 assertions. Both actually rendered `Maple Mono NF CN Regular` on the real tab label via `InspectorUtils.getUsedFontFaces`, after the repository font installer verified the official archive SHA/license in an isolated font environment. See [compatibility.md](compatibility.md) for chrome convergence and geometry evidence.

## CI and reproducibility

`npm run native:browser` starts a private runner and invokes the live gates, preserving per-gate logs only when `NATIVE_EVIDENCE_DIR` is set. Individual gate paths can be supplied for scoped verification. `native:coverage`, `native:routing`, `native:build` and `native:installed` are separate entrypoints. The CI native job installs dependencies/fonts, builds native CSS, checks protocol/installer contracts and runs installed/browser gates. Installed exit 2 produces an explicit BLOCKED warning and `installed.json`, then independent browser gates proceed; exit 1 fails the job. Existing Stylus static and browser jobs remain present. Workflow syntax was checked with actionlint v1.7.7; remote CI execution was not requested or observed.

Final local verification also ran `node tools/native/verify-routing.mjs`, `node tools/native/verify-coverage.mjs`, `node tools/native/verify-protocol.mjs`, `go -C native/go test ./internal/config` and `bash -n native/poc/run-firefox-go.sh`: all PASS. Focused installer/chrome/host checks and real installed lifecycle runs are recorded separately in installed.md; no whole suite was substituted for these scoped checks.

Repository checks after documentation integration: `npm run lint` PASS (51 scripts,
133 JSON documents, 17 adapter metadata records and 190 links); `npm run check` PASS
(all 17 adapters); `npm run verify:evidence-privacy` PASS (117 existing screenshots,
3 QR symbols inspected, none carrying credentials). Direct `node --check` calls for
the extension background/status, native compiler and new browser/coverage runners also PASS.

Raw public-page logs from this run are in `/var/tmp/catp20-parent-evidence`; portable selected results are recorded here. Those temporary logs are not shipped as release artifacts. The chrome/installed evidence files retain their exact reproduction commands. Evidence captures use only public sites, synthetic preferences, temporary profiles and application-owned process state. No authenticated pages, user browsing history or real-user configuration were collected.

## Remaining limitations and next checkpoint

The private systemd manager cannot create its session cgroup `init.scope` (EACCES), including the namespace probe. Full installer → manager-owned socket → installed daemon → installed host → Firefox → chrome/content is therefore **BLOCKED**, while the same installed components with a foreground daemon are independently verified. Re-run `native:installed` on a host with a writable delegated cgroup; only exit 0 closes that infrastructure gate.

Authenticated site surfaces, Snap/Flatpak profile relocation, optional permission user confirmation, every redirect/network error ordering and broad resource soak remain unverified. `view-source:` was opened and skipped live; Firefox refused extension-initiated opening of the tested privileged about/file/data/chrome URLs, so those refusals are distinguished from rendered-page measurements. Modeled routing covers all listed protocols and domain boundaries. The next phase is acceptance of this evidence plus the blocked installed-unit run in a suitable environment; signing/distribution remains deferred.
