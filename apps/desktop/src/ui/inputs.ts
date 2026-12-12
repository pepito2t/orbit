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

/** Text field: set `aria-invalid` for the error state; `disabled` greys it. */
export const field =
  "h-8 rounded-tile border border-border-strong bg-elev-2 px-2.5 text-text placeholder:text-muted focus:border-accent focus:outline-none focus:ring-[0.5px] focus:ring-accent aria-[invalid=true]:border-danger aria-[invalid=true]:ring-danger disabled:cursor-not-allowed disabled:bg-hover disabled:text-muted";

const button =
  "inline-flex h-8 shrink-0 items-center justify-center gap-1.5 rounded-key px-3 text-row font-medium transition-colors duration-[var(--dur)] disabled:pointer-events-none disabled:opacity-50";
/** The one accent fill of a zone. */
export const primaryButton = `${button} bg-accent text-accent-contrast hover:bg-accent-hover`;
export const secondaryButton = `${button} border border-border bg-elev-2 text-text hover:bg-hover`;
export const ghostButton = `${button} text-muted hover:bg-hover hover:text-text`;
/** Destructive, outlined: Remove account, Delete… */
export const dangerButton = `${button} border border-border bg-elev-2 text-danger hover:bg-danger-soft`;
/** Destructive confirmation, filled: the last step of a confirm dialog. */
export const dangerFillButton = `${button} bg-danger text-accent-contrast hover:opacity-90`;

export const smallButton =
  "inline-flex h-7 items-center gap-1.5 rounded-key border border-border bg-elev-2 px-2 text-xs text-muted hover:bg-hover hover:text-text";
/** Give it a size: `size-6` in dense toolbars, `size-7` elsewhere. */
export const iconButton =
  "flex items-center justify-center rounded-key text-muted hover:bg-hover hover:text-text disabled:opacity-40";

/**
 * A list row's states: hover fill, selected fill (`aria-selected`, `aria-current` or
 * `data-selected`), accent outline on keyboard focus. No size or colour: add them, since two
 * classes setting the same property don't override each other by order.
 */
export const rowStates =
  "rounded-key hover:bg-hover aria-selected:bg-selected aria-[current=page]:bg-selected data-[selected]:bg-selected focus-visible:outline-[1.5px] focus-visible:outline-accent focus-visible:outline-offset-[-1.5px]";
/** Row layout and states; add the height (`h-8` is the 32 px default), padding and text colour. */
export const listRow = `flex w-full min-w-0 cursor-default items-center gap-2.5 text-left text-row ${rowStates}`;

export const card = "rounded-card border border-border bg-elev-2";

export const menuContent =
  "z-50 min-w-44 rounded-tile border border-border bg-elev-2 p-1 text-row shadow-menu outline-none data-[expanded]:animate-pop-in";
export const menuItem =
  "flex h-7 cursor-default items-center gap-2 rounded-key px-2 outline-none data-[highlighted]:bg-hover";
/** Native checkbox or radio drawn in Orbit's style (see `.orbit-check` in styles.css). */
export const checkbox = "orbit-check";
export const radio = "orbit-check orbit-radio";
/** On/off setting: a native checkbox drawn as a switch; give it `role="switch"`. */
export const switchInput = "orbit-switch";
