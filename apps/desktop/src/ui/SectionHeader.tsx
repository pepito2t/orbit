import { type JSX, Show } from "solid-js";
import { Dynamic } from "solid-js/web";
import { OrbitRing, type Tint } from "./OrbitRing";

/** The one place Orbit raises its voice: ring, 11 px capitals, a count or an action on the right. */
export function SectionHeader(props: {
  title: string;
  tint?: Tint;
  /** No ring: for dense lists where many headers stack (mail accounts, palette groups). */
  plain?: boolean;
  count?: number | string;
  action?: JSX.Element;
  /** Heading level; `div` when it only labels a group of rows. */
  as?: "h2" | "h3" | "h4" | "div";
  class?: string;
}): JSX.Element {
  return (
    <div class={`flex min-w-0 items-center gap-2 ${props.class ?? ""}`}>
      <Show when={!props.plain}>
        <OrbitRing size={13} tint={props.tint} />
      </Show>
      <Dynamic
        component={props.as ?? "h3"}
        class="min-w-0 flex-1 truncate text-label text-muted uppercase"
      >
        {props.title}
      </Dynamic>
      <Show when={props.count !== undefined}>
        <span class="shrink-0 font-mono text-mono text-muted tabular-nums">{props.count}</span>
      </Show>
      {props.action}
    </div>
  );
}
