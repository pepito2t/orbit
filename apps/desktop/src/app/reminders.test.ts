import { describe, expect, it } from "vitest";
import type { BlockSummary_Serialize } from "../bindings";
import { dueReminders } from "./reminders";

const task = (id: string, due: string | null, status: BlockSummary_Serialize["status"] = "todo") =>
  ({
    block: {
      id,
      kind: "task",
      title: id,
      created_at: "",
      updated_at: "",
      archived_at: null,
      done_at: null,
    },
    status,
    priority: null,
    due,
    tags: [],
    in_vault: false,
  }) as BlockSummary_Serialize;

describe("dueReminders", () => {
  const tasks = [
    task("late", "2026-12-06"),
    task("today", "2026-12-07"),
    task("tomorrow", "2026-12-08"),
    task("no-date", null),
    task("done-late", "2026-12-01", "done"),
  ];

  it("reminds overdue tasks at once and today's from 9:00 local time", () => {
    expect(dueReminders(tasks, new Date(2026, 11, 7, 8, 30))).toEqual([
      { id: "late", due: "2026-12-06", state: "overdue" },
    ]);
    expect(dueReminders(tasks, new Date(2026, 11, 7, 9, 0))).toEqual([
      { id: "late", due: "2026-12-06", state: "overdue" },
      { id: "today", due: "2026-12-07", state: "today" },
    ]);
  });
});
