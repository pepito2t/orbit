import Calendar from "lucide-solid/icons/calendar";
import Plus from "lucide-solid/icons/plus";
import { createMemo, createSignal, createUniqueId, For, type JSX, Show } from "solid-js";
import { commands, type TaskStatus } from "../bindings";
import { t } from "../i18n";
import { iconButton } from "../ui/inputs";
import { displayTitle, notifyDataChanged } from "./blocks";
import { createTaskIn } from "./CreateDialog";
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
  {
    keys: ["h", "arrowleft", "l", "arrowright"],
    get title() {
      return t("Previous / next column");
    },
  },
  {
    keys: ["j", "arrowdown", "k", "arrowup"],
    get title() {
      return t("Next / previous card");
    },
  },
  {
    keys: ["shift+arrowleft", "shift+arrowright"],
    get title() {
      return t("Move card to another status");
    },
  },
];

export function TaskBoard(props: TaskBoardProps): JSX.Element {
  const idPrefix = createUniqueId();
  const cardId = (id: string) => `${idPrefix}-${id}`;
  const board = createMemo(() => columns(props.tasks));
  const [selectedId, setSelectedId] = createSignal<string | null>(null);
  const [moveError, setMoveError] = createSignal(false);
  /** Pointer drag (not HTML5 drag and drop: the window takes file drops natively). */
  const [dragging, setDragging] = createSignal<{ id: string; x: number; y: number } | null>(null);
  const [overColumn, setOverColumn] = createSignal<number | null>(null);
  let pressed: { task: BlockSummary; x: number; y: number } | null = null;
  let justDragged = false;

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

  const columnAt = (x: number, y: number): number | null => {
    const found = document.elementFromPoint(x, y)?.closest<HTMLElement>("[data-board-column]");
    return found ? Number(found.dataset.boardColumn) : null;
  };
  const onPointerDown = (event: PointerEvent, task: BlockSummary) => {
    if (event.button !== 0) return;
    pressed = { task, x: event.clientX, y: event.clientY };
    (event.currentTarget as HTMLElement).setPointerCapture?.(event.pointerId);
  };
  const onPointerMove = (event: PointerEvent) => {
    if (!pressed) return;
    const moved = Math.hypot(event.clientX - pressed.x, event.clientY - pressed.y);
    if (!dragging() && moved < 6) return;
    setDragging({ id: pressed.task.block.id, x: event.clientX, y: event.clientY });
    setOverColumn(columnAt(event.clientX, event.clientY));
  };
  const endDrag = (drop: boolean) => {
    const task = pressed?.task;
    const column = overColumn();
    const wasDragging = dragging() !== null;
    pressed = null;
    setDragging(null);
    setOverColumn(null);
    if (!wasDragging) return;
    justDragged = true;
    queueMicrotask(() => {
      justDragged = false;
    });
    const target = column === null ? undefined : board()[column]?.status.value;
    if (drop && task && target && target !== (task.status ?? "todo")) void move(task, target);
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === "Escape" && dragging()) {
      event.preventDefault();
      endDrag(false);
      return;
    }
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
      aria-label={t("Task board")}
      aria-activedescendant={selected() ? cardId(selected()?.block.id ?? "") : undefined}
      onKeyDown={onKeyDown}
      class="group flex h-full min-h-0 items-start gap-3.5 overflow-x-auto p-3.5 outline-none"
    >
      <For each={board()}>
        {(entry, columnIndex) => (
          <section
            aria-label={entry.status.label}
            data-board-column={columnIndex()}
            class="flex max-h-full min-w-56 flex-1 basis-0 flex-col gap-2 rounded-card bg-elev-1 p-2"
          >
            <h3 class="flex h-7 items-center gap-2 pl-1.5 text-row font-semibold">
              <StatusIcon status={entry.status.value} size={14} />
              {entry.status.label}
              <span class="font-mono text-mono font-normal text-muted tabular-nums">
                {entry.tasks.length}
              </span>
              <button
                type="button"
                aria-label={t("New task in {status}", { status: entry.status.label })}
                title={t("New task in {status}", { status: entry.status.label })}
                onClick={() => createTaskIn(entry.status.value)}
                class={`${iconButton} ml-auto size-6`}
              >
                <Plus size={14} />
              </button>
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
                    onPointerDown={(event) => onPointerDown(event, task)}
                    onPointerMove={onPointerMove}
                    onPointerUp={() => endDrag(true)}
                    onPointerCancel={() => endDrag(false)}
                    onClick={(event) => {
                      if (justDragged) return;
                      setSelectedId(task.block.id);
                      if (event.shiftKey) props.onOpen(task, true);
                    }}
                    onDblClick={() => props.onOpen(task, false)}
                    class="flex cursor-grab touch-none flex-col gap-2 rounded-tile border border-border bg-elev-2 px-3 py-2.5 text-row font-medium select-none hover:border-border-strong aria-selected:border-border-strong group-focus:aria-selected:border-accent group-focus:aria-selected:outline-[0.5px] group-focus:aria-selected:outline-accent"
                    classList={{ "opacity-40": dragging()?.id === task.block.id }}
                  >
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
                  </div>
                )}
              </For>
              <Show
                when={
                  dragging() !== null &&
                  overColumn() === columnIndex() &&
                  !entry.tasks.some((task) => task.block.id === dragging()?.id)
                }
              >
                <div class="flex h-14 shrink-0 items-center justify-center rounded-tile border border-dashed border-border-strong text-meta text-muted">
                  {t("Drop a card here")}
                </div>
              </Show>
            </div>
          </section>
        )}
      </For>
      <Show when={dragging()}>
        {(drag) => {
          const task = () => props.tasks.find((candidate) => candidate.block.id === drag().id);
          return (
            <div
              aria-hidden="true"
              class="pointer-events-none fixed z-50 w-60 -rotate-2 rounded-tile border border-accent bg-elev-2 p-2.5 text-row font-medium shadow-menu"
              style={{ left: `${drag().x - 20}px`, top: `${drag().y - 16}px` }}
            >
              <span class="line-clamp-2">
                {task() ? displayTitle((task() as BlockSummary).block) : ""}
              </span>
            </div>
          );
        }}
      </Show>
      <Show when={moveError()}>
        <p role="alert" class="self-end text-meta text-danger">
          {t("Couldn't move the task.")}
        </p>
      </Show>
    </div>
  );
}
