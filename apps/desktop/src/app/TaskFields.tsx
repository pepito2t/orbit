import { DropdownMenu } from "@kobalte/core/dropdown-menu";
import AlarmClock from "lucide-solid/icons/alarm-clock";
import Calendar from "lucide-solid/icons/calendar";
import X from "lucide-solid/icons/x";
import { createSignal, For, type JSX, Show } from "solid-js";
import { commands, type Priority, type TaskStatus } from "../bindings";
import { locale, t } from "../i18n";
import { notifyDataChanged } from "./blocks";
import { inMinutes, nextMondayAt, todayAt, tomorrowAt } from "./reminders";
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

function formatReminder(at: string): string {
  return new Intl.DateTimeFormat(locale(), {
    weekday: "short",
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date(at));
}

/** "Remind me": quick picks, or a time of one's choosing. */
function ReminderField(props: { id: string; at: string | null }): JSX.Element {
  const [custom, setCustom] = createSignal(false);
  const setReminder = (at: Date | null) =>
    run(
      () => commands.setTaskReminder(props.id, at ? at.toISOString() : null),
      t("Reminder not changed."),
    );
  const picks = (): { label: string; at: () => Date }[] => {
    const evening = todayAt(18);
    return [
      { label: t("In 1 hour"), at: () => inMinutes(60) },
      ...(evening ? [{ label: t("This evening, 18:00"), at: () => evening }] : []),
      { label: t("Tomorrow, 9:00"), at: () => tomorrowAt(9) },
      { label: t("Next Monday, 9:00"), at: () => nextMondayAt(9) },
    ];
  };
  return (
    <>
      <DropdownMenu>
        <DropdownMenu.Trigger class={fieldButton} aria-label={t("Remind me")}>
          <AlarmClock size={14} />
          <Show when={props.at} fallback={<span>{t("Remind me")}</span>}>
            {(at) => <span class="text-text">{formatReminder(at())}</span>}
          </Show>
        </DropdownMenu.Trigger>
        <DropdownMenu.Portal>
          <DropdownMenu.Content class={menuContent}>
            <For each={picks()}>
              {(pick) => (
                <DropdownMenu.Item class={menuItem} onSelect={() => void setReminder(pick.at())}>
                  {pick.label}
                </DropdownMenu.Item>
              )}
            </For>
            <DropdownMenu.Item class={menuItem} onSelect={() => setCustom(true)}>
              {t("Pick a time…")}
            </DropdownMenu.Item>
            <Show when={props.at}>
              <DropdownMenu.Item class={menuItem} onSelect={() => void setReminder(null)}>
                {t("Remove reminder")}
              </DropdownMenu.Item>
            </Show>
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu>
      <Show when={custom()}>
        <input
          type="datetime-local"
          aria-label={t("Reminder time")}
          ref={(input) => queueMicrotask(() => input.focus())}
          onChange={(event) => {
            const value = event.currentTarget.value;
            setCustom(false);
            if (value) void setReminder(new Date(value));
          }}
          onBlur={() => setCustom(false)}
          class="h-7 rounded-md border border-border bg-bg px-1.5 text-xs"
        />
      </Show>
    </>
  );
}

/** Status, priority, due date and tags of a task, each editable from the keyboard. */
export function TaskFields(props: { summary: BlockSummary }): JSX.Element {
  const id = () => props.summary.block.id;
  const setStatus = (status: TaskStatus) =>
    run(() => commands.setTaskStatus(id(), status), t("Status not changed."));
  const setPriority = (priority: Priority | null) =>
    run(() => commands.setTaskPriority(id(), priority), t("Priority not changed."));
  const setDue = (due: string | null) =>
    run(() => commands.setTaskDue(id(), due), t("Due date not changed."));

  return (
    <div class="flex flex-wrap items-center gap-1">
      <DropdownMenu>
        <DropdownMenu.Trigger class={fieldButton} aria-label={t("Status")}>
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
        <DropdownMenu.Trigger class={fieldButton} aria-label={t("Priority")}>
          <PriorityIcon priority={props.summary.priority} />
          <span>{priorityMeta(props.summary.priority)?.label ?? t("Priority")}</span>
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
              {t("No priority")}
            </DropdownMenu.Item>
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu>

      <label class={`${fieldButton} relative`}>
        <Calendar size={14} />
        <Show when={props.summary.due} fallback={<span>{t("Due date")}</span>}>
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
          aria-label={t("Due date")}
          value={props.summary.due ?? ""}
          onChange={(event) => void setDue(event.currentTarget.value || null)}
          class="absolute inset-0 cursor-pointer opacity-0"
        />
      </label>
      <Show when={props.summary.due}>
        <button
          type="button"
          aria-label={t("Remove due date")}
          onClick={() => void setDue(null)}
          class="flex size-6 items-center justify-center rounded text-muted hover:bg-elev-2 hover:text-text"
        >
          <X size={12} />
        </button>
      </Show>

      <ReminderField id={id()} at={props.summary.remind_at} />

      <TagPicker blockId={id()} selected={props.summary.tags} />
    </div>
  );
}
