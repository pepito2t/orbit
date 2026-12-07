import { DropdownMenu } from "@kobalte/core/dropdown-menu";
import Calendar from "lucide-solid/icons/calendar";
import X from "lucide-solid/icons/x";
import { For, type JSX, Show } from "solid-js";
import { commands, type Priority, type TaskStatus } from "../bindings";
import { notifyDataChanged } from "./blocks";
import { showError } from "./state";
import type { BlockSummary } from "./summaries";
import { TagPicker } from "./tags";
import {
  formatDue,
  PRIORITIES,
  PriorityIcon,
  priorityMeta,
  STATUSES,
  StatusIcon,
  statusMeta,
} from "./tasks";

const fieldButton =
  "flex h-7 items-center gap-1.5 rounded-md px-2 text-muted hover:bg-elev-2 hover:text-text";
const menuContent =
  "z-50 min-w-44 rounded-md border border-border bg-elev-1 p-1 shadow-lg data-[expanded]:animate-pop-in";
const menuItem =
  "flex h-7 cursor-default items-center gap-2 rounded px-2 outline-none data-[highlighted]:bg-elev-2";

async function run(action: () => Promise<unknown>, what: string): Promise<void> {
  try {
    await action();
    notifyDataChanged();
  } catch (error) {
    showError(error, what);
  }
}

/** Status, priority, due date and tags of a task, each editable from the keyboard. */
export function TaskFields(props: { summary: BlockSummary }): JSX.Element {
  const id = () => props.summary.block.id;
  const setStatus = (status: TaskStatus) =>
    run(() => commands.setTaskStatus(id(), status), "Statut non modifié.");
  const setPriority = (priority: Priority | null) =>
    run(() => commands.setTaskPriority(id(), priority), "Priorité non modifiée.");
  const setDue = (due: string | null) =>
    run(() => commands.setTaskDue(id(), due), "Échéance non modifiée.");

  return (
    <div class="flex flex-wrap items-center gap-1">
      <DropdownMenu>
        <DropdownMenu.Trigger class={fieldButton} aria-label="Statut">
          <StatusIcon status={props.summary.status} />
          <span class="text-text">{statusMeta(props.summary.status).label}</span>
        </DropdownMenu.Trigger>
        <DropdownMenu.Portal>
          <DropdownMenu.Content class={menuContent}>
            <For each={STATUSES}>
              {(status) => (
                <DropdownMenu.Item class={menuItem} onSelect={() => void setStatus(status.value)}>
                  <StatusIcon status={status.value} />
                  {status.label}
                </DropdownMenu.Item>
              )}
            </For>
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu>

      <DropdownMenu>
        <DropdownMenu.Trigger class={fieldButton} aria-label="Priorité">
          <PriorityIcon priority={props.summary.priority} />
          <span>{priorityMeta(props.summary.priority)?.label ?? "Priorité"}</span>
        </DropdownMenu.Trigger>
        <DropdownMenu.Portal>
          <DropdownMenu.Content class={menuContent}>
            <For each={PRIORITIES}>
              {(priority) => (
                <DropdownMenu.Item
                  class={menuItem}
                  onSelect={() => void setPriority(priority.value)}
                >
                  <PriorityIcon priority={priority.value} />
                  {priority.label}
                </DropdownMenu.Item>
              )}
            </For>
            <DropdownMenu.Item class={menuItem} onSelect={() => void setPriority(null)}>
              <PriorityIcon priority={null} />
              Sans priorité
            </DropdownMenu.Item>
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu>

      <label class={`${fieldButton} relative`}>
        <Calendar size={14} />
        <Show when={props.summary.due} fallback={<span>Échéance</span>}>
          {(due) => (
            <span
              classList={{
                "text-danger": formatDue(due()).overdue,
                "text-text": !formatDue(due()).overdue,
              }}
            >
              {formatDue(due()).label}
            </span>
          )}
        </Show>
        <input
          type="date"
          aria-label="Échéance"
          value={props.summary.due ?? ""}
          onChange={(event) => void setDue(event.currentTarget.value || null)}
          class="absolute inset-0 cursor-pointer opacity-0"
        />
      </label>
      <Show when={props.summary.due}>
        <button
          type="button"
          aria-label="Retirer l'échéance"
          onClick={() => void setDue(null)}
          class="flex size-6 items-center justify-center rounded text-muted hover:bg-elev-2 hover:text-text"
        >
          <X size={12} />
        </button>
      </Show>

      <TagPicker blockId={id()} selected={props.summary.tags} />
    </div>
  );
}
