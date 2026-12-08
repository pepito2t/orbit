import { fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { afterEach, describe, expect, it } from "vitest";
import { NotificationBell, NotificationsDialog } from "./Notifications";
import { layout, setNotificationsOpen } from "./state";

afterEach(() => {
  setNotificationsOpen(false);
  clearMocks();
});

describe("notifications", () => {
  it("shows the unread count, and Enter opens the task and marks it read", async () => {
    let unread = 1;
    const marked: unknown[] = [];
    mockIPC((command, args) => {
      if (command === "unread_notification_count") return unread;
      if (command === "list_notifications") {
        return [
          {
            id: "n1",
            kind: "task.due",
            block_id: "task-1",
            title: "Échéance aujourd'hui",
            body: "Livrer la phase 4",
            data: { url: null, sender: null, chat: null, session: null },
            created_at: new Date().toISOString(),
            unread: unread > 0,
          },
        ];
      }
      if (command === "mark_notifications_read") {
        marked.push((args as { id: string | null }).id);
        unread = 0;
      }
      return null;
    });
    render(() => (
      <>
        <NotificationBell unread={1} dot={false} />
        <NotificationsDialog />
      </>
    ));

    await screen.findByRole("button", { name: "Notifications (1 unread)" });
    fireEvent.click(screen.getByRole("button", { name: /Notifications/ }));
    const list = await screen.findByRole("listbox", { name: "Notifications" });
    await screen.findByText("Livrer la phase 4");
    await waitFor(() => expect(document.activeElement).toBe(list));

    fireEvent.keyDown(list, { key: "Enter" });
    await waitFor(() => expect(marked).toEqual(["n1"]));
    await waitFor(() => {
      const pane = layout.panes[layout.focused];
      expect(pane?.history[pane.index]).toEqual({ type: "block", id: "task-1" });
    });
  });

  it("offers each kind's actions: a task is done or moved to tomorrow", async () => {
    const calls: [string, unknown][] = [];
    mockIPC((command, args) => {
      calls.push([command, args]);
      if (command === "list_notifications") {
        return [
          {
            id: "n2",
            kind: "calendar.reminder",
            block_id: null,
            title: "In 10 min",
            body: "Weekly sync",
            data: { url: "https://meet.example/abc", sender: null, chat: null, session: null },
            created_at: new Date().toISOString(),
            unread: true,
          },
          {
            id: "n3",
            kind: "task.overdue",
            block_id: "task-2",
            title: "Overdue",
            body: "Ship",
            data: { url: null, sender: null, chat: null, session: null },
            created_at: new Date().toISOString(),
            unread: true,
          },
        ];
      }
      return null;
    });
    render(() => <NotificationsDialog />);
    setNotificationsOpen(true);
    await screen.findByText("Weekly sync");
    fireEvent.click(screen.getByRole("button", { name: "Join" }));
    fireEvent.click(screen.getByRole("button", { name: "Snooze 5 min" }));
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    await waitFor(() =>
      expect(calls).toEqual(
        expect.arrayContaining([
          ["open_external", { url: "https://meet.example/abc" }],
          ["snooze_notification", { id: "n2", minutes: 5 }],
          ["set_task_status", { id: "task-2", status: "done" }],
        ]),
      ),
    );
  });
});
