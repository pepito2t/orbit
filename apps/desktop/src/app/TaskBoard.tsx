import { createMemo, createSignal, createUniqueId, For, type JSX, Show } from "solid-js";
import { commands, type TaskStatus } from "../bindings";
import { displayTitle, notifyDataChanged } from "./blocks";
import type { BlockSummary } from "./summaries";
import { TagPill } from "./tags";
import { columns } from "./task-order";
import { formatDue, PriorityIcon, STATUSES, StatusIcon } from "./tasks";

interface TaskBoardProps {
  tasks: readonly BlockSummary[];
  onOpen: (summary: BlockSummary, inNewPane: boolean) => void;
}

/** Keys the board handles itself; listed in the help screen. */
export const BOARD_KEYS = [
  { keys: ["h", "arrowleft", "l", "arrowright"], title: "Colonne précédente / suivante" },
  { keys: ["j", "arrowdown", "k", "arrowup"], title: "Carte suivante / précédente" },
  { keys: ["shift+arrowleft", "shift+arrowright"], title: "Déplacer la carte de statut" },
];

export function TaskBoard(props: TaskBoardProps): JSX.Element {
  const idPrefix = createUniqueId();
  const cardId = (id: string) => `${idPrefix}-${id}`;
  const board = createMemo(() => columns(props.tasks));
  const [selectedId, setSelectedId] = createSignal<string | null>(null);
  const [moveError, setMoveError] = createSignal(false);

  const position = createMemo(() => {
    const id = selectedId();
    for (const [column, entry] of board().entries()) {
      const row = entry.tasks.findIndex((task) => task.block.id === id);
      if (row !== -1) return { column, row };
    }
    const first = board().findIndex((entry) => entry.tasks.length > 0);
    return { column: Math.max(0, first), row: 0 };
  });
  const selected = () => board()[position().column]?.tasks[position().row];

  const selectAt = (column: number, row: number) => {
    const entry = board()[column];
    if (!entry || entry.tasks.length === 0) return;
    const task = entry.tasks[Math.max(0, Math.min(entry.tasks.length - 1, row))];
    if (task) {
      setSelectedId(task.block.id);
      document.getElementById(cardId(task.block.id))?.scrollIntoView({ block: "nearest" });
    }
  };

  /** Next column (in `direction`) that has cards, so arrows never land on an empty column. */
  const nextFilledColumn = (from: number, direction: number) => {
    for (
      let column = from + direction;
      column >= 0 && column < board().length;
      column += direction
    ) {
      if ((board()[column]?.tasks.length ?? 0) > 0) return column;
    }
    return from;
  };

  const move = async (task: BlockSummary, status: TaskStatus) => {
    try {
      setSelectedId(task.block.id);
      await commands.setTaskStatus(task.block.id, status);
      setMoveError(false);
      notifyDataChanged();
    } catch (error) {
      console.error("set_task_status failed", error);
      setMoveError(true);
    }
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    const { column, row } = position();
    const task = selected();
    const horizontal: Record<string, number> = { ArrowLeft: -1, h: -1, ArrowRight: 1, l: 1 };
    const vertical: Record<string, number> = { ArrowUp: -1, k: -1, ArrowDown: 1, j: 1 };
    if (event.key === "Enter" && task) {
      event.preventDefault();
      props.onOpen(task, event.shiftKey);
    } else if (event.shiftKey && (event.key === "ArrowLeft" || event.key === "ArrowRight")) {
      event.preventDefault();
      const target = STATUSES[column + (event.key === "ArrowLeft" ? -1 : 1)];
      if (task && target) void move(task, target.value);
    } else if (!event.shiftKey && horizontal[event.key] !== undefined) {
      event.preventDefault();
      selectAt(nextFilledColumn(column, horizontal[event.key] ?? 0), row);
    } else if (!event.shiftKey && vertical[event.key] !== undefined) {
      event.preventDefault();
      selectAt(column, row + (vertical[event.key] ?? 0));
    }
  };

  return (
    <div
      role="listbox"
      tabIndex={0}
      data-autofocus
      aria-label="Kanban des tâches"
      aria-activedescendant={selected() ? cardId(selected()?.block.id ?? "") : undefined}
      onKeyDown={onKeyDown}
      class="group flex h-full min-h-0 gap-3 overflow-x-auto p-3 outline-none"
    >
      <For each={board()}>
        {(entry) => (
          <section
            aria-label={entry.status.label}
            onDragOver={(event) => event.preventDefault()}
            onDrop={(event) => {
              event.preventDefault();
              const id = event.dataTransfer?.getData("text/plain");
              const task = props.tasks.find((candidate) => candidate.block.id === id);
              if (task) void move(task, entry.status.value);
            }}
            class="flex w-64 shrink-0 flex-col gap-2 rounded-lg bg-elev-1 p-2"
          >
            <h3 class="flex items-center gap-1.5 px-1 text-xs font-medium text-muted">
              <StatusIcon status={entry.status.value} size={13} />
              {entry.status.label}
              <span>{entry.tasks.length}</span>
            </h3>
            <div class="flex min-h-0 flex-col gap-2 overflow-y-auto">
              <For each={entry.tasks}>
                {(task) => (
                  // biome-ignore lint/a11y: cards stay unfocusable; the board owns focus and keys
                  <div
                    id={cardId(task.block.id)}
                    role="option"
                    aria-selected={selected()?.block.id === task.block.id}
                    aria-label={`${displayTitle(task.block)}, ${entry.status.label}`}
                    draggable={true}
                    onDragStart={(event) =>
                      event.dataTransfer?.setData("text/plain", task.block.id)
                    }
                    onClick={(event) => {
                      setSelectedId(task.block.id);
                      if (event.shiftKey) props.onOpen(task, true);
                    }}
                    onDblClick={() => props.onOpen(task, false)}
                    class="flex cursor-default flex-col gap-2 rounded-md border border-border bg-bg p-2.5 aria-selected:border-muted group-focus:aria-selected:border-accent"
                  >
                    <span class="line-clamp-2">{displayTitle(task.block)}</span>
                    <span class="flex flex-wrap items-center gap-1.5 text-xs text-muted">
                      <PriorityIcon priority={task.priority} size={13} />
                      <Show when={task.due}>
                        {(due) => (
                          <span classList={{ "text-danger": formatDue(due()).overdue }}>
                            {formatDue(due()).label}
                          </span>
                        )}
                      </Show>
                      <For each={task.tags.slice(0, 3)}>{(tag) => <TagPill tag={tag} />}</For>
                    </span>
                  </div>
                )}
              </For>
            </div>
          </section>
        )}
      </For>
      <Show when={moveError()}>
        <p role="alert" class="self-end text-xs text-danger">
          Le déplacement a échoué.
        </p>
      </Show>
    </div>
  );
}
