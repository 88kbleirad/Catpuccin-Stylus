// Maps Catppuccin roles onto Firefox's theme keys. One file, two consumers: the
// extension loads it as a classic background script, the native host requires it
// through createRequire. It carries no colours of its own — they come from
// src/lib/palette.less through native/build/build-flavors.mjs.
//
// Only keys Firefox supports in the current ESR/release line are listed; the
// decision record names the ones deliberately left out.
var CATPPUCCIN_THEME_KEYS = [
  ["frame", "crust"],
  ["frame_inactive", "mantle"],
  ["tab_background_text", "subtext0"],
  ["tab_background_separator", "surface0"],
  ["tab_selected", "surface0"],
  ["tab_text", "text"],
  ["tab_line", "accent"],
  ["tab_loading", "accent"],
  ["toolbar", "base"],
  ["toolbar_text", "text"],
  ["bookmark_text", "subtext1"],
  ["toolbar_field", "mantle"],
  ["toolbar_field_text", "text"],
  ["toolbar_field_border", "surface1"],
  ["toolbar_field_focus", "crust"],
  ["toolbar_field_text_focus", "text"],
  ["toolbar_field_border_focus", "accent"],
  ["toolbar_field_highlight", "accent"],
  ["toolbar_field_highlight_text", "crust"],
  ["toolbar_top_separator", "surface0"],
  ["toolbar_bottom_separator", "surface0"],
  ["toolbar_vertical_separator", "surface0"],
  ["button_background_hover", "surface0"],
  ["button_background_active", "surface1"],
  ["button_color", "text"],
  ["icons", "text"],
  ["icons_attention", "accent"],
  ["popup", "surface1"],
  ["popup_text", "text"],
  ["popup_border", "surface1"],
  ["popup_highlight", "accent"],
  ["popup_highlight_text", "crust"],
  ["sidebar", "mantle"],
  ["sidebar_text", "text"],
  ["sidebar_border", "surface0"],
  ["sidebar_highlight", "accent"],
  ["sidebar_highlight_text", "crust"],
  ["ntp_background", "base"],
  ["ntp_card_background", "mantle"],
  ["ntp_text", "text"],
];

// The theme keys a screenshot can be checked against, in painting order.
var CATPPUCCIN_PROBE_KEYS = ["frame", "toolbar", "tab_selected", "toolbar_field"];

var CATPPUCCIN_LIGHT_FLAVORS = ["latte"];

function catppuccinTheme(flavor, colors, accentRole) {
  const role = (name) => (name === "accent" ? colors[accentRole ?? "mauve"] : colors[name]);
  const themeColors = {};
  for (const [key, colorRole] of CATPPUCCIN_THEME_KEYS) themeColors[key] = role(colorRole);
  const scheme = CATPPUCCIN_LIGHT_FLAVORS.includes(flavor) ? "light" : "dark";
  return { colors: themeColors, properties: { color_scheme: scheme, content_color_scheme: scheme } };
}

if (typeof module !== "undefined" && module.exports) {
  module.exports = { CATPPUCCIN_THEME_KEYS, CATPPUCCIN_PROBE_KEYS, CATPPUCCIN_LIGHT_FLAVORS, catppuccinTheme };
}
