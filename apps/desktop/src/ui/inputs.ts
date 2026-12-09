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

export const field =
  "h-8 rounded-md border border-border bg-bg px-2.5 text-text placeholder:text-muted focus:border-accent focus:outline-none";
export const smallButton =
  "inline-flex h-7 items-center gap-1.5 rounded-md border border-border px-2 text-xs text-muted hover:text-text";
/** Give it a size: `size-6` in dense toolbars, `size-7` elsewhere. */
export const iconButton =
  "flex items-center justify-center rounded-md text-muted hover:bg-elev-2 hover:text-text disabled:opacity-40";
