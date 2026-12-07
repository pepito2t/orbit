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
            source: "task_due",
            block_id: "task-1",
            title: "Échéance aujourd'hui",
            body: "Livrer la phase 4",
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
        <NotificationBell />
        <NotificationsDialog />
      </>
    ));

    await screen.findByRole("button", { name: "Notifications (1 non lues)" });
    fireEvent.click(screen.getByRole("button", { name: /Notifications/ }));
    const list = await screen.findByRole("listbox", { name: "Notifications" });
    await screen.findByText("Livrer la phase 4");
    await waitFor(() => expect(document.activeElement).toBe(list));

    fireEvent.keyDown(list, { key: "Enter" });
    await waitFor(() => expect(marked).toEqual(["n1"]));
    await screen.findByRole("button", { name: "Notifications" });
    const pane = layout.panes[layout.focused];
    expect(pane?.history[pane.index]).toEqual({ type: "block", id: "task-1" });
  });
});
