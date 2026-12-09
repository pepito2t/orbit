import { fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { afterEach, describe, expect, it } from "vitest";
import { setEditingEvent } from "./calendar";
import { EventDialog } from "./EventDialog";

afterEach(() => {
  clearMocks();
  setEditingEvent(null);
});

const calendar = {
  id: "cal",
  account_id: "a1",
  name: "Thomas",
  color: "#4285f4",
  primary: true,
  writable: true,
  selected: true,
  google: true,
};

describe("EventDialog", () => {
  it("keeps the rarely used options behind More options and saves with the keyboard", async () => {
    const created: unknown[] = [];
    mockIPC((command, args) => {
      if (command === "calendars") return [calendar];
      if (command === "create_event") created.push(args);
      return null;
    });
    render(() => <EventDialog />);
    setEditingEvent({ accountId: "a1" });
    const title = await screen.findByRole("textbox", { name: "Title" });
    expect(screen.queryByLabelText("Reminders")).toBeNull();
    expect(screen.queryByLabelText("Repeat")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "More options" }));
    fireEvent.change(screen.getByLabelText("Reminders"), { target: { value: "10" } });
    fireEvent.input(title, { target: { value: "Review" } });
    await waitFor(() => {
      fireEvent.keyDown(title, { key: "Enter", metaKey: true });
      expect(created).toHaveLength(1);
    });
    expect(JSON.stringify(created[0])).toContain('"reminders":[10]');
  });
});
