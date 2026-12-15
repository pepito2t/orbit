import Code from "lucide-solid/icons/code";
import MessageSquare from "lucide-solid/icons/message-square";
import { createSignal, type JSX, type Resource, Show } from "solid-js";
import { Dynamic } from "solid-js/web";
import { type Block_Serialize, commands } from "../bindings";
import { t } from "../i18n";
import { ConfirmDialog } from "../ui/ConfirmDialog";
import { field, primaryButton } from "../ui/inputs";
import { List } from "../ui/List";
import { RowMenu } from "../ui/RowMenu";
import { forgetChat } from "./agents";
import { displayTitle, loadState, notifyDataChanged, ready } from "./blocks";
import { errorMessage } from "./errors";
import { showToast } from "./state";
import { chatGroup, shortTime } from "./time-groups";

/** Deletes a conversation for good; false when it failed (the toast says why). */
async function deleteChat(id: string): Promise<boolean> {
  try {
    await commands.deleteAgentChat(id);
    forgetChat(id);
    notifyDataChanged();
    return true;
  } catch (failure) {
    showToast(errorMessage(failure, t("Couldn't delete the conversation.")), "error");
    return false;
  }
}

/** Asks before deleting the conversation `id`, when set. */
export function DeleteChatDialog(props: { id: string | null; onClose: () => void }): JSX.Element {
  return (
    <ConfirmDialog
      open={props.id !== null}
      title={t("Delete this conversation?")}
      message={t("Its messages are removed from this device. This can't be undone.")}
      confirmLabel={t("Delete")}
      danger
      onConfirm={() => {
        const id = props.id;
        props.onClose();
        if (id) void deleteChat(id);
      }}
      onCancel={props.onClose}
    />
  );
}

/** Past conversations (or code sessions) by date: a click opens one. */
export function AgentHistory(props: {
  label: string;
  newLabel: string;
  entries: Resource<Block_Serialize[]>;
  onRetry: () => void;
  current: string | null;
  onOpen: (id: string | null) => void;
  /** Messages with words per chat id, shown after the time. */
  counts?: Record<string, number>;
  /** The section of an entry; by default its date group. */
  sectionOf?: (entry: Block_Serialize) => string;
}): JSX.Element {
  const [renaming, setRenaming] = createSignal<string | null>(null);
  const [deleting, setDeleting] = createSignal<string | null>(null);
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
        <span class="truncate">{props.newLabel}</span>
      </button>
      <RowMenu
        class="-mx-2 min-h-0 flex-1"
        itemsFor={(id) => [
          [{ label: t("Rename…"), run: () => setRenaming(id) }],
          list().find((entry) => entry.id === id)?.kind === "agent_chat"
            ? [{ label: t("Delete…"), danger: true, run: () => setDeleting(id) }]
            : [],
        ]}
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
          sectionOf={props.sectionOf ?? ((entry) => chatGroup(new Date(entry.updated_at)))}
          empty={<p class="px-4 py-2 text-xs text-muted">{t("No conversations.")}</p>}
          renderRow={(entry) => (
            <div
              data-row-key={entry.id}
              class="flex h-full w-full min-w-0 flex-col justify-center gap-0.5"
            >
              <span class="flex min-w-0 items-center gap-2">
                <Dynamic
                  component={entry.kind === "code_session" ? Code : MessageSquare}
                  size={14}
                  class="shrink-0 text-muted [[data-selected]_&]:text-accent"
                  aria-hidden="true"
                />
                <Show
                  when={renaming() === entry.id}
                  fallback={
                    <span class="truncate text-row text-muted in-data-selected:text-text">
                      {displayTitle(entry)}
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
              </span>
              <span class="truncate text-meta text-muted">
                {shortTime(new Date(entry.updated_at))}
                <Show when={props.counts?.[entry.id]}>
                  {(count) =>
                    ` · ${count() === 1 ? t("1 message") : t("{count} messages", { count: count() })}`
                  }
                </Show>
              </span>
            </div>
          )}
        />
      </RowMenu>
      <DeleteChatDialog id={deleting()} onClose={() => setDeleting(null)} />
    </div>
  );
}
