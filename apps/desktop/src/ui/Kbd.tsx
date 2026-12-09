import type { JSX } from "solid-js";

export function Kbd(props: { children: JSX.Element }): JSX.Element {
  return (
    <kbd class="inline-flex items-center justify-center h-5 min-w-5 rounded border border-border bg-elev-2 px-1 font-mono text-[0.6875rem] leading-none text-muted">
      {props.children}
    </kbd>
  );
}
