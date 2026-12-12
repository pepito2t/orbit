import Plus from "lucide-solid/icons/plus";
import { createSignal, type JSX, type Resource, Show } from "solid-js";
import { type Block_Serialize, commands } from "../bindings";
import { t } from "../i18n";
import { field, primaryButton } from "../ui/inputs";
import { List } from "../ui/List";
import { RowMenu } from "../ui/RowMenu";
import { BlockIcon, displayTitle, loadState, notifyDataChanged, ready } from "./blocks";
import { errorMessage } from "./errors";
import { showToast } from "./state";
import { chatGroup, relativeTime } from "./time-groups";

/** The panel's past conversations (or code sessions) by date: a click opens one. */
export function AgentHistory(props: {
  label: string;
  newLabel: string;
  entries: Resource<Block_Serialize[]>;
  onRetry: () => void;
  current: string | null;
  onOpen: (id: string | null) => void;
}): JSX.Element {
  const [renaming, setRenaming] = createSignal<string | null>(null);
  const list = () => ready(props.entries) ?? [];
  const [selected, setSelected] = createSignal<number | null>(null);
  const open = (index: number) => {
    const entry = list()[index];
    if (entry) props.onOpen(entry.id);
  };
  const rename = async (entry: Block_Serialize, title: string) => {
    if (renaming() !== entry.id) return;
    setRenaming(null);
    const trimmed = title.trim();
    if (!trimmed || trimmed === entry.title) return;
    try {
      await commands.renameBlock(entry.id, trimmed);
      notifyDataChanged();
    } catch (failure) {
      showToast(errorMessage(failure, t("Couldn't rename.")), "error");
    }
  };

  return (
    <div class="flex h-full min-h-0 flex-col gap-1">
      <button type="button" onClick={() => props.onOpen(null)} class={`${primaryButton} w-full`}>
        <Plus size={15} />
        <span class="truncate">{props.newLabel}</span>
      </button>
      <RowMenu
        class="-mx-3 min-h-0 flex-1"
        itemsFor={(id) => [[{ label: t("Rename…"), run: () => setRenaming(id) }]]}
      >
        <List
          items={list()}
          {...loadState(props.entries, props.onRetry)}
          label={props.label}
          rowHeight={44}
          selectedIndex={selected() ?? list().findIndex((entry) => entry.id === props.current)}
          onSelect={setSelected}
          onRowClick={open}
          onOpen={open}
          sectionOf={(entry) => chatGroup(new Date(entry.updated_at))}
          empty={<p class="px-4 py-2 text-xs text-muted">{t("No conversations.")}</p>}
          renderRow={(entry) => (
            <div
              data-row-key={entry.id}
              class="flex h-full w-full min-w-0 items-start gap-2 py-1.5"
            >
              <span class="mt-0.5">
                <BlockIcon kind={entry.kind} size={14} />
              </span>
              <Show
                when={renaming() === entry.id}
                fallback={
                  <span class="flex min-w-0 flex-col">
                    <span class="truncate text-row text-text">{displayTitle(entry)}</span>
                    <span class="truncate text-meta text-muted">
                      {relativeTime(new Date(entry.updated_at))}
                    </span>
                  </span>
                }
              >
                <input
                  ref={(input) =>
                    requestAnimationFrame(() => {
                      input.focus();
                      input.select();
                    })
                  }
                  aria-label={t("Title")}
                  value={entry.title}
                  class={`${field} h-6 w-full text-row`}
                  onClick={(event) => event.stopPropagation()}
                  onKeyDown={(event) => {
                    // The list's own keys (j, k, Enter…) must not fire while typing.
                    event.stopPropagation();
                    if (event.key === "Enter") void rename(entry, event.currentTarget.value);
                    if (event.key === "Escape") setRenaming(null);
                  }}
                  onBlur={(event) => void rename(entry, event.currentTarget.value)}
                />
              </Show>
            </div>
          )}
        />
      </RowMenu>
    </div>
  );
}
