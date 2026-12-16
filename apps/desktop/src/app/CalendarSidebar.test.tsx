import { fireEvent, render, screen, waitFor, within } from "@solidjs/testing-library";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import userEvent from "@testing-library/user-event";
import { Show } from "solid-js";
import { afterEach, describe, expect, it } from "vitest";
import type { EventView } from "../bindings";
import { CalendarView } from "./CalendarView";
import {
  addDays,
  calendarAccount,
  localDay,
  parseDay,
  pickedDay,
  setCalendarAccount,
  setInvitationsOnly,
} from "./calendar";
import { Sidebar } from "./Sidebar";
import { setSidebarOpen, sidebarOpen } from "./state";

afterEach(() => {
  clearMocks();
  setSidebarOpen(true);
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
  microsoft: false,
});

function mockCalendars(
  calls: unknown[][],
  events: Partial<EventView>[] = [],
  invitations = () => 2,
) {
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
    if (command === "badge_counts") return { invitations: invitations() };
    if (command === "set_calendar_shown" || command === "show_only_calendar")
      calls.push([command, args]);
    return command === "events" ? events : null;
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
    expect(list.querySelector("[aria-selected='true']")).toBeNull();

    // Nothing is selected at rest: the first key lands on the first calendar.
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
    expect(list.textContent).not.toContain("Invitations");
  });

  it("limits the view to a calendar's account from its menu", async () => {
    const calls: unknown[][] = [];
    mockCalendars(calls);
    render(() => <Sidebar module="calendar" />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Options for Team" }));
    await user.click(await screen.findByRole("menuitem", { name: "Only this account" }));
    expect(calendarAccount()).toBe("a1");
    expect(calls).toEqual([]);
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());

    await user.click(screen.getByRole("button", { name: "Options for Home" }));
    await user.click(await screen.findByRole("menuitem", { name: "Show only this one" }));
    await waitFor(() => expect(calls).toEqual([["show_only_calendar", { id: "cal-home" }]]));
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

describe("CalendarSidebar from the calendar", () => {
  const tomorrow = () => addDays(localDay(new Date()), 1);
  const app = () => (
    <>
      <Show when={sidebarOpen()}>
        <Sidebar module="calendar" />
      </Show>
      <CalendarView paneIndex={0} focused={false} />
    </>
  );

  it("opens a hidden sidebar on b and waits for the calendars to focus them", async () => {
    setSidebarOpen(false);
    mockCalendars([]);
    render(app);
    const empty = (await screen.findByText(/Nothing planned/)).closest("[data-autofocus]");
    fireEvent.keyDown(empty as HTMLElement, { key: "b" });
    const list = await screen.findByRole("listbox", { name: "Calendars" });
    await waitFor(() => expect(document.activeElement).toBe(list));
  });

  it("selects the picked day's event in the agenda, else shows its week", async () => {
    const at = (day: string, title: string): Partial<EventView> => {
      const start = parseDay(day);
      start.setHours(23);
      return {
        calendar_id: "cal-me",
        id: title,
        title,
        start: start.toISOString(),
        end: new Date(start.getTime() + 1_800_000).toISOString(),
        all_day: false,
        attendees: [],
        response: null,
      };
    };
    mockCalendars([], [at(localDay(new Date()), "Standup"), at(tomorrow(), "Dentist")]);
    render(app);
    const agenda = await screen.findByRole("listbox", { name: "Agenda" });
    await waitFor(() => expect(agenda.textContent).toContain("Dentist"));
    const month = await screen.findByRole("grid", { name: "Go to a date" });
    fireEvent.keyDown(month, { key: "t" });
    fireEvent.keyDown(month, { key: "l" });
    fireEvent.keyDown(month, { key: "Enter" });
    expect(pickedDay()).toBe(tomorrow());
    await waitFor(() =>
      expect(within(agenda).getByRole("option", { selected: true }).textContent).toContain(
        "Dentist",
      ),
    );

    fireEvent.keyDown(month, { key: "PageDown" });
    fireEvent.keyDown(month, { key: "Enter" });
    expect(await screen.findByRole("region", { name: "Week" })).toBeTruthy();
  });
});
