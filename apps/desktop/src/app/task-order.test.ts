import { describe, expect, it } from "vitest";
import type { BlockSummary } from "./summaries";
import { columns, filterByAssignee, knownAssignees, sortTasks, UNASSIGNED } from "./task-order";

const task = (title: string, extra: Partial<BlockSummary> = {}): BlockSummary => ({
  block: {
    id: title,
    kind: "task",
    title,
    created_at: "2026-12-01T00:00:00Z",
    updated_at: extra.block?.updated_at ?? "2026-12-01T00:00:00Z",
    archived_at: null,
    done_at: null,
  },
  status: "todo",
  priority: null,
  due: null,
  remind_at: null,
  tags: [],
  assignees: [],
  favorite: false,
  in_vault: false,
  ...extra,
});

describe("task order", () => {
  it("groups by status, then urgent first, then nearest due date", () => {
    const tasks = [
      task("done", { status: "done" }),
      task("later", { due: "2026-12-20" }),
      task("soon", { due: "2026-12-09" }),
      task("urgent", { priority: "urgent" }),
      task("doing", { status: "in_progress" }),
    ];
    expect(sortTasks(tasks).map((t) => t.block.id)).toEqual([
      "urgent",
      "soon",
      "later",
      "doing",
      "done",
    ]);
  });

  it("puts tasks without status in To do and keeps empty columns", () => {
    const board = columns([task("a", { status: null })]);
    expect(board.map((column) => column.tasks.length)).toEqual([1, 0, 0, 0]);
  });

  it("sorts by due date or by last update when asked", () => {
    const tasks = [
      task("none", { block: { ...task("none").block, updated_at: "2026-12-05T00:00:00Z" } }),
      task("dated", { due: "2026-12-09", priority: "low" }),
      task("urgent", { priority: "urgent" }),
    ];
    expect(sortTasks(tasks, "due").map((t) => t.block.id)).toEqual(["dated", "urgent", "none"]);
    expect(sortTasks(tasks, "updated")[0]?.block.id).toBe("none");
  });

  it("filters by assignee, including tasks nobody has", () => {
    const tasks = [
      task("a", { assignees: ["Maya", "Sam"] }),
      task("b", { assignees: ["Sam"] }),
      task("c"),
    ];
    expect(knownAssignees(tasks)).toEqual(["Maya", "Sam"]);
    expect(filterByAssignee(tasks, null)).toHaveLength(3);
    expect(filterByAssignee(tasks, "Maya").map((t) => t.block.id)).toEqual(["a"]);
    expect(filterByAssignee(tasks, UNASSIGNED).map((t) => t.block.id)).toEqual(["c"]);
  });
});
