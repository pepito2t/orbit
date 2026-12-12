import type { JSX } from "solid-js";

/** An on/off switch; the label is read by screen readers and shown as a tooltip. */
export function Toggle(props: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  label: string;
  disabled?: boolean;
}): JSX.Element {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={props.checked}
      aria-label={props.label}
      title={props.label}
      disabled={props.disabled}
      onClick={() => props.onChange(!props.checked)}
      class="group/toggle relative inline-flex h-4.5 w-8 shrink-0 items-center rounded-full bg-border-strong transition-colors duration-[var(--dur)] aria-checked:bg-accent disabled:opacity-50"
    >
      <span
        aria-hidden="true"
        class="ml-0.5 size-3.5 rounded-full bg-elev-2 shadow-card transition-transform duration-[var(--dur)] group-aria-checked/toggle:translate-x-3.5"
      />
    </button>
  );
}
