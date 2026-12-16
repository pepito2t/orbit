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
      class="group/toggle relative inline-flex h-5 w-9 shrink-0 items-center rounded-full bg-hover ring-1 ring-border ring-inset transition-colors duration-[var(--dur)] aria-checked:bg-accent aria-checked:ring-transparent disabled:opacity-50"
    >
      <span
        aria-hidden="true"
        class="ml-[0.1875rem] size-3.5 rounded-full bg-toggle-thumb shadow-card transition-transform duration-[var(--dur)] group-aria-checked/toggle:translate-x-4 group-aria-checked/toggle:bg-accent-contrast"
      />
    </button>
  );
}
