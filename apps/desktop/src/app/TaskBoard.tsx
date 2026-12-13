import Calendar from "lucide-solid/icons/calendar";
import { createMemo, createSignal, For, type JSX, Show } from "solid-js";
import { commands, type TaskStatus } from "../bindings";
import { t } from "../i18n";
import { KanbanBoard } from "../ui/KanbanBoard";
import { displayTitle, notifyDataChanged } from "./blocks";
import { createTaskIn } from "./CreateDialog";
import type { BlockSummary } from "./summaries";
import { TagPill } from "./tags";
import { columns } from "./task-order";
import { formatDue, PriorityIcon, StatusIcon } from "./tasks";

interface TaskBoardProps {
  tasks: readonly BlockSummary[];
  onOpen: (summary: BlockSummary, inNewPane: boolean) => void;
}

export { BOARD_KEYS } from "../ui/KanbanBoard";

/** Orbit's tasks on the kanban: one column per status. */
export function TaskBoard(props: TaskBoardProps): JSX.Element {
  const board = createMemo(() =>
    columns(props.tasks).map((entry) => ({
      id: entry.status.value,
      label: entry.status.label,
      icon: <StatusIcon status={entry.status.value} size={14} dashed />,
      items: entry.tasks,
    })),
  );
  const [moveError, setMoveError] = createSignal(false);

  const move = async (task: BlockSummary, status: string) => {
    try {
      await commands.setTaskStatus(task.block.id, status as TaskStatus);
      setMoveError(false);
      notifyDataChanged();
    } catch (error) {
      console.error("set_task_status failed", error);
      setMoveError(true);
    }
  };

  return (
    <div class="relative h-full min-h-0">
      <KanbanBoard
        label={t("Task board")}
        columns={board()}
        itemId={(task) => task.block.id}
        itemTitle={(task) => displayTitle(task.block)}
        onMove={(task, status) => void move(task, status)}
        onAdd={(column) => createTaskIn(column.id as TaskStatus)}
        addLabel={(status) => t("New task in {status}", { status })}
        onOpen={props.onOpen}
        renderCard={(task) => (
          <>
            <span class="line-clamp-2">{displayTitle(task.block)}</span>
            <Show when={task.priority === "urgent" || task.due || task.tags.length > 0}>
              <span class="flex flex-wrap items-center gap-1.5 text-meta font-normal text-muted">
                <Show when={task.priority === "urgent"}>
                  <PriorityIcon priority={task.priority} size={13} />
                </Show>
                <Show when={task.due}>
                  {(due) => (
                    <span
                      class="flex items-center gap-1"
                      classList={{ "text-danger": formatDue(due()).overdue }}
                    >
                      <Calendar size={12} aria-hidden="true" />
                      {formatDue(due()).label}
                    </span>
                  )}
                </Show>
                <For each={task.tags.slice(0, 3)}>{(tag) => <TagPill tag={tag} />}</For>
              </span>
            </Show>
          </>
        )}
      />
      <Show when={moveError()}>
        <p role="alert" class="absolute right-3.5 bottom-3.5 text-meta text-danger">
          {t("Couldn't move the task.")}
        </p>
      </Show>
    </div>
  );
}
