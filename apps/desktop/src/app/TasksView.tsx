import { DropdownMenu } from "@kobalte/core/dropdown-menu";
import ArrowDownUp from "lucide-solid/icons/arrow-up-down";
import Check from "lucide-solid/icons/check";
import Columns3 from "lucide-solid/icons/columns-3";
import ListIcon from "lucide-solid/icons/list";
import ListFilter from "lucide-solid/icons/list-filter";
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
import { Avatar } from "../ui/Avatar";
import { EmptyState, ErrorState, SkeletonRows } from "../ui/Feedback";
import { field, iconButton, menuContent, menuItem, primaryButton } from "../ui/inputs";
import { List } from "../ui/List";
import { reportSelection } from "./agents";
import { AssigneeStack } from "./assignees";
import { dataVersion, displayTitle, loadState, ready } from "./blocks";
import { createTaskIn } from "./CreateDialog";
import { NameDialog } from "./NameDialog";
import {
  focusPaneIfIdle,
  openBlock,
  setCreateKind,
  setTaskView,
  showError,
  taskView,
} from "./state";
import type { BlockSummary } from "./summaries";
import { TaskBoard } from "./TaskBoard";
import { TrelloBoard } from "./TrelloBoard";
import { TagPill } from "./tags";
import {
  filterByAssignee,
  knownAssignees,
  sortTasks,
  TASK_SORTS,
  type TaskSort,
  UNASSIGNED,
} from "./task-order";
import { formatDue, STATUSES, StatusIcon, statusMeta } from "./tasks";
import {
  boardsByWorkspace,
  bumpTrello,
  setTaskBoard,
  taskBoard,
  trelloVersion,
  workspacesOf,
} from "./trello";

interface TasksViewProps {
  paneIndex: number;
  focused: boolean;
}

const [assignee, setAssignee] = createSignal<string | null>(null);
const [sort, setSort] = createSignal<TaskSort>("priority");

const sortLabel = (value: TaskSort) =>
  value === "priority" ? t("Priority") : value === "due" ? t("Due date") : t("Last updated");

const headerButton =
  "flex h-7 items-center gap-1.5 rounded-key px-2 text-row text-muted hover:bg-hover hover:text-text aria-expanded:bg-selected aria-expanded:text-text";

const toggleButton =
  "flex h-6.5 items-center gap-1.5 rounded-key px-2.5 text-row text-muted hover:text-text aria-pressed:bg-elev-2 aria-pressed:font-medium aria-pressed:text-text aria-pressed:shadow-card aria-pressed:ring-1 aria-pressed:ring-border";

export function TasksView(props: TasksViewProps): JSX.Element {
  const [tasks, { refetch: refetchTasks }] = createResource(dataVersion, () =>
    commands.listTaskSummaries(),
  );
  const people = createMemo(() => knownAssignees(ready(tasks) ?? []));
  const sorted = createMemo(() =>
    sortTasks(filterByAssignee(ready(tasks) ?? [], assignee()), sort()),
  );
  const [selectedId, setSelectedId] = createSignal<string | null>(null);
  const selected = createMemo(() => {
    const index = sorted().findIndex((task) => task.block.id === selectedId());
    return index === -1 ? 0 : index;
  });
  reportSelection(
    () => props.focused,
    () => {
      const block = sorted()[selected()]?.block;
      return block ? { id: block.id, title: displayTitle(block), kind: block.kind } : null;
    },
  );
  const open = (task: BlockSummary, inNewPane: boolean) =>
    openBlock(task.block.id, inNewPane, props.paneIndex);

  const [trelloBoards] = createResource(trelloVersion, async () => {
    const status = await commands.trelloStatus();
    return status.account ? commands.trelloBoards() : null;
  });
  /** The Trello board on the kanban, if the remembered one is still there. */
  const trelloBoard = createMemo(() =>
    taskView() === "board"
      ? (ready(trelloBoards) ?? []).find((board) => board.id === taskBoard())
      : undefined,
  );
  const [refresh, setRefresh] = createSignal(0);

  createEffect(() => {
    taskView();
    if (tasks.state === "ready" && props.focused) {
      queueMicrotask(() => focusPaneIfIdle(props.paneIndex));
    }
  });

  return (
    <div class="flex h-full min-h-0 flex-col">
      <header class="flex h-11 shrink-0 items-center gap-2 border-b border-border px-3">
        <div class="flex items-center gap-0.5 rounded-tile bg-hover p-0.5">
          <button
            type="button"
            aria-pressed={taskView() === "list"}
            title={t("List")}
            onClick={() => setTaskView("list")}
            class={toggleButton}
          >
            <ListIcon size={14} /> {t("List")}
          </button>
          <button
            type="button"
            aria-pressed={taskView() === "board"}
            title={t("Kanban")}
            onClick={() => setTaskView("board")}
            class={toggleButton}
          >
            <Columns3 size={14} /> {t("Kanban")}
          </button>
        </div>
        <Show when={taskView() === "board" && ready(trelloBoards)}>
          <BoardPicker boards={ready(trelloBoards) ?? []} current={trelloBoard()?.id ?? null} />
        </Show>
        <Show when={trelloBoard()}>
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
        <div class="ml-auto flex items-center gap-1" classList={{ hidden: !!trelloBoard() }}>
          <DropdownMenu>
            <DropdownMenu.Trigger class={headerButton} aria-label={t("Filter by assignee")}>
              <ListFilter size={14} />
              {assignee() === null
                ? t("Filter")
                : assignee() === UNASSIGNED
                  ? t("Unassigned")
                  : assignee()}
            </DropdownMenu.Trigger>
            <DropdownMenu.Portal>
              <DropdownMenu.Content class={menuContent}>
                <DropdownMenu.Item class={menuItem} onSelect={() => setAssignee(null)}>
                  <span class="flex-1">{t("Everyone")}</span>
                  <Show when={assignee() === null}>
                    <Check size={14} class="text-accent" />
                  </Show>
                </DropdownMenu.Item>
                <DropdownMenu.Item class={menuItem} onSelect={() => setAssignee(UNASSIGNED)}>
                  <span class="flex-1">{t("Unassigned")}</span>
                  <Show when={assignee() === UNASSIGNED}>
                    <Check size={14} class="text-accent" />
                  </Show>
                </DropdownMenu.Item>
                <For each={people()}>
                  {(name) => (
                    <DropdownMenu.Item class={menuItem} onSelect={() => setAssignee(name)}>
                      <Avatar name={name} size={16} />
                      <span class="flex-1 truncate">{name}</span>
                      <Show when={assignee() === name}>
                        <Check size={14} class="text-accent" />
                      </Show>
                    </DropdownMenu.Item>
                  )}
                </For>
              </DropdownMenu.Content>
            </DropdownMenu.Portal>
          </DropdownMenu>
          <DropdownMenu>
            <DropdownMenu.Trigger class={headerButton} aria-label={t("Sort tasks")}>
              <ArrowDownUp size={14} />
              {sortLabel(sort())}
            </DropdownMenu.Trigger>
            <DropdownMenu.Portal>
              <DropdownMenu.Content class={menuContent}>
                <For each={TASK_SORTS}>
                  {(value) => (
                    <DropdownMenu.Item class={menuItem} onSelect={() => setSort(value)}>
                      <span class="flex-1">{sortLabel(value)}</span>
                      <Show when={sort() === value}>
                        <Check size={14} class="text-accent" />
                      </Show>
                    </DropdownMenu.Item>
                  )}
                </For>
              </DropdownMenu.Content>
            </DropdownMenu.Portal>
          </DropdownMenu>
          <Show when={taskView() === "board"}>
            <span class="ml-1.5 flex -space-x-1.5">
              <For each={people().slice(0, 4)}>
                {(name) => (
                  <button
                    type="button"
                    title={name}
                    aria-label={t("Only tasks of {name}", { name })}
                    aria-pressed={assignee() === name}
                    onClick={() => setAssignee(assignee() === name ? null : name)}
                    class="rounded-full ring-2 ring-bg hover:z-10 aria-pressed:z-10 aria-pressed:ring-accent"
                  >
                    <Avatar name={name} size={22} />
                  </button>
                )}
              </For>
            </span>
          </Show>
        </div>
        <Show when={!trelloBoard()}>
          <button
            type="button"
            onClick={() => setCreateKind("task")}
            class={`${primaryButton} ml-2`}
          >
            {t("New task")}
          </button>
        </Show>
      </header>
      <div class="min-h-0 flex-1">
        <Switch>
          <Match when={trelloBoard()}>
            {(board) => <TrelloBoard board={board().id} refresh={refresh()} />}
          </Match>
          <Match when={taskView() === "board" && loadState(tasks, refetchTasks).error}>
            {(message) => <ErrorState message={message()} onRetry={refetchTasks} />}
          </Match>
          <Match when={taskView() === "board" && tasks.state === "pending"}>
            <SkeletonRows label={t("Tasks")} />
          </Match>
          <Match when={taskView() === "board"}>
            <TaskBoard tasks={sorted()} onOpen={open} />
          </Match>
          <Match when={taskView() === "list"}>
            <List
              items={sorted()}
              {...loadState(tasks, refetchTasks)}
              label={t("Tasks")}
              selectedIndex={selected()}
              onSelect={(index) => setSelectedId(sorted()[index]?.block.id ?? null)}
              onOpen={(index, inNewPane) => {
                const task = sorted()[index];
                if (task) open(task, inNewPane);
              }}
              sectionOf={(task) => statusMeta(task.status).label}
              renderSection={(label) => (
                <StatusSection
                  label={label}
                  count={sorted().filter((task) => statusMeta(task.status).label === label).length}
                />
              )}
              empty={
                <Show when={tasks.state === "ready"}>
                  <EmptyState
                    title={assignee() === null ? t("No tasks yet.") : t("No tasks match.")}
                    tint="task"
                  />
                </Show>
              }
              renderRow={(task) => <TaskRow task={task} />}
            />
          </Match>
        </Switch>
      </div>
    </div>
  );
}

/** Which board the kanban shows: Orbit's tasks, or a Trello board grouped by workspace. */
function BoardPicker(props: {
  boards: readonly KanbanBoard_Serialize[];
  current: string | null;
}): JSX.Element {
  const name = () =>
    props.boards.find((board) => board.id === props.current)?.name ?? t("Orbit tasks");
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
            <DropdownMenu.Item class={menuItem} onSelect={() => setTaskBoard(null)}>
              <span class="flex-1">{t("Orbit tasks")}</span>
              <Show when={props.current === null}>
                <Check size={14} class="text-accent" />
              </Show>
            </DropdownMenu.Item>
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
            <DropdownMenu.Separator class="my-1 border-border" />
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

/** A status group of the list: its dot, name and count, and a "+" that adds a task to it. */
function StatusSection(props: { label: string; count: number }): JSX.Element {
  const status = () => STATUSES.find((entry) => entry.label === props.label) ?? statusMeta(null);
  return (
    <div class="flex flex-1 items-center gap-2 px-1 normal-case">
      <span aria-hidden="true" class={`size-1.5 rounded-full bg-current ${status().colorClass}`} />
      <span class="text-meta font-semibold tracking-wide text-muted">{props.label}</span>
      <span class="font-mono text-mono text-faint tabular-nums">{props.count}</span>
      <button
        type="button"
        aria-label={t("New task in {status}", { status: props.label })}
        title={t("New task in {status}", { status: props.label })}
        onClick={() => createTaskIn(status().value)}
        class={`${iconButton} ml-auto size-6`}
      >
        <Plus size={14} />
      </button>
    </div>
  );
}

function TaskRow(props: { task: BlockSummary }): JSX.Element {
  return (
    <div class="flex w-full min-w-0 items-center gap-2.5">
      <StatusIcon status={props.task.status} dashed />
      <span
        class="truncate text-body"
        classList={{ "text-muted": props.task.status === "cancelled" }}
      >
        {displayTitle(props.task.block)}
      </span>
      <span class="ml-auto flex shrink-0 items-center gap-2 text-meta text-muted">
        <For each={props.task.tags.slice(0, 2)}>{(tag) => <TagPill tag={tag} />}</For>
        <Show when={props.task.due}>
          {(due) => (
            <span
              class="font-mono text-mono tabular-nums"
              classList={{ "text-danger": formatDue(due()).overdue }}
            >
              {formatDue(due()).label}
            </span>
          )}
        </Show>
        <AssigneeStack names={props.task.assignees} size={20} />
      </span>
    </div>
  );
}
