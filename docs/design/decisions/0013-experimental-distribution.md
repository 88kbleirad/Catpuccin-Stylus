# 0013 — the experimental distribution (phase 9.4)

Status: accepted (phase 9.4). Applies to every adapter whose `meta.status` is
`experimental`.

## Claim

Implementation coverage and verification coverage are different things, and the
distribution must not let one pass for the other. An adapter whose selectors were
never measured live is still useful — it is a complete transcription of a baseline
style with a fixture and a mapping report — but it must not reach an installer
through the artifact that represents the collection as measured. So `experimental`
is a **distribution boundary**, not only a label: the build routes the per-site
artifact out of `dist/`, the unified style and the Stylus backup are derived per
set, every artifact polls the path of **its own** set (a stable style updates from
`dist/`, an experimental one from `experimental/`), and two gates refuse a set that
contains a style of the other one.

## Evidence

* Thirteen adapter directories; two declare `experimental` —
  `chatgpt.com` (decision 0014) and `claude.ai` (decision 0015) — and eleven
  declare `supported` or `partial`. A `partial` adapter stays in the release set
  on purpose: its token layer was measured live, and the gap is behind a sign-in
  wall (decisions 0016, 0017), not in the unmeasured selectors.
* Before the split, `dist/catppuccin.user.css` carried every adapter; after it, the
  stable artifact carries one `@-moz-document` block per *stable* adapter and the
  experimental one carries the rest. `npm run check` asserts the block count and
  that the stable file never mentions an experimental slug.
* `experimental/` is listed in `.gitignore`: the set is generated on demand
  (`npm run build`), while `dist/` is committed because the install URLs point at
  its raw files (docs/distribution.md). There is no published experimental URL,
  which is exactly the point — a tester builds it and installs the file.
* The four-state vocabulary already existed (`docs/maintenance/compatibility.md`);
  what phase 9.4 adds is that `experimental` now decides *where the artifact is
  written*, not just what the table says.

## Mechanism

* `build/build.mjs` — `dirFor(meta, outDir)`: with the default `outDir` (i.e. the
  real build), a `status: "experimental"` adapter's per-site artifact is written
  to `experimental/` instead of `dist/`; every other state stays in `dist/`.
  A scoped build (`--only`, or a tool passing its own `outDir`) keeps the whole set
  in one directory, so the gates can still test every adapter.
* The same build removes the artifact from the *other* directory when an adapter
  changes state, and prunes both directories down to the current adapter set — a
  promoted or deleted adapter cannot leave a stale style behind.
* `build/distribution.mjs` builds the unified UserCSS and the Stylus backup twice,
  once per set, selecting `site.meta.status === "experimental"`; the experimental
  files are named `catppuccin-experimental.user.css` plus the same
  `stylus-backup.json` and `SHA256SUMS` names inside `experimental/`. With no
  experimental adapter it publishes nothing and removes the three files.
* `build/build.mjs` stamps one raw root per set (`RAW_URL` = `…/main/dist`,
  `RAW_EXPERIMENTAL_URL` = `…/main/experimental`) into `@updateURL`/`@downloadURL`
  from the adapter's state, and `build/distribution.mjs` does the same for each
  unified style — so an installed experimental style can never be updated from the
  release path (phase 9.5 closed the mismatch where every artifact carried the
  `dist/` path).
* `build/check.mjs` holds each directory to exactly its own set
  (`dist/` = the non-experimental adapters, `experimental/` = the experimental
  ones), requires each artifact's metadata to name its own channel, validates
  *both* unified artifacts (block count, switch namespacing, no slug of the other
  set, four-flavor compile), and requires the experimental channel's three files
  to exist whenever it has an adapter.
* `tools/release-check.mjs` fails when `dist/<slug>.user.less` ships an
  experimental adapter, or when an `experimental/<file>` ships a non-experimental
  one.

## Alternatives considered

* **One artifact with a switch per experimental adapter.** Rejected: the switch
  would toggle a *claim*, not the code — the unmeasured selectors would still be
  installed and still win the cascade. A tester could not tell which rules were
  measured.
* **Ship experimental adapters in `dist/` and mark them in the description.**
  Rejected for the same reason, and it would make `verify:install`'s acceptance
  evidence (which installs the unified artifact) cover styles nobody measured.
* **Commit `experimental/` like `dist/`.** Rejected: it is a derived artifact of
  `src/` and would double every generated file in review; a release keeps the
  measured set only.
* **A per-page flag instead of a per-adapter state.** Rejected as premature: no
  adapter in the collection has measured and unmeasured *pages of the same token
  layer* today; `partial` names the gap in the `statusNote` instead.

## Verification

* `npm run check` — set membership of both directories, the unified artifacts'
  block counts, the switch namespacing, the four-flavor compile matrix, and a
  byte-identical rebuild. Green with two experimental adapters, eleven stable.
* `npm run build` — the build prints each artifact with its set
  (`dist/…` vs `experimental/…`), then the two unified artifacts and backups with
  their website counts.
* `npm run release:check` — the state/artifact cross-check, the per-channel
  `@updateURL`/`@downloadURL` assertion over every style of both sets, and the
  three acceptance reports (`url`, `backup`, `experimental`).
* `npm run verify:install --experimental` — the experimental channel end to end:
  Stylus installs `experimental/catppuccin-experimental.user.css` from its own
  path, the installed style's update URL is the experimental one, the file carries
  one `@-moz-document` per experimental adapter and no stable slug, the update
  offer/apply cycle runs against a served copy of the experimental artifact, the
  flavor switch reaches a page an experimental adapter scopes to (asserted as
  "latte changed what mocha painted", because no experimental port was measured
  there), and the style survives a browser restart. Evidence:
  `docs/evidence/install/experimental-report.json`.
* The experimental adapters still pass their own gates: `npm run check --only
  <slug>`, `npm run test:adapter -- <slug>` (50 fixture checks for chatgpt.com,
  82 for claude.ai).

## Limitations

* `experimental/` is gitignored, so the `…/main/experimental/…` path an
  experimental artifact names resolves only once a release publishes that
  directory. The metadata is correct either way (the gate serves the directory at
  that path, which is what proves the channel), and publishing it is a release
  decision, not a build change.
* The experimental channel's *site* assertions are deliberately weaker than the
  release channel's: the gate proves that the installed style applies and that the
  square engine reaches a page an experimental adapter scopes to, not that the page
  wears a measured theme — no experimental adapter claims that.
* The boundary is judged by `status`, so promoting an adapter changes the
  distribution silently: the diff is the artifact moving between directories, and
  the CHANGELOG entry is the only human-readable trace.