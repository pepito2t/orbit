import { createResource, For, type JSX, Show } from "solid-js";
import { commands } from "../bindings";
import { t } from "../i18n";
import { rowStates } from "../ui/inputs";
import { SectionHeader } from "../ui/SectionHeader";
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
        <SectionHeader
          as="h2"
          title={t("References")}
          tint="doc"
          count={(ready(backlinks) ?? []).length || undefined}
          class="mb-2 px-2"
        />
        <Show when={backlinks.error}>
          <p role="alert" class="px-2 text-meta text-danger">
            {t("Couldn't load references.")}
          </p>
        </Show>
        <Show
          when={(ready(backlinks) ?? []).length > 0}
          fallback={<p class="px-2 text-meta text-muted">{t("No block mentions this one.")}</p>}
        >
          <ul class="flex flex-col">
            <For each={ready(backlinks)}>
              {(backlink) => (
                <li>
                  <button
                    type="button"
                    onClick={(event) => openBlock(backlink.source.id, event.shiftKey)}
                    class={`flex w-full min-w-0 flex-col gap-0.5 px-2 py-1.5 text-left text-row ${rowStates}`}
                  >
                    <span class="flex items-center gap-2">
                      <RowIcon id={backlink.source.id} kind={backlink.source.kind} size={14} />
                      <span class="truncate">{displayTitle(backlink.source)}</span>
                    </span>
                    <Show when={backlink.context}>
                      <span class="truncate pl-6 text-meta text-muted">{backlink.context}</span>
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
