import type { BlockSummary_Serialize, DueState } from "../bindings";

/** Due-today reminders wait until this local hour; overdue ones go out right away. */
export const REMINDER_HOUR = 9;

export interface DueReminder {
  id: string;
  due: string;
  state: DueState;
}

export function localDate(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** Open tasks whose due date has come, in the user's local time. */
export function dueReminders(tasks: readonly BlockSummary_Serialize[], now: Date): DueReminder[] {
  const today = localDate(now);
  return tasks.flatMap((task): DueReminder[] => {
    const { due, status } = task;
    if (!due || status === "done" || status === "cancelled") return [];
    if (due < today) return [{ id: task.block.id, due, state: "overdue" }];
    if (due === today && now.getHours() >= REMINDER_HOUR) {
      return [{ id: task.block.id, due, state: "today" }];
    }
    return [];
  });
}
