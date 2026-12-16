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
  microsoft: false,
  teams: false,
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

  it("adds a Google Meet only when asked, and only on Google calendars", async () => {
    const created: { draft: { add_meet: boolean } }[] = [];
    let google = true;
    mockIPC((command, args) => {
      if (command === "calendars") return [{ ...calendar, google }];
      if (command === "create_event") created.push(args as (typeof created)[number]);
      return null;
    });
    const { unmount } = render(() => <EventDialog />);
    setEditingEvent({ accountId: "a1" });
    const title = await screen.findByRole("textbox", { name: "Title" });
    fireEvent.input(title, { target: { value: "Sync" } });
    fireEvent.click(await screen.findByRole("checkbox", { name: "Add a Google Meet video call" }));
    await waitFor(() => {
      fireEvent.keyDown(title, { key: "Enter", metaKey: true });
      expect(created).toHaveLength(1);
    });
    expect(created[0]?.draft.add_meet).toBe(true);
    unmount();

    google = false;
    setEditingEvent(null);
    render(() => <EventDialog />);
    setEditingEvent({ accountId: "a1" });
    await screen.findByRole("textbox", { name: "Title" });
    await waitFor(() =>
      expect(screen.queryByRole("checkbox", { name: "Add a Google Meet video call" })).toBeNull(),
    );
  });

  it("offers Teams on a work Outlook calendar and says its guests are always emailed", async () => {
    mockIPC((command) =>
      command === "calendars"
        ? [{ ...calendar, google: false, microsoft: true, teams: true }]
        : null,
    );
    render(() => <EventDialog />);
    setEditingEvent({ accountId: "a1" });
    await screen.findByRole("checkbox", { name: "Add a Microsoft Teams video call" });
    fireEvent.input(screen.getByLabelText("Guests"), { target: { value: "ana@x.com" } });
    await screen.findByText("Outlook emails the guests about every change.");
    expect(screen.queryByRole("checkbox", { name: "Email the invitation to guests" })).toBeNull();
  });
});
