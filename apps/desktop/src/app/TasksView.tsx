import { DropdownMenu } from "@kobalte/core/dropdown-menu";
import Check from "lucide-solid/icons/check";
import Plus from "lucide-solid/icons/plus";
import RefreshCw from "lucide-solid/icons/refresh-cw";
import SquareKanban from "lucide-solid/icons/square-kanban";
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
import { commands, type KanbanBoard_Serialize } from "../bindings";
import { t } from "../i18n";
import { EmptyState, ErrorState, SkeletonRows } from "../ui/Feedback";
import { field, iconButton, menuContent, menuItem } from "../ui/inputs";
import { loadState, ready } from "./blocks";
import { NameDialog } from "./NameDialog";
import { focusPaneIfIdle, showError } from "./state";
import { TrelloBoard } from "./TrelloBoard";
import {
  boardsByWorkspace,
  bumpTrello,
  openTrelloSettings,
  setTaskBoard,
  taskBoard,
  trelloVersion,
  workspacesOf,
} from "./trello";

interface TasksViewProps {
  paneIndex: number;
  focused: boolean;
}

const headerButton =
  "flex h-7 items-center gap-1.5 rounded-key px-2 text-row text-muted hover:bg-hover hover:text-text aria-expanded:bg-selected aria-expanded:text-text";

/** Tasks are Trello cards (ADR 0071): the picked board's kanban, or a way to connect Trello. */
export function TasksView(props: TasksViewProps): JSX.Element {
  /** The user's boards; `null` while Trello isn't connected. */
  const [boards, { refetch }] = createResource(trelloVersion, async () => {
    const status = await commands.trelloStatus();
    return status.account ? commands.trelloBoards() : null;
  });
  /** The remembered board while it still exists, else the first one. */
  const board = createMemo(() => {
    const all = ready(boards) ?? [];
    return all.find((entry) => entry.id === taskBoard()) ?? all[0];
  });
  const [refresh, setRefresh] = createSignal(0);

  const focusWhenIdle = () => {
    if (props.focused) queueMicrotask(() => focusPaneIfIdle(props.paneIndex));
  };
  createEffect(() => {
    if (boards.state === "ready") focusWhenIdle();
  });

  return (
    <div class="flex h-full min-h-0 flex-col">
      <header class="flex h-11 shrink-0 items-center gap-2 border-b border-border px-3">
        <Show when={ready(boards)}>
          {(all) => <BoardPicker boards={all()} current={board()?.id ?? null} />}
        </Show>
        <Show when={board()}>
          <button
            type="button"
            aria-label={t("Refresh from Trello")}
            title={t("Refresh from Trello")}
            onClick={() => setRefresh((count) => count + 1)}
            class={`${iconButton} size-7`}
          >
            <RefreshCw size={14} />
          </button>
        </Show>
      </header>
      <div class="min-h-0 flex-1">
        <Switch>
          <Match when={loadState(boards, refetch).error}>
            {(message) => <ErrorState message={message()} onRetry={refetch} />}
          </Match>
          <Match when={ready(boards) === undefined}>
            <SkeletonRows label={t("Tasks")} />
          </Match>
          <Match when={ready(boards) === null}>
            <EmptyState
              title={t("Your tasks live in Trello.")}
              message={t("Connect Trello to see your boards and add cards from Orbit.")}
              tint="task"
              action={{ label: t("Connect Trello"), run: openTrelloSettings }}
            />
          </Match>
          <Match when={board()}>
            {(shown) => (
              <TrelloBoard board={shown().id} refresh={refresh()} onLoaded={focusWhenIdle} />
            )}
          </Match>
          <Match when={true}>
            <EmptyState
              title={t("No boards yet.")}
              message={t("Create one from the board menu.")}
              tint="task"
            />
          </Match>
        </Switch>
      </div>
    </div>
  );
}

/** Which Trello board Tasks shows, grouped by workspace, and a way to create one. */
function BoardPicker(props: {
  boards: readonly KanbanBoard_Serialize[];
  current: string | null;
}): JSX.Element {
  const name = () => props.boards.find((board) => board.id === props.current)?.name ?? t("Board");
  const [creating, setCreating] = createSignal(false);
  const [workspace, setWorkspace] = createSignal("");
  const create = async (boardName: string) => {
    try {
      const board = await commands.trelloCreateBoard(boardName, workspace() || null);
      setTaskBoard(board.id);
      bumpTrello();
    } catch (error) {
      showError(error, t("Couldn't create the board."));
    }
  };
  return (
    <>
      <DropdownMenu>
        <DropdownMenu.Trigger class={headerButton} aria-label={t("Board")}>
          <SquareKanban size={14} />
          <span class="max-w-48 truncate">{name()}</span>
        </DropdownMenu.Trigger>
        <DropdownMenu.Portal>
          <DropdownMenu.Content class={`${menuContent} max-h-96 overflow-y-auto`}>
            <For each={boardsByWorkspace(props.boards)}>
              {(group) => (
                <DropdownMenu.Group>
                  <DropdownMenu.GroupLabel class="px-2 pt-2 pb-1 text-label text-muted uppercase">
                    {group.workspace ?? t("Personal boards")}
                  </DropdownMenu.GroupLabel>
                  <For each={group.boards}>
                    {(board) => (
                      <DropdownMenu.Item class={menuItem} onSelect={() => setTaskBoard(board.id)}>
                        <span class="flex-1 truncate">{board.name}</span>
                        <Show when={props.current === board.id}>
                          <Check size={14} class="text-accent" />
                        </Show>
                      </DropdownMenu.Item>
                    )}
                  </For>
                </DropdownMenu.Group>
              )}
            </For>
            <Show when={props.boards.length > 0}>
              <DropdownMenu.Separator class="my-1 border-border" />
            </Show>
            <DropdownMenu.Item
              class={menuItem}
              onSelect={() => {
                setWorkspace(workspacesOf(props.boards)[0]?.id ?? "");
                setCreating(true);
              }}
            >
              <Plus size={14} />
              {t("New board…")}
            </DropdownMenu.Item>
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu>
      <NameDialog
        open={creating()}
        title={t("New board")}
        initial=""
        onClose={() => setCreating(false)}
        onSubmit={(boardName) => void create(boardName)}
      >
        <Show when={workspacesOf(props.boards).length > 0}>
          <select
            aria-label={t("Workspace")}
            value={workspace()}
            onChange={(event) => setWorkspace(event.currentTarget.value)}
            class={`${field} cursor-pointer`}
          >
            <option value="">{t("No workspace")}</option>
            <For each={workspacesOf(props.boards)}>
              {(entry) => <option value={entry.id}>{entry.name}</option>}
            </For>
          </select>
        </Show>
      </NameDialog>
    </>
  );
}
