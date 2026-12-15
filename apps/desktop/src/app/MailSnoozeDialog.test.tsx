import { fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { afterEach, describe, expect, it } from "vitest";
import { MailSnoozeDialog } from "./MailSnoozeDialog";
import { setSnoozing, snoozing } from "./mail";
import { tomorrowAt } from "./reminders";
import { toast, undoLast } from "./state";

afterEach(() => {
  setSnoozing(null);
  clearMocks();
});

function recordCalls(): { id: string; until: string | null }[] {
  const calls: { id: string; until: string | null }[] = [];
  mockIPC((command, args) => {
    if (command === "snooze_mail_thread") calls.push(args as { id: string; until: string | null });
    return null;
  });
  return calls;
}

describe("MailSnoozeDialog", () => {
  it("snoozes until a quick pick, and undo brings the conversation back", async () => {
    const calls = recordCalls();
    render(() => <MailSnoozeDialog />);
    setSnoozing([{ id: "t1", snoozed_until: null }]);
    fireEvent.click(await screen.findByRole("button", { name: "Tomorrow, 9:00" }));
    await waitFor(() => expect(calls).toEqual([{ id: "t1", until: tomorrowAt(9).toISOString() }]));
    expect(snoozing()).toBeNull();
    await waitFor(() => expect(toast()?.message).toMatch(/^Snoozed until/));

    await undoLast();
    expect(calls[1]).toEqual({ id: "t1", until: null });
  });

  it("brings a snoozed conversation back at once", async () => {
    const calls = recordCalls();
    render(() => <MailSnoozeDialog />);
    setSnoozing([{ id: "t1", snoozed_until: "2030-01-07T08:00:00Z" }]);
    fireEvent.click(await screen.findByRole("button", { name: "Unsnooze" }));
    await waitFor(() => expect(calls).toEqual([{ id: "t1", until: null }]));
  });

  it("snoozes several conversations at once, and one undo restores each", async () => {
    const calls = recordCalls();
    render(() => <MailSnoozeDialog />);
    setSnoozing([
      { id: "t1", snoozed_until: null },
      { id: "t2", snoozed_until: "2030-01-07T08:00:00Z" },
    ]);
    fireEvent.click(await screen.findByRole("button", { name: "Tomorrow, 9:00" }));
    const until = tomorrowAt(9).toISOString();
    await waitFor(() =>
      expect(calls).toEqual([
        { id: "t1", until },
        { id: "t2", until },
      ]),
    );
    expect(screen.queryByRole("button", { name: "Unsnooze" })).toBeNull();
    await waitFor(() => expect(toast()?.message).toMatch(/\(2 threads\)$/));

    await undoLast();
    expect(calls.slice(2)).toEqual([
      { id: "t1", until: null },
      { id: "t2", until: "2030-01-07T08:00:00Z" },
    ]);
  });
});
