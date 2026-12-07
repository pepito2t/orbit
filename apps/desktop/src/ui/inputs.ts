/**
 * For text fields that take commands or names: the system's autocomplete and autocorrect
 * pop up over them and swallow arrow keys (WebKit on macOS).
 */
export const NO_TEXT_ASSIST = {
  autocomplete: "off",
  autocorrect: "off",
  autocapitalize: "off",
  spellcheck: false,
} as const;
