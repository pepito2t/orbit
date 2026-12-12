import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { afterEach, describe, expect, it } from "vitest";
import type { NotificationView } from "../bindings";
import { changesAsked } from "./forge-actions";
import { openNotification } from "./Notifications";
import { notificationActions } from "./notification-actions";
import { layout } from "./state";

afterEach(() => clearMocks());

const noData = { url: null, sender: null, chat: null, session: null, event: null };

const notice = (overrides: Partial<NotificationView>): NotificationView => ({
  kind: "task.overdue",
  block_id: null,
  title: "Overdue",
  body: "Ship",
  data: noData,
  ...overrides,
});

describe("notifications", () => {
  it("opens the block a notification is about, else its app", () => {
    openNotification(notice({ block_id: "task-1" }));
    const pane = layout.panes[layout.focused];
    expect(pane?.history[pane.index]).toEqual({ type: "block", id: "task-1" });

    openNotification(notice({ kind: "forge.ci_failed" }));
    const next = layout.panes[layout.focused];
    expect(next?.history[next.index]).toEqual({ type: "module", module: "forges" });
  });

  it("offers each kind's actions: a reminder is joined, a task is done or moved to tomorrow", async () => {
    const calls: [string, unknown][] = [];
    mockIPC((command, args) => {
      calls.push([command, args]);
      return null;
    });
    const reminder = notificationActions(
      notice({
        kind: "calendar.reminder",
        title: "In 10 min",
        body: "Weekly sync",
        data: { ...noData, url: "https://meet.example/abc" },
      }),
    );
    expect(reminder.map((action) => action.label)).toEqual(["Join"]);
    reminder[0]?.run();

    const overdue = notificationActions(notice({ block_id: "task-2" }));
    expect(overdue.map((action) => action.label)).toEqual(["Done", "Tomorrow"]);
    overdue[0]?.run();

    await expect
      .poll(() => calls)
      .toEqual(
        expect.arrayContaining([
          ["join_meeting", { url: "https://meet.example/abc" }],
          ["set_task_status", { id: "task-2", status: "done" }],
        ]),
      );
  });

  it("lets a review request be approved or answered with changes from its toast", () => {
    const actions = notificationActions(
      notice({ kind: "forge.review_requested", block_id: "pr-1" }),
    );
    expect(actions.map((action) => action.label)).toEqual(["Approve", "Request changes"]);
    actions[1]?.run();
    expect(changesAsked()).toBe("pr-1");
  });

  it("lets a failing CI be re-run from its toast", async () => {
    const calls: [string, unknown][] = [];
    mockIPC((command, args) => {
      calls.push([command, args]);
      return 1;
    });
    const actions = notificationActions(notice({ kind: "forge.ci_failed", block_id: "pr-1" }));
    expect(actions.map((action) => action.label)).toEqual(["Re-run failed CI"]);
    actions[0]?.run();
    await expect.poll(() => calls).toContainEqual(["forge_rerun_ci", { id: "pr-1" }]);
  });
});
