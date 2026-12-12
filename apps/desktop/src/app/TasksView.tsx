import { DropdownMenu } from "@kobalte/core/dropdown-menu";
import ArrowDownUp from "lucide-solid/icons/arrow-up-down";
import Check from "lucide-solid/icons/check";
import Funnel from "lucide-solid/icons/funnel";
import Kanban from "lucide-solid/icons/kanban";
import ListIcon from "lucide-solid/icons/list";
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
import { commands } from "../bindings";
import { t } from "../i18n";
import { Avatar } from "../ui/Avatar";
import { EmptyState, ErrorState, SkeletonRows } from "../ui/Feedback";
import { menuContent, menuItem, primaryButton } from "../ui/inputs";
import { List } from "../ui/List";
import { SectionHeader } from "../ui/SectionHeader";
import { reportSelection } from "./agents";
import { AssigneeStack } from "./assignees";
import { dataVersion, displayTitle, loadState, ready } from "./blocks";
import { focusPaneIfIdle, openBlock, setCreateKind, setTaskView, taskView } from "./state";
import type { BlockSummary } from "./summaries";
import { TaskBoard } from "./TaskBoard";
import { TagPill } from "./tags";
import {
  filterByAssignee,
  knownAssignees,
  sortTasks,
  TASK_SORTS,
  type TaskSort,
  UNASSIGNED,
} from "./task-order";
import { formatDue, PriorityIcon, StatusIcon, statusMeta } from "./tasks";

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
  "flex h-6 items-center gap-1.5 rounded-key px-2 text-row text-muted hover:bg-hover hover:text-text aria-pressed:bg-selected aria-pressed:text-text";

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

  createEffect(() => {
    taskView();
    if (tasks.state === "ready" && props.focused) {
      queueMicrotask(() => focusPaneIfIdle(props.paneIndex));
    }
  });

  return (
    <div class="flex h-full min-h-0 flex-col">
      <header class="flex h-11 shrink-0 items-center gap-2 border-b border-border px-3">
        <div class="flex items-center gap-0.5 rounded-tile border border-border p-0.5">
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
            <Kanban size={14} /> {t("Kanban")}
          </button>
        </div>
        <div class="ml-auto flex items-center gap-1">
          <DropdownMenu>
            <DropdownMenu.Trigger class={headerButton} aria-label={t("Filter by assignee")}>
              <Funnel size={14} />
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
          <For each={people().slice(0, 4)}>
            {(name) => (
              <button
                type="button"
                title={name}
                aria-label={t("Only tasks of {name}", { name })}
                aria-pressed={assignee() === name}
                onClick={() => setAssignee(assignee() === name ? null : name)}
                class="rounded-full opacity-70 hover:opacity-100 aria-pressed:opacity-100 aria-pressed:ring-2 aria-pressed:ring-accent"
              >
                <Avatar name={name} size={22} />
              </button>
            )}
          </For>
        </div>
        <button type="button" onClick={() => setCreateKind("task")} class={primaryButton}>
          <Plus size={14} /> {t("New task")}
        </button>
      </header>
      <div class="min-h-0 flex-1">
        <Switch>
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
                <SectionHeader
                  as="div"
                  title={label}
                  tint="task"
                  count={sorted().filter((task) => statusMeta(task.status).label === label).length}
                  class="flex-1"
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

function TaskRow(props: { task: BlockSummary }): JSX.Element {
  return (
    <div class="flex w-full min-w-0 items-center gap-2.5">
      <StatusIcon status={props.task.status} />
      <span
        class="truncate"
        classList={{ "text-muted line-through": props.task.status === "cancelled" }}
      >
        {displayTitle(props.task.block)}
      </span>
      <span class="ml-auto flex shrink-0 items-center gap-2 text-meta text-muted">
        <For each={props.task.tags.slice(0, 2)}>{(tag) => <TagPill tag={tag} />}</For>
        <AssigneeStack names={props.task.assignees} size={18} />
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
        <Show when={props.task.priority}>
          <PriorityIcon priority={props.task.priority} size={14} />
        </Show>
      </span>
    </div>
  );
}
