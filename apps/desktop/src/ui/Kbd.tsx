import type { JSX } from "solid-js";

/**
 * `filled`: a keycap sunk into the field it sits in (the title bar's ⌘K), the window colour.
 * `large`: the palette footer's legend.
 */
export function Kbd(props: {
  children: JSX.Element;
  filled?: boolean;
  large?: boolean;
}): JSX.Element {
  return (
    <kbd
      class={`inline-flex items-center justify-center rounded-key border border-border font-mono text-mono leading-none text-muted ${
        props.large ? "h-5.5 min-w-5.5 px-1.5" : "h-4.5 min-w-4.5 px-1"
      } ${props.filled ? "bg-bg" : "bg-elev-2"}`}
    >
      {props.children}
    </kbd>
  );
}
