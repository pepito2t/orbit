import { type JSX, Show } from "solid-js";

interface PillProps {
  label: string;
  icon?: JSX.Element;
  meta?: string;
}

export function Pill(props: PillProps): JSX.Element {
  return (
    <span class="inline-flex h-5 max-w-64 items-center gap-1 rounded-full border border-border bg-elev-2 px-2 align-middle text-xs text-text">
      <Show when={props.icon}>
        <span class="text-muted" aria-hidden="true">
          {props.icon}
        </span>
      </Show>
      <span class="truncate">{props.label}</span>
      <Show when={props.meta}>
        <span class="text-muted">· {props.meta}</span>
      </Show>
    </span>
  );
}
