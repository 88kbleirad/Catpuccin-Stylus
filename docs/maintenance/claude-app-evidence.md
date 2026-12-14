# Claude: what a maintainer **with** an account must capture

The `claude.ai` adapter (`src/sites/claude.ai/`, one style for `claude.ai` and
`claude.com`) ships **`experimental`** and stays there until the evidence described
on this page exists. That evidence can only come from someone who can sign in to
the Claude app: the app's conversation surface is behind an account, so no
account-free run of this repository's tooling can look at it.

This page is that procedure. Nothing here was produced from an account. The
numbers in the first section are what an account-free environment can see today,
and they are the reason the adapter cannot be promoted without section 2.

## What is reachable without an account (measured 2026-12-13)

The commands, all throwaway scripts under `/tmp` (the JSON they wrote is committed):

```sh
node /tmp/http-probe.mjs claude.ai https://claude.ai/ https://claude.com/   # -> docs/evidence/claude.ai/http-probe.json
node /tmp/collect.mjs claude.ai https://claude.ai/                          # -> docs/evidence/claude.ai/access.json
node /tmp/collect.mjs claude.com https://claude.com/                        # -> docs/evidence/claude.ai/access-claude.com.json
node /tmp/live-probe.mjs claude.ai https://claude.ai/ --css /tmp/base/61.css    # -> docs/evidence/claude.ai/live-probe.json
node /tmp/live-probe.mjs claude.com https://claude.com/ --css /tmp/base/61.css  # -> docs/evidence/claude.ai/live-probe-claude.com.json
```

The baseline the live probes measure against is the id-61 style of the Stylus
backup, extracted with

```sh
jq -r '.[]|select(.id==61)|.sections[].code' stylus-2026-12-11-12-58.json > /tmp/base/61.css
```

(45,131 bytes; today's extraction is byte-identical to the file the probes used).
Both probes drive Chromium over CDP with the desktop user agent
`Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36`.

### `curl` sees a challenge on the app origin and a marketing page on the other

`node /tmp/http-probe.mjs` records the whole chain per hop, with the raw headers:

| requested | final URL | status | redirects | `cf-mitigated` | `server` | `content-type` | `location` | `set-cookie` | body | `<title>` |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `https://claude.ai/` | `https://claude.ai/` | 403 | 0 | `challenge` | `cloudflare` | `text/html; charset=UTF-8` | absent | 1 (`__cf_bm`) | 5,050 B | `Just a moment...` |
| `https://claude.com/` | `https://claude.com/` | 200 | 0 | absent | `cloudflare` | `text/html; charset=utf-8` | absent | 1 (`__cf_bm`) | 511,205 B | `Claude by Anthropic | The AI for problem solvers` |

No challenge was solved to produce those rows. `cf-mitigated: challenge` means
Cloudflare answered the request itself and the document is the interstitial, not
Claude; the body carries the `challenge-platform` / `turnstile` markers
(`https://claude.ai/` → `docs/evidence/claude.ai/http-probe.json`).

### A browser gets past the interstitial, but lands on the sign-in shell

`/tmp/collect.mjs` navigates with Chromium and classifies what it finds:

| | `claude.ai` | `claude.com` |
| --- | --- | --- |
| blocking class | `auth-redirect` | `rendered` |
| landed on | `https://claude.ai/login` | `https://claude.com/` |
| `<title>` | `Sign in or create an account \| Claude.ai` | `Claude by Anthropic \| The AI for problem solvers` |
| elements / visible / inputs / rounded | 1,415 / 550 / 5 / 327 | 1,306 / 1,011 / 1 / 121 |
| stylesheets in `document.styleSheets` | 8 (7 readable, 1,008 rules; `https://accounts.google.com/gsi/style` throws `SecurityError`) | 7 (3,557 rules, all `/_next/static/chunks/*.css`) |
| adopted stylesheets | 0 | 0 |
| document responses | 5 × 200 (the login page + four `newassets.hcaptcha.com` captcha frames) | 1 × 200 |

So `claude.ai` is *not* unreachable: the interstitial lets the browser through and
the site answers with its **sign-in page**. What stays out of reach is the
application — conversations, projects, artifacts, settings — which is the surface
`src/sites/claude.ai/style.less` themes.

The sign-in shell is not the app either, but it shares the app's design-system
vocabulary: it renders `.cds-root` with `data-theme="claude"`, `cds-button` /
`cds-field` / `cds-text-input` custom elements, `data-testid` hooks
(`consent-accept`, `login-with-google`, `email`, `continue`, …) and 45 of the
748 custom-property names the baseline declares (`--cds-surface-1`,
`--cds-gray-100`, `--cds-text-primary`, `--radius`, …). Every selector that names
the chat surface — `.cds-root[data-mode="light"]`, `aside`, `nav[aria-label]`,
`pre` / `pre code`, `.hljs-*` — matches nothing there.

### What the baseline gets out of the two surfaces (same day)

| probe | tokens | selector parts |
| --- | --- | --- |
| `claude.ai/login` | 748 declared + 22 read names → **45** resolve to a value on the live page, **703** do not | 137 → **15** match, 78 match nothing, 0 unsupported |
| `claude.com/` | 748 + 22 → **0** resolve, **748** do not | 137 → **14** match, 79 match nothing |

The 15 parts that match on `/login` are structural (`:root`, `html`, `body`,
`.cds-root`, `[data-theme="claude"]`, `input`, `textarea`, `a`, `*`, …); none of
them is a chat component. The 14 that match on `claude.com` are the same generic
kind (`:root`, `html`, `body`, `aside`, `nav[aria-label]`, `textarea`, `hr`,
`[role="menu"]`, `a`, `*`, …).

## 1. What to capture in the app

Sign in, then open each surface the adapter touches and capture it three ways.
Record the surface list in the decision record; a chat surface captured alone
cannot show that the sidebar or the settings dialog is themed.

1. **Full-page screenshot.** DevTools → `⌘/Ctrl + Shift + P` → *Capture full size
   screenshot* (not a viewport shot: the sidebar collapses and the composer moves
   between widths). Save it as `docs/evidence/claude.ai/app-<YYYY-MM-DD>-<surface>.png`.
   Use a scratch conversation with no private content, or redact it before
   saving — a screenshot is evidence of layout and colour, never of prompt text.
2. **Sanitized DOM.** DevTools → Elements → right-click the component (or
   `<html>` for a whole-page problem) → *Copy* → *Copy outerHTML*, paste into
   `claude-chat.html`, then

   ```sh
   npm run sanitize-dom -- claude-chat.html --text redact
   ```

   Attach `claude-chat.html.sanitized.html` and keep it as
   `docs/evidence/claude.ai/dom/<YYYY-MM-DD>-<component>.html`. The rules and the
   manual review that must happen before attaching are in
   [dom-evidence.md](dom-evidence.md).
3. **Computed styles of the named components.** For each component you captured,
   record its selector *as the DOM shows it* (never a guess) and its computed
   `color`, `background-color`, `border-radius` and `font-family`. The snippet in
   section 2 produces this for the components it recognises; for a component it
   does not, paste the same `getComputedStyle` values by hand and name the
   selector you read from the DOM.

## 2. The console snippet

Paste this into the DevTools console of the **signed-in** tab. It is
self-contained: no imports, no Node APIs, one expression, safe to run twice.

It reads `document.styleSheets`, `document.adoptedStyleSheets` and every shadow
root, and logs (and copies) one JSON object with

* every custom property the page's own stylesheets **declare**, with the declaring
  selector, value and `!important` (up to 25 declarations per name) —
  `customProperties`;
* every `@property` registration, with its raw `@property` text —
  `registeredProperties` (`@property` registers a name and an initial value; it
  is not a declaration, and it makes `getPropertyValue` answer even when no
  stylesheet sets the name);
* each of those names' computed value on `<html>` and on `<body>` —
  `rootAndBodyValues` (this is what the adapter's `var(--…)` reads actually
  resolve to);
* every visible element carrying a `data-testid`, `id`, `role` or `aria-label`,
  with those attributes and its class list — `hooks`;
* each visible component's computed `color`, `background-color`,
  `border-radius` and `font-family` — `components`. A "component" here is an
  element matching `button, input, textarea, select, a, h1, h2, h3, h4, pre, code,
  [role], [data-testid]`, plus every custom element (a tag whose name contains
  `-`, e.g. `cds-button`); extend that selector if a surface you captured is
  missing from the output;
* the stylesheet inventory: each sheet's `where` (document, adopted, or the shadow
  host it came from), `href` and `document.styleSheets` rule count, plus the
  `SecurityError` a cross-origin sheet throws.

```js
(() => {
  const out = {
    url: location.href,
    title: document.title,
    capturedAt: new Date().toISOString(),
    userAgent: navigator.userAgent,
    stylesheets: [],
    customProperties: [],
    registeredProperties: [],
    rootAndBodyValues: {},
    hooks: [],
    components: [],
  };

  const seen = new Set();
  const tokens = new Map();
  const readSheet = (sheet, where) => {
    if (!sheet || seen.has(sheet)) return;
    seen.add(sheet);
    const entry = { where, href: sheet.href || null, rules: 0, error: null };
    let rules;
    try {
      rules = [...sheet.cssRules];
    } catch (error) {
      entry.error = error.name;
      out.stylesheets.push(entry);
      return;
    }
    entry.rules = rules.length;
    // In today's CSSOM a style rule also carries a (usually empty) cssRules list
    // for nested rules, so read the rule's own declarations *and* recurse — and
    // read the nested declarations rather than skipping the rule.
    const walk = (list) => {
      for (const rule of list) {
        const style = rule.style;
        if (style) {
          for (let i = 0; i < style.length; i += 1) {
            const name = style.item(i);
            if (!name.startsWith("--")) continue;
            const selector = rule.selectorText || (rule.parentRule && rule.parentRule.selectorText) || "@rule";
            const important = style.getPropertyPriority(name) ? " !important" : "";
            const text = `${selector} { ${name}: ${style.getPropertyValue(name).trim()}${important} }`;
            if (!tokens.has(name)) tokens.set(name, []);
            const declarations = tokens.get(name);
            if (declarations.length < 25 && !declarations.includes(text)) declarations.push(text);
          }
        } else if (typeof rule.name === "string" && String(rule.cssText).startsWith("@property")) {
          out.registeredProperties.push({ where, name: rule.name, text: String(rule.cssText).slice(0, 240) });
        }
        if (rule.cssRules && rule.cssRules.length) walk([...rule.cssRules]);
      }
    };
    walk(rules);
    out.stylesheets.push(entry);
  };
  const readRoot = (root, where) => {
    for (const sheet of root.styleSheets || []) readSheet(sheet, where);
    for (const sheet of root.adoptedStyleSheets || []) readSheet(sheet, `${where} (adoptedStyleSheets)`);
    for (const el of root.querySelectorAll("*")) {
      if (el.shadowRoot) readRoot(el.shadowRoot, `${where} > ${el.tagName.toLowerCase()}`);
    }
  };
  readRoot(document, "document");

  out.customProperties = [...tokens].map(([name, declarations]) => ({ name, declarations }));
  const names = [...new Set([...tokens.keys(), ...out.registeredProperties.map((p) => p.name)])].sort();
  const rootStyle = getComputedStyle(document.documentElement);
  const bodyStyle = document.body ? getComputedStyle(document.body) : null;
  for (const name of names) {
    const onRoot = rootStyle.getPropertyValue(name).trim();
    const onBody = bodyStyle ? bodyStyle.getPropertyValue(name).trim() : "";
    if (onRoot || onBody) out.rootAndBodyValues[name] = { root: onRoot, body: onBody };
  }

  const isVisible = (el) => {
    const box = el.getBoundingClientRect();
    if (box.width <= 0 || box.height <= 0) return false;
    const style = getComputedStyle(el);
    return style.visibility !== "hidden" && style.display !== "none";
  };
  const describe = (el) => {
    const style = getComputedStyle(el);
    return {
      tag: el.tagName.toLowerCase(),
      id: el.id || null,
      dataTestid: el.getAttribute("data-testid"),
      role: el.getAttribute("role"),
      ariaLabel: el.getAttribute("aria-label"),
      classes: String(el.className || "").slice(0, 200),
      computed: {
        color: style.color,
        backgroundColor: style.backgroundColor,
        borderRadius: style.borderRadius,
        fontFamily: style.fontFamily,
      },
    };
  };
  const LIMIT = 500;
  const hooks = [...document.querySelectorAll("[data-testid], [id], [role], [aria-label]")].filter(isVisible);
  out.hooks = hooks.slice(0, LIMIT).map(describe);
  out.hooksTruncated = hooks.length > LIMIT;
  out.visibleHookElements = hooks.length;

  const componentSelector = "button, input, textarea, select, a, h1, h2, h3, h4, pre, code, [role], [data-testid]";
  const components = [...document.querySelectorAll(componentSelector)].filter(isVisible);
  const described = new Set(components);
  for (const el of document.querySelectorAll("*")) {
    if (el.tagName.includes("-") && !described.has(el) && isVisible(el)) {
      components.push(el);
      described.add(el);
    }
  }
  out.components = components.slice(0, LIMIT).map(describe);
  out.componentsTruncated = components.length > LIMIT;
  out.visibleComponentElements = components.length;

  const json = JSON.stringify(out, null, 2);
  console.log(json);
  try {
    copy(json);
    console.log("(the JSON above was also copied to the clipboard)");
  } catch (error) {
    console.log("(clipboard helper unavailable — select the JSON above and copy it by hand)");
  }
  return out;
})();
```

`hooksTruncated` / `componentsTruncated` tell you the caps were hit; narrow the
surface (a component subtree in `$0`, or a smaller window) and run it again if
they are `true`.

**Verified today.** The snippet above was run as a single script source paste
(`node /tmp/snippet-run.mjs <url> /tmp/claude-app-snippet.js`) and passes
`node --check`:

| run | sheets / rules | declared custom properties | `@property` | names resolving on `<html>`/`<body>` | visible hook elements | visible components |
| --- | --- | --- | --- | --- | --- | --- |
| `https://claude.ai/` → `/login` | 8 / 1,008 | 527 | 59 | 431 | 66 | 168 |
| `https://claude.com/` | 7 / 3,557 | 318 | 0 | 207 | 33 | 162 |

The `claude.ai` row is reproducible across runs (three runs on 2026-12-13 gave
the same 1,008 / 527 / 59 / 431 / 66 / 168). Its `document.styleSheets` count of 8
matches `docs/evidence/claude.ai/access.json`, but that file's
`declaredCustomProperties` says 8, not 527: `/tmp/collect.mjs` walks rules with
`if (rule.cssRules) { …; continue; }`, and in this Chromium a plain style rule
exposes an empty `cssRules` list (measured: `constructor.name: "CSSStyleRule"`,
`typeof rule.cssRules: "object"`, `rule.cssRules.length: 0`), so the collector
reads only inline `style="--…"` attributes. Use the snippet, not that field, for
token counts.

The adopted-stylesheet path was exercised too (`node /tmp/adopted-check.mjs`):
after `document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet]` with
`:root { --probe-adopted-token: 42 }`, the output carries
`{ "where": "document (adoptedStyleSheets)", "rules": 1 }` and
`customProperties: [{ "name": "--probe-adopted-token", "declarations": [":root { --probe-adopted-token: 42 }"] }]`.

## 3. Where the evidence goes, and the rule for promotion

* The JSON goes to `docs/evidence/claude.ai/app-evidence.json` — one file, from
  one signed-in run of section 2 on the conversation surface. Extra surfaces get
  `docs/evidence/claude.ai/app-evidence-<surface>.json` beside it, and the same
  decision record cites them.
* The screenshots and the sanitized DOM go next to it (`app-<date>-<surface>.png`,
  `dom/<date>-<component>.html`).
* **The adapter may only be promoted from `experimental` when
  `docs/evidence/claude.ai/app-evidence.json` exists and a decision record under
  `docs/design/decisions/` cites it in its `## Evidence` section** (see
  [../design/decisions/README.md](../design/decisions/README.md) and the existing
  [../design/decisions/0015-claude.md](../design/decisions/0015-claude.md)).
  The same change updates the row in
  [compatibility.md](compatibility.md). A `status` field edit alone is not a
  promotion: the record has to state what the file shows, and the adapter's token
  reads have to be checked against `rootAndBodyValues` /
  `customProperties[].declarations` — a name the file shows with an empty value is
  a dead declaration and has to be fixed or dropped first.
* Until then the adapter keeps `experimental` and its `statusNote`.

## 4. `claude.com` marketing HTML is never evidence of app compatibility

The adapter matches two domains, so it is tempting to tune it against
`claude.com`, which renders without an account. That page is not the application
and cannot stand in for it. Measured `2026-12-13`:

* `claude.com`'s stylesheets declare **0 of the baseline's 748 custom-property
  names**. Not one: the marketing bundle carries no `--cds-*` name at all, and its
  318 own properties (`--color-gray-000`, …) are a different vocabulary. The
  baseline's rule set, injected there, reads 748 empty tokens — every declaration
  is inert, so a screenshot would show Catppuccin applied to *nothing* while
  looking, at a glance, like a themed page.
* **14 of the baseline's 137 selector parts match** `claude.com` (`:root`, `html`,
  `body`, `aside`, `textarea`, `[role="menu"]`, `a`, `hr`, `*` and its
  pseudo-elements). The same 137 parts are what the port's rules are written
  against, and every chat-specific part — `.cds-root[data-mode]`, `nav[aria-label]`,
  `pre code`, `.hljs-*` — matches nothing there.
* The opposite run makes the point: on `claude.ai/login`, the sign-in shell —
  same origin, same design system — declares **45** of those 748 names, and 15 of
  the 137 parts match. Same adapter, same day, two surfaces, 0 versus 45.

So a `claude.com` capture may be cited for what it is — the marketing page — and
never as evidence that the app is themed correctly. Only the file from section 2,
taken inside the signed-in app, is that evidence.

## 5. Limitations

* No account here: `/new`, conversations, projects, artifacts, settings and the
  desktop-app shell were not reachable, so their DOM, their theme attributes
  (`data-mode` / `data-color-mode`), their computed styles and their screenshot
  are all missing.
* `curl` gets `403 cf-mitigated: challenge` on `claude.ai` while the browser gets
  past it and lands on `/login`; a plain HTTP client therefore cannot even read
  the sign-in HTML, and whether the challenge reappears for a signed-in request
  from another client is unknown.
* The sign-in shell varies between loads: 1,415 elements in most runs, 989 in one,
  and a load occasionally evaluates before the
  client-side redirect to `/login` (232 rules, 0 tokens), which is why the snippet
  table above cites a run that reached `/login`. `@property` registrations varied
  between 35 and 59 across runs. Record the numbers from **your** run, not these.
* The `@property` registrations seen on `/login` (59) are mostly Tailwind
  internals (`--tw-*`); they are registered, not declared, so they are not on their
  own evidence that a component uses a token.
* `/tmp/http-probe.mjs` did not record the `HTTP/2 103` Early Hints hop that one
  manual run of `curl -D -` showed on both domains (`link:` preconnect/preload);
  Early Hints is opportunistic and the machine-readable dump only carries the
  final hop's headers.
