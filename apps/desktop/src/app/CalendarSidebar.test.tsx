import { fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { afterEach, describe, expect, it } from "vitest";
import { CalendarView } from "./CalendarView";
import {
  addDays,
  calendarAccount,
  invitationsOnly,
  localDay,
  pickedDay,
  setCalendarAccount,
  setInvitationsOnly,
} from "./calendar";
import { Sidebar } from "./Sidebar";

afterEach(() => {
  clearMocks();
  localStorage.clear();
  setCalendarAccount(null);
  setInvitationsOnly(false);
});

const account = (id: string, email: string) => ({
  account_id: id,
  name: email,
  email,
  avatar: null,
  provider: "google",
  enabled: true,
  error: null,
});

const calendar = (id: string, accountId: string, name: string, selected: boolean) => ({
  id,
  account_id: accountId,
  name,
  color: "#4285f4",
  primary: false,
  writable: true,
  selected,
  google: true,
});

function mockCalendars(calls: unknown[][]) {
  mockIPC((command, args) => {
    if (command === "calendar_accounts")
      return [account("a1", "me@gmail.com"), account("a2", "me@icloud.com")];
    if (command === "calendars") {
      return [
        calendar("cal-me", "a1", "Me", true),
        calendar("cal-team", "a1", "Team", true),
        calendar("cal-home", "a2", "Home", false),
      ];
    }
    if (command === "badge_counts") return { invitations: 2 };
    if (command === "set_calendar_shown" || command === "show_only_calendar")
      calls.push([command, args]);
    return command === "events" ? [] : null;
  });
}

describe("CalendarSidebar", () => {
  it("toggles, solos and restores calendars from the keyboard", async () => {
    const calls: unknown[][] = [];
    mockCalendars(calls);
    render(() => (
      <>
        <Sidebar module="calendar" />
        <CalendarView paneIndex={0} focused={false} />
      </>
    ));
    // No event: the agenda's empty state holds the keyboard.
    const empty = (await screen.findByText(/Nothing planned/)).closest("[data-autofocus]");
    fireEvent.keyDown(empty as HTMLElement, { key: "b" });
    const list = await screen.findByRole("listbox", { name: "Calendars" });
    await waitFor(() => expect(document.activeElement).toBe(list));
    await waitFor(() => expect(list.textContent).toContain("Home"));
    expect(list.textContent).toContain("Invitations2");

    // Invitations, me@gmail.com, Me, Team, me@icloud.com, Home.
    fireEvent.keyDown(list, { key: "j" });
    fireEvent.keyDown(list, { key: "j" });
    fireEvent.keyDown(list, { key: " " });
    fireEvent.keyDown(list, { key: "j" });
    fireEvent.keyDown(list, { key: "s" });
    fireEvent.keyDown(list, { key: "a" });
    await waitFor(() =>
      expect(calls).toEqual([
        ["set_calendar_shown", { id: "cal-me", shown: false }],
        ["show_only_calendar", { id: "cal-team" }],
        ["show_only_calendar", { id: null }],
      ]),
    );

    fireEvent.click(screen.getByText("Home"), { altKey: true });
    await waitFor(() => expect(calls.at(-1)).toEqual(["show_only_calendar", { id: "cal-home" }]));

    // The click selected Home; up to its account's header, then collapse it.
    for (let step = 0; step < 4; step += 1) fireEvent.keyDown(list, { key: "k" });
    fireEvent.keyDown(list, { key: " " });
    await waitFor(() => expect(list.textContent).not.toContain("Team"));
    fireEvent.keyDown(list, { key: "Enter" });
    expect(calendarAccount()).toBe("a1");

    fireEvent.keyDown(list, { key: "k" });
    fireEvent.keyDown(list, { key: "Enter" });
    expect(invitationsOnly()).toBe(true);
    expect(await screen.findByText("No invitation waiting for an answer.")).toBeTruthy();
  });

  it("jumps to the day picked in the mini month", async () => {
    mockCalendars([]);
    render(() => <Sidebar module="calendar" />);
    const month = await screen.findByRole("grid", { name: "Go to a date" });
    fireEvent.keyDown(month, { key: "t" });
    fireEvent.keyDown(month, { key: "l" });
    fireEvent.keyDown(month, { key: "j" });
    fireEvent.keyDown(month, { key: "Enter" });
    expect(pickedDay()).toBe(addDays(localDay(new Date()), 8));
  });
});
