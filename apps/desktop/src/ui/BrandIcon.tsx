import type { SimpleIcon } from "simple-icons";
import type { Component, JSX } from "solid-js";
import { Show } from "solid-js";
import { Dynamic } from "solid-js/web";

/** Near-black logos vanish on the dark theme: they follow the text colour instead. */
export function brandFill(hex: string): string {
  const [r = 0, g = 0, b = 0] = [0, 2, 4].map((at) => Number.parseInt(hex.slice(at, at + 2), 16));
  return (r * 299 + g * 587 + b * 114) / 255000 < 0.3 ? "currentColor" : `#${hex}`;
}

/** The brand's logo, or a coloured tile with `glyph` (or the first letter) when `icon` is missing. */
export function BrandIcon(props: {
  icon?: SimpleIcon;
  glyph?: Component<{ size?: number }>;
  name: string;
  color: string;
  size?: number;
}): JSX.Element {
  const size = () => props.size ?? 32;
  const box = () => ({ width: `${size()}px`, height: `${size()}px` });
  return (
    <Show
      when={props.icon}
      fallback={
        <span
          aria-hidden="true"
          class="flex shrink-0 items-center justify-center rounded-lg font-semibold text-on-color"
          style={{ ...box(), background: props.color, "font-size": `${size() / 2.4}px` }}
        >
          <Show when={props.glyph} fallback={props.name.charAt(0)}>
            {(glyph) => <Dynamic component={glyph()} size={size() * 0.55} />}
          </Show>
        </span>
      }
    >
      {(icon) => (
        <span
          aria-hidden="true"
          data-brand-icon={icon().slug}
          class="flex shrink-0 items-center justify-center rounded-tile border border-border bg-elev-2 text-text"
          style={box()}
        >
          <svg
            aria-hidden="true"
            viewBox="0 0 24 24"
            width={size() * 0.58}
            height={size() * 0.58}
            fill={brandFill(icon().hex)}
          >
            <path d={icon().path} />
          </svg>
        </span>
      )}
    </Show>
  );
}
