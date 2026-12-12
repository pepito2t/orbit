import type { JSX } from "solid-js";

export function Kbd(props: { children: JSX.Element }): JSX.Element {
  return (
    <kbd class="inline-flex h-4.5 min-w-4.5 items-center justify-center rounded-key border border-border bg-elev-2 px-1 font-mono text-mono leading-none text-muted">
      {props.children}
    </kbd>
  );
}
