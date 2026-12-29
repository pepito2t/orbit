import { DropdownMenu } from "@kobalte/core/dropdown-menu";
import Calendar from "lucide-solid/icons/calendar";
import CircleCheck from "lucide-solid/icons/circle-check";
import Ellipsis from "lucide-solid/icons/ellipsis";
import ListChecks from "lucide-solid/icons/list-checks";
import Plus from "lucide-solid/icons/plus";
import {
  createEffect,
  createMemo,
  createResource,
  createSignal,
  For,
  type JSX,
  Match,
  Show,
  Switch,
} from "solid-js";
import { commands, type KanbanCard_Serialize, type KanbanContent_Serialize } from "../bindings";
import { t } from "../i18n";
import { Avatar } from "../ui/Avatar";
import { Chip } from "../ui/Chip";
import { ConfirmDialog } from "../ui/ConfirmDialog";
import { EmptyState, ErrorState, SkeletonRows } from "../ui/Feedback";
import { field, iconButton, menuContent, menuItem, NO_TEXT_ASSIST } from "../ui/inputs";
import { KanbanBoard } from "../ui/KanbanBoard";
import { RowMenu } from "../ui/RowMenu";
import { loadState } from "./blocks";
import { openExternal } from "./links";
import { NameDialog } from "./NameDialog";
import { focusPaneElement, showError } from "./state";
import { TrelloCardDialog } from "./TrelloCardDialog";
import {
  cardToOpen,
  formatCardDue,
  labelColor,
  moveCard,
  replaceCard,
  setCardToOpen,
} from "./trello";

/** A Trello board's open lists as kanban columns. `refresh` changing reads it from Trello again. */
export function TrelloBoard(props: {
  account: string;
  board: string;
  refresh: number;
  onLoaded?: () => void;
}): JSX.Element {
  const [content, { mutate, refetch }] = createResource(
    () => ({ account: props.account, board: props.board, refresh: props.refresh }),
    ({ account, board, refresh }) => commands.trelloBoard(account, board, refresh > 0),
  );
  const [adding, setAdding] = createSignal<string | null>(null);
  const [addingList, setAddingList] = createSignal(false);
  const [openCard, setOpenCard] = createSignal<string | null>(null);
  const [renaming, setRenaming] = createSignal<{ id: string; name: string } | null>(null);
  const [archiving, setArchiving] = createSignal<{ id: string; name: string } | null>(null);

  createEffect(() => {
    if (content.state === "ready") props.onLoaded?.();
  });

  createEffect(() => {
    const wanted = cardToOpen();
    if (wanted?.board !== props.board) return;
    setOpenCard(wanted.card);
    setCardToOpen(null);
  });

  const columns = createMemo(() => {
    const current = content.error ? undefined : content.latest;
    return (current?.columns ?? []).map((column) => ({
      id: column.id,
      label: column.name,
      items: current?.cards.filter((card) => card.column_id === column.id) ?? [],
    }));
  });

  /**
   * Applies `change` at once; if Trello refuses it, says so and reads the board again rather
   * than restoring a snapshot a later change may have outdated.
   */
  const optimistic = async (
    next: KanbanContent_Serialize,
    write: () => Promise<(current: KanbanContent_Serialize) => KanbanContent_Serialize>,
    failure: string,
  ) => {
    mutate(next);
    try {
      const settle = await write();
      mutate((current) => (current ? settle(current) : current));
    } catch (error) {
      showError(error, failure);
      void refetch();
    }
  };

  const move = (card: KanbanCard_Serialize, column: string, index: number) => {
    const current = content.latest;
    const moved = current && moveCard(current, card.id, column, index);
    if (!moved) return;
    void optimistic(
      moved.content,
      async () => {
        const pos = await commands.trelloMoveCard(
          props.account,
          props.board,
          card.id,
          column,
          moved.positions,
          index,
        );
        return (now) => ({
          ...now,
          cards: now.cards.map((entry) => (entry.id === card.id ? { ...entry, pos } : entry)),
        });
      },
      t("Couldn't move the card."),
    );
  };

  const setDueComplete = (card: KanbanCard_Serialize, complete: boolean) => {
    const current = content.latest;
    if (!current) return;
    void optimistic(
      {
        ...current,
        cards: current.cards.map((entry) =>
          entry.id === card.id ? { ...entry, due_complete: complete } : entry,
        ),
      },
      async () => {
        await commands.trelloSetDueComplete(props.account, props.board, card.id, complete);
        return (now) => now;
      },
      t("Couldn't update the card."),
    );
  };

  const create = async (column: string, title: string) => {
    try {
      const card = await commands.trelloCreateCard(props.account, props.board, column, title, null);
      mutate((current) => (current ? { ...current, cards: [...current.cards, card] } : current));
    } catch (error) {
      showError(error, t("Couldn't add the card."));
    }
  };

  const archiveCard = (card: KanbanCard_Serialize) => {
    const current = content.latest;
    if (!current) return;
    void optimistic(
      { ...current, cards: current.cards.filter((entry) => entry.id !== card.id) },
      async () => {
        await commands.trelloUpdateCard(props.account, props.board, card.id, { archived: true });
        return (now) => now;
      },
      t("Couldn't archive the card."),
    );
  };

  const createList = async (name: string) => {
    setAddingList(false);
    try {
      const column = await commands.trelloCreateList(props.account, props.board, name);
      mutate((current) =>
        current ? { ...current, columns: [...current.columns, column] } : current,
      );
    } catch (error) {
      showError(error, t("Couldn't add the list."));
    }
  };

  const renameList = (id: string, name: string) => {
    const current = content.latest;
    if (!current) return;
    void optimistic(
      {
        ...current,
        columns: current.columns.map((column) => (column.id === id ? { ...column, name } : column)),
      },
      async () => {
        await commands.trelloRenameList(props.account, props.board, id, name);
        return (now) => now;
      },
      t("Couldn't rename the list."),
    );
  };

  const archiveList = (id: string) => {
    const current = content.latest;
    if (!current) return;
    void optimistic(
      {
        ...current,
        columns: current.columns.filter((column) => column.id !== id),
        cards: current.cards.filter((card) => card.column_id !== id),
      },
      async () => {
        await commands.trelloArchiveList(props.account, props.board, id);
        return (now) => now;
      },
      t("Couldn't archive the list."),
    );
  };

  const cardById = (id: string) => content.latest?.cards.find((card) => card.id === id);

  return (
    <Switch>
      <Match when={loadState(content, refetch).error}>
        {(message) => <ErrorState message={message()} onRetry={refetch} />}
      </Match>
      <Match when={content.state === "pending" && !content.latest}>
        <SkeletonRows label={t("Trello board")} />
      </Match>
      <Match when={content.latest?.columns.length === 0 && !addingList()}>
        <EmptyState
          title={t("This board has no lists.")}
          tint="task"
          action={{ label: t("Add a list"), run: () => setAddingList(true) }}
        />
      </Match>
      <Match when={content.latest}>
        <RowMenu
          class="block h-full min-h-0"
          itemsFor={(id) => {
            const card = cardById(id);
            if (!card) return [];
            return [
              [
                ...(card.due
                  ? [
                      {
                        label: card.due_complete ? t("Mark due not done") : t("Mark due complete"),
                        run: () => setDueComplete(card, !card.due_complete),
                      },
                    ]
                  : []),
                { label: t("Open card"), run: () => setOpenCard(card.id) },
                { label: t("Open in Trello"), run: () => openExternal(card.url) },
              ],
              [{ label: t("Archive card"), danger: true, run: () => archiveCard(card) }],
            ];
          }}
        >
          <KanbanBoard
            label={t("Trello board")}
            ordered
            columns={columns()}
            itemId={(card) => card.id}
            itemTitle={(card) => card.title}
            onMove={move}
            onAdd={(column) => setAdding(column.id)}
            addLabel={(list) => t("New card in {list}", { list })}
            onOpen={(card) => setOpenCard(card.id)}
            columnMenu={(column) => (
              <ColumnMenu
                name={column.label}
                onRename={() => setRenaming({ id: column.id, name: column.label })}
                onArchive={() => setArchiving({ id: column.id, name: column.label })}
              />
            )}
            after={
              <Show
                when={addingList()}
                fallback={
                  <button
                    type="button"
                    onClick={() => setAddingList(true)}
                    class="flex h-11 min-w-56 shrink-0 items-center gap-2 rounded-card border border-dashed border-border-strong px-3 text-row text-muted hover:bg-hover hover:text-text"
                  >
                    <Plus size={14} aria-hidden="true" />
                    {t("Add a list")}
                  </button>
                }
              >
                <div class="min-w-56 shrink-0 rounded-card bg-elev-1 p-2">
                  <NewName
                    label={t("List name")}
                    onCreate={(name) => void createList(name)}
                    onCancel={() => setAddingList(false)}
                  />
                </div>
              </Show>
            }
            renderCard={(card) => (
              <TrelloCard
                card={card}
                onToggleDue={() => setDueComplete(card, !card.due_complete)}
              />
            )}
            columnFooter={(column) => (
              <Show when={adding() === column.id}>
                <NewName
                  label={t("Card title")}
                  onCreate={(title) => void create(column.id, title)}
                  onCancel={() => setAdding(null)}
                />
              </Show>
            )}
          />
        </RowMenu>
        <TrelloCardDialog
          account={props.account}
          board={props.board}
          cardId={openCard()}
          content={content.latest as KanbanContent_Serialize}
          onClose={() => setOpenCard(null)}
          onCardChange={(card) =>
            mutate((current) => (current ? replaceCard(current, card) : current))
          }
          onArchived={(id) =>
            mutate((current) =>
              current
                ? { ...current, cards: current.cards.filter((card) => card.id !== id) }
                : current,
            )
          }
        />
        <NameDialog
          open={renaming() !== null}
          title={t("Rename list")}
          initial={renaming()?.name ?? ""}
          onClose={() => setRenaming(null)}
          onSubmit={(name) => {
            const list = renaming();
            if (list && name !== list.name) renameList(list.id, name);
          }}
        />
        <ConfirmDialog
          open={archiving() !== null}
          title={t("Archive list")}
          message={t("“{list}” and its cards leave the board. You can restore them in Trello.", {
            list: archiving()?.name ?? "",
          })}
          confirmLabel={t("Archive")}
          danger
          onConfirm={() => {
            const list = archiving();
            setArchiving(null);
            if (list) archiveList(list.id);
          }}
          onCancel={() => setArchiving(null)}
        />
      </Match>
    </Switch>
  );
}

function ColumnMenu(props: {
  name: string;
  onRename: () => void;
  onArchive: () => void;
}): JSX.Element {
  return (
    <DropdownMenu>
      <DropdownMenu.Trigger
        aria-label={t("Actions for {list}", { list: props.name })}
        title={t("List actions")}
        class={`${iconButton} size-6 shrink-0`}
      >
        <Ellipsis size={14} />
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        {/* Keys stay in the menu: the board under it would take Enter and the arrows. */}
        <DropdownMenu.Content class={menuContent} onKeyDown={(event) => event.stopPropagation()}>
          <DropdownMenu.Item class={menuItem} onSelect={props.onRename}>
            {t("Rename list")}
          </DropdownMenu.Item>
          <DropdownMenu.Item class={`${menuItem} text-danger`} onSelect={props.onArchive}>
            {t("Archive list")}
          </DropdownMenu.Item>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu>
  );
}

function TrelloCard(props: { card: KanbanCard_Serialize; onToggleDue: () => void }): JSX.Element {
  const due = () => (props.card.due ? formatCardDue(props.card) : null);
  return (
    <>
      <span class="line-clamp-2">{props.card.title}</span>
      <Show
        when={
          props.card.labels.length > 0 ||
          props.card.due ||
          props.card.checklist ||
          props.card.members.length > 0
        }
      >
        <span class="flex flex-wrap items-center gap-1.5 text-meta font-normal text-muted">
          <Show when={due()}>
            {(shown) => (
              <button
                type="button"
                title={props.card.due_complete ? t("Mark due not done") : t("Mark due complete")}
                aria-pressed={props.card.due_complete}
                onPointerDown={(event) => event.stopPropagation()}
                onClick={(event) => {
                  event.stopPropagation();
                  props.onToggleDue();
                }}
                class="flex items-center gap-1 rounded-key hover:text-text aria-pressed:text-success"
                classList={{ "text-danger": shown().overdue }}
              >
                <Show
                  when={props.card.due_complete}
                  fallback={<Calendar size={12} aria-hidden="true" />}
                >
                  <CircleCheck size={12} aria-hidden="true" />
                </Show>
                {shown().label}
              </button>
            )}
          </Show>
          <Show when={props.card.checklist}>
            {(checklist) => (
              <span
                class="flex items-center gap-1 font-mono text-mono tabular-nums"
                classList={{ "text-success": checklist()[0] === checklist()[1] }}
                title={t("Checklist")}
              >
                <ListChecks size={12} aria-hidden="true" />
                {checklist()[0]}/{checklist()[1]}
              </span>
            )}
          </Show>
          <For each={props.card.labels.filter((label) => label.name || label.color).slice(0, 3)}>
            {(label) => <Chip color={labelColor(label.color)}>{label.name || " "}</Chip>}
          </For>
          <Show when={props.card.members.length > 0}>
            <span class="ml-auto flex -space-x-1.5">
              <For each={props.card.members.slice(0, 3)}>
                {(member) => (
                  <span title={member.name} class="rounded-full ring-2 ring-elev-2">
                    <Avatar name={member.name} src={member.avatar_url} size={20} />
                  </span>
                )}
              </For>
            </span>
          </Show>
        </span>
      </Show>
    </>
  );
}

function NewName(props: {
  label: string;
  onCreate: (title: string) => void;
  onCancel: () => void;
}): JSX.Element {
  const [title, setTitle] = createSignal("");
  return (
    <input
      {...NO_TEXT_ASSIST}
      ref={(input) => queueMicrotask(() => input.focus())}
      aria-label={props.label}
      placeholder={props.label}
      value={title()}
      onInput={(event) => setTitle(event.currentTarget.value)}
      onKeyDown={(event) => {
        event.stopPropagation();
        if (event.key === "Escape") {
          props.onCancel();
          focusPaneElement();
        }
        if (event.key === "Enter" && title().trim()) {
          const name = title().trim();
          setTitle("");
          props.onCreate(name);
        }
      }}
      onBlur={() => {
        if (!title().trim()) props.onCancel();
      }}
      class={`${field} w-full shrink-0`}
    />
  );
}
