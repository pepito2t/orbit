import { Popover } from "@kobalte/core/popover";
import ListFilter from "lucide-solid/icons/list-filter";
import X from "lucide-solid/icons/x";
import { createSignal, For, type JSX, Show } from "solid-js";
import { t } from "../i18n";
import { field, iconButton, NO_TEXT_ASSIST, secondaryButton, smallButton } from "../ui/inputs";
import {
  columnsOf,
  FILTER_OPERATORS,
  type FilterOperator,
  filterExpression,
  filterList,
  setFilters,
} from "./base-edit";
import {
  type BaseFile,
  type BaseFilter,
  FILE_PROPERTIES,
  knownProperties,
  type NoteRecord,
} from "./base-file";

export const headerButton =
  "flex h-7 items-center gap-1.5 rounded-key px-2 text-row text-muted hover:bg-hover hover:text-text aria-expanded:bg-selected aria-expanded:text-text";

const operatorLabel = (operator: FilterOperator): string =>
  ({
    is: t("is"),
    "is not": t("is not"),
    contains: t("contains"),
    "does not contain": t("does not contain"),
    "is empty": t("is empty"),
    "is not empty": t("is not empty"),
    ">": t("is after / more than"),
    "<": t("is before / less than"),
  })[operator];

/** The view's filters: each one a Bases expression, written by the builder or by hand. */
export function BaseFilters(props: {
  base: BaseFile;
  index: number;
  properties: readonly NoteRecord[];
  label: (id: string) => string;
  onChange: (base: BaseFile) => void;
}): JSX.Element {
  const list = () => filterList(props.base.views[props.index] ?? { type: "table", name: "" });
  const update = (join: "and" | "or", items: BaseFilter[]) =>
    props.onChange(setFilters(props.base, props.index, join, items));
  const choices = () => {
    const shown = columnsOf(props.base.views[props.index] ?? { type: "table", name: "" });
    return [...new Set([...shown, ...knownProperties(props.properties), ...FILE_PROPERTIES])];
  };
  const [property, setProperty] = createSignal("");
  const [operator, setOperator] = createSignal<FilterOperator>("is");
  const [value, setValue] = createSignal("");
  const needsValue = () => operator() !== "is empty" && operator() !== "is not empty";

  return (
    <Popover placement="bottom-end">
      <Popover.Trigger class={headerButton} aria-label={t("Filter")}>
        <ListFilter size={14} />
        {list().items.length > 0
          ? t("{count} filters", { count: String(list().items.length) })
          : t("Filter")}
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content class="z-50 flex w-[28rem] flex-col gap-2 rounded-tile border border-border bg-elev-2 p-3 text-row shadow-menu data-[expanded]:animate-pop-in">
          <Show when={list().items.length > 1}>
            <div class="flex items-center gap-2 text-meta text-muted">
              {t("Show notes matching")}
              <select
                aria-label={t("Match")}
                value={list().join}
                onChange={(event) =>
                  update(event.currentTarget.value === "or" ? "or" : "and", list().items)
                }
                class={`${field} h-7`}
              >
                <option value="and">{t("all filters")}</option>
                <option value="or">{t("any filter")}</option>
              </select>
            </div>
          </Show>
          <For each={list().items}>
            {(item, at) => (
              <div class="flex items-center gap-1.5">
                <Show
                  when={typeof item === "string"}
                  fallback={
                    <span class="flex-1 truncate text-muted">
                      {t("A group of filters (edit it in the file)")}
                    </span>
                  }
                >
                  <input
                    aria-label={t("Filter expression")}
                    value={item as string}
                    onChange={(event) => {
                      const items = [...list().items];
                      items[at()] = event.currentTarget.value;
                      update(
                        list().join,
                        items.filter((entry) => entry !== ""),
                      );
                    }}
                    class={`${field} h-7 flex-1 font-mono text-meta`}
                    {...NO_TEXT_ASSIST}
                  />
                </Show>
                <button
                  type="button"
                  aria-label={t("Remove this filter")}
                  title={t("Remove this filter")}
                  onClick={() =>
                    update(
                      list().join,
                      list().items.filter((_, index) => index !== at()),
                    )
                  }
                  class={`${iconButton} size-7`}
                >
                  <X size={14} />
                </button>
              </div>
            )}
          </For>
          <Show when={list().items.length === 0}>
            <p class="text-meta text-muted">{t("No filters: every note of the folder shows.")}</p>
          </Show>
          <form
            class="flex items-center gap-1.5 border-t border-border pt-2"
            onSubmit={(event) => {
              event.preventDefault();
              if (!property()) return;
              update(list().join, [
                ...list().items,
                filterExpression(property(), operator(), value()),
              ]);
              setValue("");
            }}
          >
            <select
              aria-label={t("Property")}
              value={property()}
              onChange={(event) => setProperty(event.currentTarget.value)}
              class={`${field} h-7 min-w-0 flex-1`}
            >
              <option value="">{t("Property…")}</option>
              <For each={choices()}>{(id) => <option value={id}>{props.label(id)}</option>}</For>
            </select>
            <select
              aria-label={t("Condition")}
              value={operator()}
              onChange={(event) => setOperator(event.currentTarget.value as FilterOperator)}
              class={`${field} h-7`}
            >
              <For each={FILTER_OPERATORS}>
                {(op) => <option value={op}>{operatorLabel(op)}</option>}
              </For>
            </select>
            <Show when={needsValue()}>
              <input
                aria-label={t("Value")}
                value={value()}
                onInput={(event) => setValue(event.currentTarget.value)}
                class={`${field} h-7 w-28`}
                {...NO_TEXT_ASSIST}
              />
            </Show>
            <button type="submit" class={smallButton} disabled={!property()}>
              {t("Add")}
            </button>
          </form>
          <Show when={list().items.length > 0}>
            <button
              type="button"
              onClick={() => update("and", [])}
              class={`${secondaryButton} h-7 self-end`}
            >
              {t("Clear filters")}
            </button>
          </Show>
        </Popover.Content>
      </Popover.Portal>
    </Popover>
  );
}
