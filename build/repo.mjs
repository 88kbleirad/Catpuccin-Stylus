// The repository's own identity, in one place.
//
// Every generated artifact's metadata (namespace, homepageURL, supportURL,
// updateURL, downloadURL), every install URL in the documentation, the issue
// templates and the tool user agents derive from these constants.
//
// `npm run verify:repo-identity` checks them against an authority *outside* this
// file — the git remote, or `GITHUB_REPOSITORY` in CI — and scans the tracked
// sources, documentation and generated artifacts for any other repository name
// spelled next to the same host. A typo here therefore cannot ship: comparing
// these constants with each other would not catch one
// (docs/design/decisions/0021-repository-identity.md).
//
// Keep the Catppuccin product name spelled the Catppuccin way in theme names and
// descriptions; the repository name is its own string and is not a brand claim.

export const REPO_OWNER = "88kbleirad";
export const REPO_NAME = "Catpuccin-Stylus";
export const REPO_SLUG = `${REPO_OWNER}/${REPO_NAME}`;
export const REPO_URL = `https://github.com/${REPO_SLUG}`;

export const RAW_HOST = "raw.githubusercontent.com";
/** The raw root every published path hangs off: `<root>/dist/…`, `<root>/experimental/…`. */
export const RAW_ROOT = `https://${RAW_HOST}/${REPO_SLUG}/main`;
/** Where the release set is published (decision 0013). */
export const RAW_URL = `${RAW_ROOT}/dist`;
/** Where the experimental set *would* be published; nothing is committed there (decision 0021). */
export const RAW_EXPERIMENTAL_URL = `${RAW_ROOT}/experimental`;
