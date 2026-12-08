import { createUniqueId, type JSX, Show } from "solid-js";

interface OrbitMarkProps {
  size?: number;
  /**
   * `color`: the violet inner orbit; `accent`: the inner orbit in the theme's accent;
   * `mono`: everything in the text colour (grey, white…).
   */
  tone?: "color" | "accent" | "mono";
  /** The orbits turn (loader); still under reduced motion. */
  spin?: boolean;
  /** Announced to screen readers; without it the mark is decorative. */
  label?: string;
  class?: string;
}

/** Orbit's mark: a core, two orbits and their satellites, drawn in the text colour. */
export function OrbitMark(props: OrbitMarkProps): JSX.Element {
  const id = createUniqueId();
  const color = () => props.tone !== "mono";
  return (
    <svg
      viewBox="172 172 680 680"
      width={props.size ?? 24}
      height={props.size ?? 24}
      class={props.class}
      role={props.label ? "img" : undefined}
      aria-label={props.label}
      aria-hidden={props.label ? undefined : "true"}
    >
      <Show when={color()}>
        <defs>
          <linearGradient id={`${id}-inner`} x1="0.2" y1="0" x2="0.8" y2="1">
            <Show
              when={props.tone === "accent"}
              fallback={
                <>
                  <stop offset="0" stop-color="#9A8FFF" />
                  <stop offset="1" stop-color="#5A6BFF" />
                </>
              }
            >
              <stop
                offset="0"
                style={{ "stop-color": "color-mix(in srgb, var(--accent), white 22%)" }}
              />
              <stop
                offset="1"
                style={{ "stop-color": "color-mix(in srgb, var(--accent), black 18%)" }}
              />
            </Show>
          </linearGradient>
        </defs>
      </Show>
      <g class={props.spin ? "orbit-spin orbit-spin-outer" : undefined}>
        <circle
          cx="512"
          cy="512"
          r="305"
          fill="none"
          stroke="currentColor"
          stroke-opacity="0.34"
          stroke-width="40"
          stroke-linecap="round"
          stroke-dasharray="1756.4 160"
          stroke-dashoffset="1091.1"
        />
        <circle cx="278.4" cy="708.1" r="34" fill="currentColor" fill-opacity="0.85" />
      </g>
      <g class={props.spin ? "orbit-spin orbit-spin-inner" : undefined}>
        <circle
          cx="512"
          cy="512"
          r="175"
          fill="none"
          stroke={color() ? `url(#${id}-inner)` : "currentColor"}
          stroke-width="54"
          stroke-linecap="round"
          stroke-dasharray="913.6 186"
          stroke-dashoffset="44.4"
        />
        <circle cx="635.7" cy="388.3" r="40" fill="currentColor" />
      </g>
      <circle
        cx="512"
        cy="512"
        r="84"
        fill="currentColor"
        class={props.spin ? "orbit-core" : undefined}
      />
    </svg>
  );
}
