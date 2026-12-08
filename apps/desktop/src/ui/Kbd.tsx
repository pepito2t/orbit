import type { JSX } from "solid-js";

export function Kbd(props: { children: JSX.Element; small?: boolean }): JSX.Element {
  return (
    <kbd
      class="inline-flex items-center justify-center rounded border border-border bg-elev-2 font-mono leading-none text-muted"
      classList={{
        "h-5 min-w-5 px-1 text-[0.6875rem]": !props.small,
        "h-3.5 min-w-3.5 px-0.5 text-[0.5625rem]": props.small,
      }}
    >
      {props.children}
    </kbd>
  );
}
