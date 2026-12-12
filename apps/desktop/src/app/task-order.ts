import type { BlockSummary } from "./summaries";
import { PRIORITIES, STATUSES } from "./tasks";

export type TaskSort = "priority" | "due" | "updated";

export const TASK_SORTS: TaskSort[] = ["priority", "due", "updated"];

const statusRank = (summary: BlockSummary) =>
  STATUSES.findIndex((status) => status.value === (summary.status ?? "todo"));

const priorityRank = (summary: BlockSummary) => {
  const index = PRIORITIES.findIndex((priority) => priority.value === summary.priority);
  return index === -1 ? PRIORITIES.length : index;
};

const byDue = (a: BlockSummary, b: BlockSummary) =>
  (a.due ?? "9999").localeCompare(b.due ?? "9999");
const byUpdated = (a: BlockSummary, b: BlockSummary) =>
  b.block.updated_at.localeCompare(a.block.updated_at);

/** By priority (most urgent first), the nearest due date, or the most recently touched. */
export function compareTasks(
  a: BlockSummary,
  b: BlockSummary,
  sort: TaskSort = "priority",
): number {
  if (sort === "due") return byDue(a, b) || priorityRank(a) - priorityRank(b) || byUpdated(a, b);
  if (sort === "updated") return byUpdated(a, b);
  return priorityRank(a) - priorityRank(b) || byDue(a, b) || byUpdated(a, b);
}

/** Grouped by status in workflow order, each group sorted with `compareTasks`. */
export function sortTasks(
  tasks: readonly BlockSummary[],
  sort: TaskSort = "priority",
): BlockSummary[] {
  return [...tasks].sort((a, b) => statusRank(a) - statusRank(b) || compareTasks(a, b, sort));
}

/** The tasks already in `sortTasks` order, split into one column per status. */
export function columns(tasks: readonly BlockSummary[]) {
  return STATUSES.map((status) => ({
    status,
    tasks: tasks.filter((task) => (task.status ?? "todo") === status.value),
  }));
}

export const UNASSIGNED = "";

/** Every name given to a task, alphabetical. */
export function knownAssignees(tasks: readonly BlockSummary[]): string[] {
  const names = new Set(tasks.flatMap((task) => task.assignees));
  return [...names].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base" }));
}

/** `null` keeps everyone; `UNASSIGNED` keeps tasks nobody has. */
export function filterByAssignee(
  tasks: readonly BlockSummary[],
  assignee: string | null,
): BlockSummary[] {
  if (assignee === null) return [...tasks];
  return tasks.filter((task) =>
    assignee === UNASSIGNED ? task.assignees.length === 0 : task.assignees.includes(assignee),
  );
}
