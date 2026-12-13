import { Popover } from "@kobalte/core/popover";
import Check from "lucide-solid/icons/check";
import Plus from "lucide-solid/icons/plus";
import UserPlus from "lucide-solid/icons/user-plus";
import { createResource, createSignal, For, type JSX, Show } from "solid-js";
import { commands } from "../bindings";
import { fuzzyFilter } from "../command/fuzzy";
import { t } from "../i18n";
import { Avatar } from "../ui/Avatar";
import { NO_TEXT_ASSIST } from "../ui/inputs";
import { dataVersion, notifyDataChanged, ready } from "./blocks";
import { showError } from "./state";
import type { BlockSummary } from "./summaries";

/** Every name given to a task, alphabetical. */
export function knownAssignees(tasks: readonly BlockSummary[]): string[] {
  const names = new Set(tasks.flatMap((task) => task.assignees));
  return [...names].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base" }));
}

/** Overlapping avatars of the people a task is assigned to. */
export function AssigneeStack(props: { names: readonly string[]; size?: number }): JSX.Element {
  return (
    <Show when={props.names.length > 0}>
      <span class="flex shrink-0 -space-x-1.5" title={props.names.join(", ")}>
        <For each={props.names.slice(0, 3)}>
          {(name) => (
            <span class="rounded-full ring-2 ring-elev-2">
              <Avatar name={name} size={props.size ?? 18} />
            </span>
          )}
        </For>
      </span>
    </Show>
  );
}

/** Popover to toggle the people a task is assigned to, picking among names already in use. */
export function AssigneePicker(props: {
  blockId: string;
  selected: readonly string[];
}): JSX.Element {
  const [query, setQuery] = createSignal("");
  const [tasks] = createResource(dataVersion, () => commands.listTaskSummaries());
  const names = () => [...new Set([...knownAssignees(ready(tasks) ?? []), ...props.selected])];
  const visible = () => fuzzyFilter(query(), names(), (name) => name);
  const chosen = (name: string) =>
    props.selected.some((picked) => picked.toLowerCase() === name.toLowerCase());
  const exact = () => names().some((name) => name.toLowerCase() === query().trim().toLowerCase());

  const save = async (next: string[]) => {
    try {
      await commands.setTaskAssignees(props.blockId, next);
      notifyDataChanged();
    } catch (failure) {
      showError(failure, t("Assignees not changed."));
    }
  };
  const toggle = (name: string) =>
    void save(
      chosen(name)
        ? props.selected.filter((picked) => picked.toLowerCase() !== name.toLowerCase())
        : [...props.selected, name],
    );
  const create = () => {
    const name = query().trim();
    if (!name) return;
    setQuery("");
    if (!chosen(name)) void save([...props.selected, name]);
  };

  return (
    <Popover placement="bottom-start" gutter={6}>
      <Popover.Trigger
        aria-label={t("Assignees")}
        class="flex h-7 items-center gap-1.5 rounded-md px-2 text-muted hover:bg-hover hover:text-text"
      >
        <Show
          when={props.selected.length > 0}
          fallback={
            <>
              <UserPlus size={14} />
              <span>{t("Assignees")}</span>
            </>
          }
        >
          <AssigneeStack names={props.selected} size={16} />
          <span class="text-text">{props.selected.join(", ")}</span>
        </Show>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content class="z-50 w-64 rounded-md border border-border bg-elev-1 p-1 shadow-lg data-[expanded]:animate-pop-in">
          <input
            {...NO_TEXT_ASSIST}
            autofocus
            aria-label={t("Search or add a person")}
            placeholder={t("Search or add a person…")}
            value={query()}
            onInput={(event) => setQuery(event.currentTarget.value)}
            onKeyDown={(event) => {
              if (event.key !== "Enter") return;
              event.preventDefault();
              const first = visible()[0];
              if (first && exact()) toggle(first);
              else create();
            }}
            class="mb-1 h-8 w-full rounded border border-border bg-bg px-2 text-text placeholder:text-muted focus:border-accent focus:outline-none"
          />
          <ul class="max-h-60 overflow-y-auto">
            <For each={visible()}>
              {(name) => (
                <li>
                  <button
                    type="button"
                    aria-pressed={chosen(name)}
                    onClick={() => toggle(name)}
                    class="flex h-7 w-full items-center gap-2 rounded px-2 text-left hover:bg-hover"
                  >
                    <Avatar name={name} size={18} />
                    <span class="flex-1 truncate">{name}</span>
                    <Show when={chosen(name)}>
                      <Check size={14} class="text-accent" />
                    </Show>
                  </button>
                </li>
              )}
            </For>
          </ul>
          <Show when={query().trim() && !exact()}>
            <button
              type="button"
              onClick={create}
              class="flex h-7 w-full items-center gap-2 rounded px-2 text-left text-muted hover:bg-hover hover:text-text"
            >
              <Plus size={14} /> {t("Add “{name}”", { name: query().trim() })}
            </button>
          </Show>
        </Popover.Content>
      </Popover.Portal>
    </Popover>
  );
}
