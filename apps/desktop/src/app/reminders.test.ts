import { describe, expect, it } from "vitest";
import type { BlockSummary_Serialize } from "../bindings";
import { dueReminders, nextMondayAt, todayAt, tomorrowAt } from "./reminders";

const task = (
  id: string,
  due: string | null,
  status: BlockSummary_Serialize["status"] = "todo",
  remindAt: string | null = null,
) =>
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
    remind_at: remindAt,
    tags: [],
    assignees: [],
    favorite: false,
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

  it("announces overdue tasks at once and today's at the summary hour", () => {
    expect(dueReminders(tasks, new Date(2026, 11, 7, 8, 30))).toEqual({
      overdue: [{ id: "late", due: "2026-12-06" }],
      today: [],
      reminders: [],
    });
    expect(dueReminders(tasks, new Date(2026, 11, 7, 9, 0)).today).toEqual(["today"]);
    expect(dueReminders(tasks, new Date(2026, 11, 7, 9, 0), 10).today).toEqual([]);
  });

  it("fires a task's reminder once its time has come, never for a closed task", () => {
    const at = new Date(2026, 11, 7, 14, 30).toISOString();
    const reminded = [task("call", null, "todo", at), task("closed", null, "done", at)];
    expect(dueReminders(reminded, new Date(2026, 11, 7, 14, 0)).reminders).toEqual([]);
    expect(dueReminders(reminded, new Date(2026, 11, 7, 14, 31)).reminders).toEqual([
      { id: "call", at },
    ]);
  });

  it("offers reminder times in local time", () => {
    const wednesday = new Date(2026, 11, 9, 19, 0);
    expect(tomorrowAt(9, wednesday)).toEqual(new Date(2026, 11, 10, 9));
    expect(todayAt(18, wednesday)).toBeNull();
    expect(todayAt(20, wednesday)).toEqual(new Date(2026, 11, 9, 20));
    expect(nextMondayAt(9, wednesday)).toEqual(new Date(2026, 11, 14, 9));
    expect(nextMondayAt(9, new Date(2026, 11, 14, 8))).toEqual(new Date(2026, 11, 21, 9));
  });
});
