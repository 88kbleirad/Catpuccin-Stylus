# Reporting a bug on an authenticated page

Most of what a theme gets wrong happens where this project cannot look: a page
behind a login. The maintainer cannot reach your inbox, your moderation queue or
your course dashboard, so a report is only actionable when it carries **the DOM of
the component that looks wrong** — sanitized.

## 1. Capture it

1. Open the page with the theme installed and the wrong component visible.
2. DevTools → **Elements**.
3. Right-click the component (or `<html>` for a whole-page problem) → **Copy** →
   **Copy outerHTML**. A component is usually enough: it is smaller, it is easier
   to read, and it carries less of your data than the whole page.
4. Paste it into a file, e.g. `profile-card.html`.

## 2. Sanitize it

```sh
npm run sanitize-dom -- profile-card.html                # keeps the text
npm run sanitize-dom -- profile-card.html --text preview  # collapses + truncates text
npm run sanitize-dom -- profile-card.html --text redact   # structure and colours only
```

That writes `profile-card.html.sanitized.html` (attach this one) and
`profile-card.html.sanitized.json` (the summary of what was removed). It removes
`<script>`, `<style>`, `<link>`, `<iframe>`, `<noscript>`, `<meta>` and comments,
strips every `on*` handler, redacts form values, replaces media URLs with
`about:blank`, and strips query strings and fragments from links.

**Private identifiers** (phase-9 review):

* an attribute whose *name* says what it holds (`data-user-id`, `data-session-token`,
  `data-email`, `data-account`, … `secret`, `password`, `ssn`, `address`) loses its
  value entirely — `data-user-id="[redacted]"` — while the name stays, because the
  name is what a selector matches;
* an identifier-shaped attribute (`id`, `for`, `href`, `src`, `action`, any
  `data-*`) keeps its shape and loses long digit runs: `id="post-99881"` becomes
  `id="post-[digits]"`, `/user/1234567` becomes `/user/[digits]`;
* inside text: e-mail addresses, URLs, `@mentions` and runs of seven or more digits
  are always redacted; `--text` decides the rest — `keep` (default) leaves the
  remaining text, `preview` collapses whitespace and truncates each text node to 200
  characters, `redact` replaces text nodes with `[text]` (use it when the bug is
  about structure and colour, which is most of them).

What it keeps is what selects the bug: element structure, `class`, `data-*` names,
inline `style`, and the text per `--text`.

It is a regex-based tool, **not** a security boundary: read the output before you
post it, and never render it anywhere.

## 3. Check it by eye

Before attaching, look for anything you would not want in a public issue:

* your name, handle or avatar URL — the tool does not know what is personal (text
  nodes keep their words unless you pass `--text preview` or `--text redact`);
* any private text (a message, an order, a medical or legal detail);
* a link that identifies you (a profile URL, a tracking parameter);
* anything that looks like a key, token or session id.

Delete those lines. A report with a slightly smaller snippet is better than one
with your data in it.

## 4. Attach it

* to the [broken theme issue](https://github.com/88kbleirad/Catpuccin-Stylus/issues/new?template=broken-theme.yml)
  as a file attachment, or pasted into the **Sanitized DOM snippet** field;
* or, if you are sending a pull request, as
  `docs/evidence/<slug>/dom/<YYYY-MM-DD>.html` — the same place the live gates
  keep their evidence.

## 5. What we never ask for

* credentials, cookies, `localStorage`/`sessionStorage` dumps, or a HAR file;
* a screenshot of a page containing private content — a component snapshot is
  enough;
* access to your account.

If a report needs something the sanitized DOM cannot show (a computed style, a
specific zoom level, a browser-only difference), the maintainer will ask for that
one value: e.g. what the Configure dialog's values are, or the output of a single
`getComputedStyle` in DevTools. Those carry no personal data.

## 6. What happens next

The maintainer reproduces against the snippet (or against the site's public page if
it is reachable), fixes the adapter, and the fix ships in a patch release unless
the report changes what a website's compatibility state claims — see
[compatibility.md](compatibility.md) and
[upstream.md](upstream.md) for the rest of the maintenance workflow.

For a site whose own login stands between this collection and the surface it
themes, the per-site list of what a maintainer **with** an account has to capture
is in [claude-app-evidence.md](claude-app-evidence.md) (Claude today).
