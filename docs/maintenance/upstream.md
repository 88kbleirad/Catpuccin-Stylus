# Upstream change detection

A UserCSS port names selectors and custom properties that belong to somebody
else's website. When that website is redeployed, the port can go stale without
anything in this repository changing. Two tools and one scheduled workflow make
that visible:

```sh
npm run upstream:snapshot   # fetch the live pages + stylesheets, record hashes,
                            # selectors, custom properties and HTML markers
npm run upstream:audit      # compare every adapter with the committed snapshot
npm run upstream:audit -- --fail   # the same, exit 1 on an obsolete token
```

Evidence: `docs/evidence/upstream/<slug>/{snapshot.json,inventory.json}` and the
report `docs/evidence/upstream/report.md`. Snapshot and inventory carry no
timestamp, so a re-run over an unchanged site is byte-identical and the workflow
can use `git status` to detect a real change. `.github/workflows/upstream.yml`
runs the pair every Monday, uploads the evidence, and opens (or comments on) one
issue labelled `upstream-change` when the fingerprints moved.

## What is compared

| finding | strength | what it means |
| --- | --- | --- |
| a custom property an adapter **reads** (`var(--token)`) that the snapshot's stylesheets no longer declare | **hard** — `--fail` exits 1 | the site renamed or dropped a token; the rule that reads it now resolves to nothing |
| a class, id or `data-*` marker an adapter names that appears in neither the fetched HTML nor the site's selectors | soft — reported in `report.md` | either the component is gone, or it only exists on another page family or behind JavaScript |
| the page served no stylesheet at all | recorded as `client-rendered shell` | the fetched HTML is a shell; the real DOM is measured by `npm run verify:live:rendered` (tiktok.com, x.com) |
| the site cannot be reached | recorded as `unreachable` with the HTTP status | nothing is compared; reddit.com answers 403 to this runner too (R-11) |

The audit deliberately does **not** claim more: a token the adapter *declares* is
often its own addition (a property a shadow root has to read), and a missing class
is not proof that a component is gone. `--fail` is therefore limited to tokens an
adapter reads.

## Acting on a finding

1. Read `docs/evidence/upstream/report.md`; the tables name the adapter and the
   token or marker.
2. Open the live page (or the relevant `verify:live*` run in
   `docs/evidence/<slug>/`) and confirm the component still exists.
3. Update the adapter, then run the adapter's own gate and the collection gates:

   ```sh
   npm run test:adapter -- <slug>
   npm run build && npm run check
   npm run verify:live -- <slug> <url> --flavor mocha,latte   # or verify:live:rendered
   ```

4. If the change is behaviour a user would notice, add a `### Changed` entry to
   `CHANGELOG.md`. A website that is gone for good is a **major** change
   (`docs/distribution.md` §5).

## Why a selector audit is not a test

The snapshot is one fetch of one URL per site: it cannot see a page rendered on
the client, a route behind a login, or a component that appears after an
interaction. That is why the audit is a maintenance signal and the gates
(`test:adapter`, `verify:live`, `verify:live:rendered`, `verify:install`) remain
the proof. The first run of this audit on 2026-12-11 flagged two dead classes in
the newest adapter (`.storylink`, `.navs` — removed) and one expected soft finding
(`.commtext`, a comment-page class absent from the front page), which is the kind
of drift it exists to catch.