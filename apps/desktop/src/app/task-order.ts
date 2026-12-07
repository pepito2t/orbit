import type { BlockSummary } from "./summaries";
import { PRIORITIES, STATUSES } from "./tasks";

const statusRank = (summary: BlockSummary) =>
  STATUSES.findIndex((status) => status.value === (summary.status ?? "todo"));

const priorityRank = (summary: BlockSummary) => {
  const index = PRIORITIES.findIndex((priority) => priority.value === summary.priority);
  return index === -1 ? PRIORITIES.length : index;
};

/** Most urgent first, then the nearest due date, then the most recently touched. */
export function compareTasks(a: BlockSummary, b: BlockSummary): number {
  return (
    priorityRank(a) - priorityRank(b) ||
    (a.due ?? "9999").localeCompare(b.due ?? "9999") ||
    b.block.updated_at.localeCompare(a.block.updated_at)
  );
}

/** Grouped by status in workflow order, each group sorted with `compareTasks`. */
export function sortTasks(tasks: readonly BlockSummary[]): BlockSummary[] {
  return [...tasks].sort((a, b) => statusRank(a) - statusRank(b) || compareTasks(a, b));
}

export function columns(tasks: readonly BlockSummary[]) {
  return STATUSES.map((status) => ({
    status,
    tasks: tasks.filter((task) => (task.status ?? "todo") === status.value).sort(compareTasks),
  }));
}
