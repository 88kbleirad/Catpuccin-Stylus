# Catpuccin-Stylus — Project Instructions

Repository: https://github.com/88kbleirad/Catpuccin-Stylus

## Mission

Build a maintainable, configurable, multi-website UserCSS collection for the Stylus browser extension.

The project must provide:

- All four official Catppuccin flavors: Latte, Frappé, Macchiato and Mocha.
- Mocha as the default flavor.
- Square UI with zero border radius for supported interface components.
- Maple Mono NF CN as the preferred font.
- Automatic stylesheet application to supported websites.
- Centralized configuration through Stylus where technically supported.
- Preservation of native website functionality, layout and accessibility.

## Engineering principles

1. Evidence before implementation.
2. Never invent selectors, CSS tokens, test results or benchmark numbers.
3. Prefer native semantic design tokens over broad CSS overrides.
4. Preserve website layout, responsive behavior and interaction states.
5. Avoid unnecessary !important declarations and universal selectors.
6. Do not break SVG icons, icon fonts, emoji, images, videos or embedded content.
7. Separate shared design tokens from website-specific implementations.
8. Maintain a single source of truth for generated artifacts.
9. Treat the existing Stylus JSON backup as the migration baseline.
10. Do not silently remove existing functionality or website support.

## Evidence requirements

For every significant technical decision, document:

Claim → Evidence → Mechanism → Alternatives → Verification → Limitations.

Use official documentation, actual website CSS bundles, inspected DOM, computed styles and reproducible tests.

Distinguish verified behavior from hypotheses.

Do not claim authenticated website coverage without access to the authenticated DOM.

## Execution rules

- Work on one phase at a time.
- Inspect the repository before making changes.
- Do not implement later phases prematurely.
- Preserve unrelated files and user changes.
- Do not merge or release without explicit authorization.
- Record implementation decisions and unresolved issues.
- Never fabricate successful tests.

## Phase completion report

Every phase must report:

- Objectives and scope.
- Findings and supporting evidence.
- Files created or modified.
- Implementation decisions.
- Tests executed and actual results.
- Known limitations and blockers.
- Acceptance criteria status.
- Recommended next phase.

Report in Vietnamese. Use English for source code, identifiers and repository documentation.
