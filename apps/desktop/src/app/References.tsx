import { createResource, For, type JSX, Show } from "solid-js";
import { commands } from "../bindings";
import { intlLocale, t } from "../i18n";
import { listRow } from "../ui/inputs";
import { SectionHeader } from "../ui/SectionHeader";
import { dataVersion, displayTitle, KIND_META, ready } from "./blocks";
import { openBlock } from "./state";
import { RowIcon } from "./tasks";

/** Backlinks: every block that mentions this one; hovering a row shows the sentence it does it in. */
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
          title={t("Referenced by")}
          tint="doc"
          action={
            <Show when={(ready(backlinks) ?? []).length > 0}>
              <span class="shrink-0 text-meta text-muted">
                {t("{count} backlinks", { count: (ready(backlinks) ?? []).length })}
              </span>
            </Show>
          }
          class="mb-1 px-2"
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
                    title={backlink.context ?? undefined}
                    onClick={(event) => openBlock(backlink.source.id, event.shiftKey)}
                    class={`h-8 gap-2 px-2 ${listRow}`}
                  >
                    <RowIcon id={backlink.source.id} kind={backlink.source.kind} size={14} />
                    <span class="truncate">{displayTitle(backlink.source)}</span>
                    <span class="ml-auto shrink-0 pl-3 text-meta text-muted">
                      {KIND_META[backlink.source.kind].label} ·{" "}
                      {new Date(backlink.source.updated_at).toLocaleDateString(intlLocale(), {
                        day: "numeric",
                        month: "short",
                      })}
                    </span>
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
