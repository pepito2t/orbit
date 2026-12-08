import { describe, expect, it } from "vitest";
import type { BlockSummary } from "./summaries";
import { columns, sortTasks } from "./task-order";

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
});
