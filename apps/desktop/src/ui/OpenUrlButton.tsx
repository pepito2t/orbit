import ExternalLink from "lucide-solid/icons/external-link";
import { type JSX, Show } from "solid-js";
import { openExternal } from "../app/links";
import { t } from "../i18n";

/** The address a cell holds when it is nothing but an http(s) URL. */
export function bareWebUrl(value: unknown): string | null {
  if (typeof value !== "string" || /\s/.test(value)) return null;
  try {
    const { protocol } = new URL(value);
    return protocol === "http:" || protocol === "https:" ? value : null;
  } catch {
    return null;
  }
}

/** Shown on hover of a `group` cell: a click on the cell itself edits it, so opening needs its own target. */
export function OpenUrlButton(props: { value: unknown }): JSX.Element {
  return (
    <Show when={bareWebUrl(props.value)}>
      {(url) => (
        <button
          type="button"
          aria-label={t("Open the link")}
          title={t("Open the link")}
          onPointerDown={(event) => event.stopPropagation()}
          onMouseDown={(event) => event.stopPropagation()}
          onDblClick={(event) => event.stopPropagation()}
          onClick={(event) => {
            event.stopPropagation();
            openExternal(url());
          }}
          class="ml-1 hidden shrink-0 text-muted hover:text-accent group-hover:block"
        >
          <ExternalLink size={12} />
        </button>
      )}
    </Show>
  );
}
