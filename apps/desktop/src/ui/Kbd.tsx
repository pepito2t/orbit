import type { JSX } from "solid-js";

/** `filled`: a grey keycap without an edge, for a hint inside a field (the title bar's ⌘K). */
export function Kbd(props: { children: JSX.Element; filled?: boolean }): JSX.Element {
  return (
    <kbd
      class={`inline-flex h-4.5 min-w-4.5 items-center justify-center rounded-key px-1 font-mono text-mono leading-none text-muted ${
        props.filled ? "bg-hover" : "border border-border bg-elev-2"
      }`}
    >
      {props.children}
    </kbd>
  );
}
