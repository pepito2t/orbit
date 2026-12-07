import Link2 from "lucide-solid/icons/link";
import { createResource, For, type JSX, Show } from "solid-js";
import { commands } from "../bindings";
import { t } from "../i18n";
import { dataVersion, displayTitle, ready } from "./blocks";
import { openBlock } from "./state";
import { RowIcon } from "./tasks";

/** Backlinks: every block that mentions this one, with the sentence it does it in. */
export function References(props: { blockId: string; hideEmpty?: boolean }): JSX.Element {
  const [backlinks] = createResource(
    () => ({ id: props.blockId, version: dataVersion() }),
    ({ id }) => commands.listBacklinks(id),
  );

  return (
    <Show when={!props.hideEmpty || (ready(backlinks) ?? []).length > 0}>
      <section aria-label={t("References")} class="border-t border-border pt-4">
        <h2 class="mb-2 flex items-center gap-1.5 text-xs font-medium text-muted">
          <Link2 size={13} /> {t("References")}
          <Show when={(ready(backlinks) ?? []).length > 0}>
            <span>· {ready(backlinks)?.length}</span>
          </Show>
        </h2>
        <Show when={backlinks.error}>
          <p role="alert" class="text-xs text-danger">
            {t("Couldn't load references.")}
          </p>
        </Show>
        <Show
          when={(ready(backlinks) ?? []).length > 0}
          fallback={<p class="text-xs text-muted">{t("No block mentions this one.")}</p>}
        >
          <ul class="flex flex-col gap-1">
            <For each={ready(backlinks)}>
              {(backlink) => (
                <li>
                  <button
                    type="button"
                    onClick={(event) => openBlock(backlink.source.id, event.shiftKey)}
                    class="flex w-full flex-col gap-0.5 rounded-md px-2 py-1.5 text-left hover:bg-elev-2 focus-visible:bg-elev-2"
                  >
                    <span class="flex items-center gap-2">
                      <RowIcon id={backlink.source.id} kind={backlink.source.kind} size={14} />
                      <span class="truncate">{displayTitle(backlink.source)}</span>
                    </span>
                    <Show when={backlink.context}>
                      <span class="truncate pl-6 text-xs text-muted">{backlink.context}</span>
                    </Show>
                  </button>
                </li>
              )}
            </For>
          </ul>
        </Show>
      </section>
    </Show>
  );
}
