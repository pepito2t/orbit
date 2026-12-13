import { For, type JSX, Show } from "solid-js";
import { t } from "../i18n";
import { Chip } from "../ui/Chip";
import { card } from "../ui/inputs";
import { columnsOf } from "./base-edit";
import { type BaseFile, type BaseResult, propertyValue } from "./base-file";
import { displayValue, type PropertyValue } from "./front-matter";
import { openBlock } from "./state";

/** A base's view as cards: the note's name, then each shown property that has a value. */
export function BaseCards(props: {
  base: BaseFile;
  index: number;
  result: BaseResult;
  label: (id: string) => string;
}): JSX.Element {
  const columns = () =>
    columnsOf(props.base.views[props.index] ?? { type: "cards", name: "" }).filter(
      (column) => column !== "file.name",
    );
  return (
    <div class="flex flex-col gap-4 p-4">
      <For each={props.result.groups}>
        {(group) => (
          <section class="flex flex-col gap-2">
            <Show when={props.base.views[props.index]?.groupBy}>
              <h3 class="text-meta font-medium text-muted">
                {group.value === null ? t("No value") : displayValue(group.value as PropertyValue)}
                <span class="ml-2 text-faint">{group.notes.length}</span>
              </h3>
            </Show>
            <div class="grid grid-cols-[repeat(auto-fill,minmax(220px,1fr))] gap-3">
              <For each={group.notes}>
                {(note) => (
                  <button
                    type="button"
                    onClick={(event) => openBlock(note.id, event.metaKey || event.ctrlKey)}
                    class={`${card} flex min-w-0 flex-col gap-2 p-3.5 text-left hover:bg-hover`}
                  >
                    <span class="truncate text-row font-medium text-text">
                      {String(propertyValue(note, "file.name") || t("Untitled"))}
                    </span>
                    <For
                      each={columns().filter(
                        (column) =>
                          displayValue(propertyValue(note, column) as PropertyValue) !== "",
                      )}
                    >
                      {(column) => {
                        const value = () => propertyValue(note, column);
                        return (
                          <span class="flex min-w-0 items-center gap-2 text-meta">
                            <span class="w-20 shrink-0 truncate text-muted">
                              {props.label(column)}
                            </span>
                            <Show
                              when={Array.isArray(value())}
                              fallback={
                                <span class="truncate text-text">
                                  {value() instanceof Date
                                    ? (value() as Date).toLocaleDateString()
                                    : displayValue(value() as PropertyValue)}
                                </span>
                              }
                            >
                              <span class="flex min-w-0 gap-1 overflow-hidden">
                                <For each={value() as PropertyValue[]}>
                                  {(item) => <Chip small>{displayValue(item)}</Chip>}
                                </For>
                              </span>
                            </Show>
                          </span>
                        );
                      }}
                    </For>
                  </button>
                )}
              </For>
            </div>
          </section>
        )}
      </For>
    </div>
  );
}
