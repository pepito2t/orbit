import type { JSX } from "solid-js";

export type Kind = "doc" | "task" | "mail" | "agent" | "file" | "person" | "forge";
/** A kind colour, the accent, or a quiet grey. */
export type Tint = Kind | "accent" | "muted";

export const TINT_TEXT: Record<Tint, string> = {
  doc: "text-kind-doc",
  task: "text-kind-task",
  mail: "text-kind-mail",
  agent: "text-kind-agent",
  file: "text-kind-file",
  person: "text-kind-person",
  forge: "text-kind-forge",
  accent: "text-accent",
  muted: "text-faint",
};

export const TINT_BG: Record<Tint, string> = {
  doc: "bg-kind-doc",
  task: "bg-kind-task",
  mail: "bg-kind-mail",
  agent: "bg-kind-agent",
  file: "bg-kind-file",
  person: "bg-kind-person",
  forge: "bg-kind-forge",
  accent: "bg-accent",
  muted: "bg-faint",
};

const RADIUS = 9;
const GAP_DEGREES = 76;
const CIRCUMFERENCE = 2 * Math.PI * RADIUS;
const DASH = (CIRCUMFERENCE * (360 - GAP_DEGREES)) / 360;
/** The satellite caps the arc's upper end, at the top of the opening. */
const DOT_ANGLE = (-(GAP_DEGREES / 2) * Math.PI) / 180;

/**
 * Orbit's signature: a thin ring open to the right, a dot capping its upper end. 13 before a section
 * title, 24 before a greeting, 40–52 in empty states and wizards.
 */
export function OrbitRing(props: {
  size?: number;
  tint?: Tint;
  label?: string;
  class?: string;
}): JSX.Element {
  const size = () => props.size ?? 13;
  // A stroke that reads at 13 px without turning heavy at 52.
  const stroke = () => (Math.max(1.4, size() * 0.085) * 24) / size();
  return (
    <svg
      viewBox="0 0 24 24"
      width={size()}
      height={size()}
      data-orbit-ring
      class={`shrink-0 ${TINT_TEXT[props.tint ?? "accent"]} ${props.class ?? ""}`}
      role={props.label ? "img" : undefined}
      aria-label={props.label}
      aria-hidden={props.label ? undefined : "true"}
    >
      <circle
        cx="12"
        cy="12"
        r={RADIUS}
        fill="none"
        stroke="currentColor"
        stroke-width={stroke()}
        stroke-linecap="round"
        stroke-dasharray={`${DASH} ${CIRCUMFERENCE}`}
        transform={`rotate(${GAP_DEGREES / 2} 12 12)`}
      />
      <circle
        cx={12 + RADIUS * Math.cos(DOT_ANGLE)}
        cy={12 + RADIUS * Math.sin(DOT_ANGLE)}
        r={stroke() * 1.2}
        fill="currentColor"
      />
    </svg>
  );
}
