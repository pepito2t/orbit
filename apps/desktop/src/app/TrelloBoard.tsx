import Calendar from "lucide-solid/icons/calendar";
import CircleCheck from "lucide-solid/icons/circle-check";
import ListChecks from "lucide-solid/icons/list-checks";
import {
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
import { EmptyState, ErrorState, SkeletonRows } from "../ui/Feedback";
import { field, NO_TEXT_ASSIST } from "../ui/inputs";
import { KanbanBoard } from "../ui/KanbanBoard";
import { RowMenu } from "../ui/RowMenu";
import { loadState } from "./blocks";
import { openExternal } from "./links";
import { showError } from "./state";
import { formatCardDue, labelColor, moveCard } from "./trello";

/** A Trello board's open lists as kanban columns. `refresh` changing reads it from Trello again. */
export function TrelloBoard(props: { board: string; refresh: number }): JSX.Element {
  const [content, { mutate, refetch }] = createResource(
    () => ({ board: props.board, refresh: props.refresh }),
    ({ board, refresh }) => commands.trelloBoard(board, refresh > 0),
  );
  const [adding, setAdding] = createSignal<string | null>(null);

  const columns = createMemo(() => {
    const current = content.error ? undefined : content.latest;
    return (current?.columns ?? []).map((column) => ({
      id: column.id,
      label: column.name,
      items: current?.cards.filter((card) => card.column_id === column.id) ?? [],
    }));
  });

  /** Applies `change` at once; puts the board back and says so if Trello refuses it. */
  const optimistic = async (
    next: KanbanContent_Serialize,
    write: () => Promise<(current: KanbanContent_Serialize) => KanbanContent_Serialize>,
    failure: string,
  ) => {
    const before = content.latest;
    mutate(next);
    try {
      const settle = await write();
      mutate((current) => (current ? settle(current) : current));
    } catch (error) {
      mutate(before);
      showError(error, failure);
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
        await commands.trelloSetDueComplete(props.board, card.id, complete);
        return (now) => now;
      },
      t("Couldn't update the card."),
    );
  };

  const create = async (column: string, title: string) => {
    setAdding(null);
    try {
      const card = await commands.trelloCreateCard(props.board, column, title);
      mutate((current) => (current ? { ...current, cards: [...current.cards, card] } : current));
    } catch (error) {
      showError(error, t("Couldn't add the card."));
    }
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
      <Match when={content.latest?.columns.length === 0}>
        <EmptyState title={t("This board has no lists.")} tint="task" />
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
                { label: t("Open in Trello"), run: () => openExternal(card.url) },
              ],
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
            onOpen={(card) => openExternal(card.url)}
            renderCard={(card) => (
              <TrelloCard
                card={card}
                onToggleDue={() => setDueComplete(card, !card.due_complete)}
              />
            )}
            columnFooter={(column) => (
              <Show when={adding() === column.id}>
                <NewCard
                  onCreate={(title) => void create(column.id, title)}
                  onCancel={() => setAdding(null)}
                />
              </Show>
            )}
          />
        </RowMenu>
      </Match>
    </Switch>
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
                onClick={props.onToggleDue}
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

function NewCard(props: { onCreate: (title: string) => void; onCancel: () => void }): JSX.Element {
  const [title, setTitle] = createSignal("");
  return (
    <input
      {...NO_TEXT_ASSIST}
      ref={(input) => queueMicrotask(() => input.focus())}
      aria-label={t("Card title")}
      placeholder={t("Card title")}
      value={title()}
      onInput={(event) => setTitle(event.currentTarget.value)}
      onKeyDown={(event) => {
        event.stopPropagation();
        if (event.key === "Escape") props.onCancel();
        if (event.key === "Enter" && title().trim()) props.onCreate(title().trim());
      }}
      onBlur={() => {
        if (!title().trim()) props.onCancel();
      }}
      class={`${field} w-full shrink-0`}
    />
  );
}
