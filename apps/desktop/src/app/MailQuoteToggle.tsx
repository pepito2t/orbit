import Ellipsis from "lucide-solid/icons/ellipsis";
import type { JSX } from "solid-js";
import { t } from "../i18n";

/** The "…" that shows or hides the history quoted at the end of a message. */
export function QuoteToggle(props: {
  shown: boolean;
  onToggle: (shown: boolean) => void;
}): JSX.Element {
  const label = () => (props.shown ? t("Hide quoted text") : t("Show quoted text"));
  return (
    <button
      type="button"
      aria-label={label()}
      title={label()}
      aria-expanded={props.shown}
      onClick={(event) => {
        props.onToggle(!props.shown);
        // Hiding a long history moves the button far up: follow it.
        event.currentTarget.scrollIntoView({ block: "nearest" });
      }}
      class="flex h-4 w-8 items-center justify-center self-start rounded-key border border-border-strong text-muted hover:bg-hover hover:text-text"
    >
      <Ellipsis size={14} aria-hidden="true" />
    </button>
  );
}
