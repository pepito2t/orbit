import { type JSX, Show } from "solid-js";
import { Dynamic } from "solid-js/web";
import { mutedColor } from "../theme/tag-colors";
import { TINT_BG, type Tint } from "./OrbitRing";

/**
 * A pill. Static (a tag, a label) without `onClick`; a filter chip with it, `pressed` marking the
 * active one. The dot takes a kind tint, or `color` for user colours such as tag colours.
 */
export function Chip(props: {
  children: JSX.Element;
  dot?: Tint;
  color?: string;
  count?: number;
  pressed?: boolean;
  /** The tiny static pill inside a list row. */
  small?: boolean;
  onClick?: () => void;
  title?: string;
  class?: string;
}): JSX.Element {
  const interactive = () => props.onClick !== undefined;
  return (
    <Dynamic
      component={interactive() ? "button" : "span"}
      type={interactive() ? "button" : undefined}
      aria-pressed={interactive() ? (props.pressed ?? false) : undefined}
      title={props.title}
      onClick={props.onClick}
      class={`inline-flex max-w-full shrink-0 items-center rounded-full whitespace-nowrap ${
        props.small ? "h-4 gap-1 px-1.5 text-[0.625rem]" : "h-5.5 gap-1.5 px-2 text-meta"
      } ${
        interactive()
          ? "border border-border text-muted hover:bg-hover hover:text-text aria-pressed:border-transparent aria-pressed:bg-accent-soft aria-pressed:text-accent"
          : "bg-hover text-text"
      } ${props.class ?? ""}`}
    >
      <Show when={props.dot || props.color}>
        <span
          aria-hidden="true"
          class={`size-1.5 shrink-0 rounded-full ${props.dot ? TINT_BG[props.dot] : ""}`}
          style={props.color ? { background: mutedColor(props.color) } : undefined}
        />
      </Show>
      <span class="truncate">{props.children}</span>
      <Show when={props.count !== undefined}>
        <span class="font-mono text-mono opacity-80 tabular-nums">{props.count}</span>
      </Show>
    </Dynamic>
  );
}
