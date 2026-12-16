import { fireEvent, render, screen, waitFor, within } from "@solidjs/testing-library";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";
import type { EventView } from "../bindings";
import { expectResizable } from "../ui/expect-resizable";
import { CalendarView } from "./CalendarView";
import { editingEvent, invitationsOnly, setEditingEvent, setInvitationsOnly } from "./calendar";
import { setSidebarOpen, toast } from "./state";

afterEach(() => {
  clearMocks();
  setEditingEvent(null);
  setInvitationsOnly(false);
  setSidebarOpen(true);
  localStorage.removeItem("orbit.calendar.view");
});

const now = new Date();
const at = (hours: number) =>
  new Date(now.getFullYear(), now.getMonth(), now.getDate(), hours).toISOString();

const event = (id: string, title: string, editable: boolean): EventView => ({
  calendar_id: "cal",
  calendar_name: "Thomas",
  color: "#4285f4",
  account_id: "a1",
  id,
  title,
  description: null,
  location: "Salle 2",
  start: at(23),
  end: at(23),
  all_day: false,
  start_date: null,
  end_date: null,
  link: null,
  editable,
  declined: false,
  recurring: false,
  series_id: null,
  response: editable ? null : "needsAction",
  attendees: [],
  meet: null,
  reminders: null,
  busy: true,
  color_id: null,
  private: false,
  repeat: null,
  google: true,
  microsoft: false,
  can_respond: true,
});

/** One account, one calendar, an own event and an invitation; returns the calls that change them. */
function mockCalendar(): unknown[] {
  const changed: unknown[] = [];
  mockIPC((command, args) => {
    if (command === "calendar_accounts") {
      return [
        {
          account_id: "a1",
          name: "Thomas",
          email: "me@gmail.com",
          avatar: null,
          enabled: true,
          error: null,
        },
      ];
    }
    if (command === "calendars") {
      return [
        {
          id: "cal",
          account_id: "a1",
          name: "Thomas",
          color: "#4285f4",
          primary: true,
          writable: true,
          selected: true,
        },
      ];
    }
    if (command === "events")
      return [event("e1", "Point budget", true), event("e2", "Hebdo", false)];
    if (command === "delete_event") changed.push(args);
    if (command === "respond_event") changed.push(["respond", args]);
    return null;
  });
  return changed;
}

describe("CalendarView", () => {
  it("lists today's events, edits own ones and asks before deleting", async () => {
    const deleted = mockCalendar();
    render(() => <CalendarView paneIndex={0} focused={false} />);
    const list = await screen.findByRole("listbox", { name: "Agenda" });
    await waitFor(() => expect(list.textContent).toContain("Point budget"));
    expect(list.textContent).toContain("Today");

    fireEvent.keyDown(list, { key: "e" });
    expect(editingEvent()?.event?.id).toBe("e1");
    setEditingEvent(null);

    fireEvent.keyDown(list, { key: "#", altKey: true });
    fireEvent.click(await screen.findByRole("button", { name: "Delete" }));
    await waitFor(() =>
      expect(deleted).toEqual([{ calendar: "cal", id: "e1", scope: "occurrence", notify: true }]),
    );

    // The invitation: y answers yes, e does not open the editor.
    fireEvent.keyDown(list, { key: "j" });
    fireEvent.keyDown(list, { key: "e" });
    expect(editingEvent()).toBeNull();
    fireEvent.keyDown(list, { key: "y" });
    await waitFor(() =>
      expect(deleted.at(-1)).toEqual([
        "respond",
        { calendar: "cal", id: "e2", response: "accepted", scope: "occurrence" },
      ]),
    );
  });

  it("right-click on an event offers what the keys do: edit and delete own events, answer invitations", async () => {
    const changed = mockCalendar();
    render(() => <CalendarView paneIndex={0} focused={false} />);
    const list = await screen.findByRole("listbox", { name: "Agenda" });
    await waitFor(() => expect(list.textContent).toContain("Hebdo"));

    const user = userEvent.setup();
    await user.pointer({ keys: "[MouseRight]", target: within(list).getByText("Point budget") });
    let menu = await screen.findByRole("menu");
    expect(within(menu).queryByRole("menuitem", { name: /Yes/ })).toBeNull();
    await user.click(within(menu).getByRole("menuitem", { name: /Edit/ }));
    expect(editingEvent()?.event?.id).toBe("e1");
    setEditingEvent(null);
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());

    await user.pointer({ keys: "[MouseRight]", target: within(list).getByText("Hebdo") });
    menu = await screen.findByRole("menu");
    expect(within(menu).queryByRole("menuitem", { name: /Edit|Delete/ })).toBeNull();
    await user.click(within(menu).getByRole("menuitem", { name: /Maybe/ }));
    await waitFor(() =>
      expect(changed.at(-1)).toEqual([
        "respond",
        { calendar: "cal", id: "e2", response: "tentative", scope: "occurrence" },
      ]),
    );
  });

  it("New event in the right-click menu of the agenda opens the editor", async () => {
    mockCalendar();
    const { container } = render(() => <CalendarView paneIndex={0} focused={false} />);
    const user = userEvent.setup();
    await screen.findByRole("listbox", { name: "Agenda" });
    const background = container.querySelector("[data-row-key='calendar'] > div:last-child");
    await user.pointer({ keys: "[MouseRight]", target: background as HTMLElement });
    await user.click(await screen.findByRole("menuitem", { name: "New event" }));
    expect(editingEvent()).not.toBeNull();
  });

  it("opens the details on Enter or a click and closes them on Escape", async () => {
    localStorage.removeItem("orbit.calendar.view");
    mockIPC((command) => {
      if (command === "calendar_accounts")
        return [
          {
            account_id: "a1",
            name: "T",
            email: "me@gmail.com",
            avatar: null,
            enabled: true,
            error: null,
          },
        ];
      if (command === "events")
        return [event("e1", "Point budget", true), event("e2", "Hebdo", true)];
      return command === "calendars" ? [] : null;
    });
    render(() => <CalendarView paneIndex={0} focused={false} />);
    const list = await screen.findByRole("listbox", { name: "Agenda" });
    await waitFor(() => expect(list.textContent).toContain("Point budget"));
    expect(screen.queryByRole("complementary", { name: "Details" })).toBeNull();

    fireEvent.keyDown(list, { key: "j" });
    expect(screen.queryByRole("complementary", { name: "Details" })).toBeNull();
    fireEvent.keyDown(list, { key: "Enter" });
    const pane = await screen.findByRole("complementary", { name: "Details" });
    expect(pane.textContent).toContain("Hebdo");
    expectResizable(pane);

    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("complementary", { name: "Details" })).toBeNull();

    fireEvent.click(screen.getByText("Point budget"));
    expect((await screen.findByRole("complementary", { name: "Details" })).textContent).toContain(
      "Point budget",
    );
    fireEvent.keyDown(list, { key: "Escape" });
    expect(screen.queryByRole("complementary", { name: "Details" })).toBeNull();
  });

  it("marks today and the event under way, in the agenda and in the week", async () => {
    const running = {
      ...event("e3", "Standup", true),
      // The app's clock ticks each minute: a start a few minutes back is under way for it.
      start: new Date(Date.now() - 5 * 60 * 1000).toISOString(),
      end: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
    };
    mockIPC((command) => {
      if (command === "calendar_accounts")
        return [
          {
            account_id: "a1",
            name: "T",
            email: "me@gmail.com",
            avatar: null,
            enabled: true,
            error: null,
          },
        ];
      if (command === "events") return [running, event("e1", "Point budget", true)];
      return command === "calendars" ? [] : null;
    });
    const { unmount } = render(() => <CalendarView paneIndex={0} focused={false} />);
    const list = await screen.findByRole("listbox", { name: "Agenda" });
    await waitFor(() => expect(list.textContent).toContain("Standup"));
    const options = within(list).getAllByRole("option");
    expect(options.filter((option) => option.textContent?.includes("Now"))).toHaveLength(1);
    expect(list.querySelector('[aria-current="date"]')?.textContent).toContain("Today");
    unmount();

    localStorage.setItem("orbit.calendar.view", "week");
    render(() => <CalendarView paneIndex={0} focused={false} />);
    const week = await screen.findByRole("region", { name: "Week" });
    expect(week.querySelectorAll('[aria-current="date"]')).toHaveLength(1);
    expect(week.querySelectorAll("[data-now-line]")).toHaveLength(1);
    localStorage.removeItem("orbit.calendar.view");
  });

  it("selects nothing in the week until an event is picked", async () => {
    localStorage.setItem("orbit.calendar.view", "week");
    mockIPC((command) => {
      if (command === "calendar_accounts")
        return [
          {
            account_id: "a1",
            name: "T",
            email: "me@gmail.com",
            avatar: null,
            enabled: true,
            error: null,
          },
        ];
      if (command === "events")
        return [
          {
            ...event("e1", "Point budget", true),
            end: new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 45).toISOString(),
          },
        ];
      return command === "calendars" ? [] : null;
    });
    render(() => <CalendarView paneIndex={0} focused={false} />);
    const week = await screen.findByRole("region", { name: "Week" });
    const card = await screen.findByTitle("Point budget");
    expect(card.getAttribute("aria-pressed")).toBe("false");
    fireEvent.keyDown(week, { key: "e" });
    expect(editingEvent()).toBeNull();
    fireEvent.keyDown(week, { key: "j" });
    expect(card.getAttribute("aria-pressed")).toBe("true");
    expect(screen.queryByRole("complementary", { name: "Details" })).toBeNull();
    fireEvent.keyDown(week, { key: "Enter" });
    expect(await screen.findByRole("complementary", { name: "Details" })).toBeTruthy();
    fireEvent.keyDown(week, { key: "Escape" });
    expect(screen.queryByRole("complementary", { name: "Details" })).toBeNull();
    expect(card.getAttribute("aria-pressed")).toBe("false");
    localStorage.removeItem("orbit.calendar.view");
  });

  it("keeps the keyboard when switching to the week and back", async () => {
    localStorage.removeItem("orbit.calendar.view");
    const ranges: string[] = [];
    mockIPC((command, args) => {
      if (command === "calendar_accounts") {
        return [
          {
            account_id: "a1",
            name: "T",
            email: "me@gmail.com",
            avatar: null,
            enabled: true,
            error: null,
          },
        ];
      }
      if (command === "events") {
        ranges.push((args as { from: string }).from);
        return [event("e1", "Point budget", true)];
      }
      return command === "calendars" ? [] : null;
    });
    render(() => <CalendarView paneIndex={0} focused={false} />);
    const list = await screen.findByRole("listbox", { name: "Agenda" });
    fireEvent.keyDown(list, { key: "w" });
    const week = await screen.findByRole("region", { name: "Week" });
    await waitFor(() => expect(document.activeElement).toBe(week));
    const before = ranges.length;
    fireEvent.keyDown(week, { key: "ArrowRight" });
    await waitFor(() => expect(ranges.length).toBeGreaterThan(before));
    expect(new Date(ranges.at(-1) as string).getTime()).toBeGreaterThan(
      new Date(ranges[before - 1] as string).getTime(),
    );
    for (let step = 0; step < 12; step += 1) fireEvent.keyDown(week, { key: "ArrowRight" });
    const next = await screen.findByRole("button", { name: "Next week" });
    await waitFor(() => expect((next as HTMLButtonElement).disabled).toBe(true));
    expect(screen.getByText("Synced from 7 days back to 60 ahead")).toBeTruthy();
    const last = new Date(ranges.at(-1) as string).getTime();
    expect(last).toBeLessThan(Date.now() + 60 * 86_400_000);
    fireEvent.keyDown(week, { key: "w" });
    await waitFor(() => expect(document.activeElement?.getAttribute("aria-label")).toBe("Agenda"));
    localStorage.removeItem("orbit.calendar.view");
  });

  it("asks to reconnect Google when the calendar permission is missing", async () => {
    mockIPC((command) => {
      if (command === "calendar_accounts") {
        return [
          {
            account_id: "a1",
            name: "Thomas",
            email: "me@gmail.com",
            avatar: null,
            enabled: false,
            error: null,
          },
        ];
      }
      return command === "calendars" || command === "events" ? [] : null;
    });
    render(() => <CalendarView paneIndex={0} focused={false} />);
    expect(await screen.findByText(/Reconnect your Google account/)).toBeTruthy();
  });

  it("joins a meeting from the agenda and starts a new one from the toolbar", async () => {
    const calls: [string, unknown][] = [];
    mockIPC((command, args) => {
      if (command === "calendar_accounts")
        return [
          {
            account_id: "a1",
            name: "Thomas",
            email: "me@gmail.com",
            avatar: null,
            enabled: true,
            error: null,
            provider: "google",
          },
        ];
      if (command === "calendars") return [];
      if (command === "events")
        return [
          {
            ...event("e1", "Standup", true),
            start: new Date(Date.now() - 5 * 60 * 1000).toISOString(),
            end: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
            meet: "https://meet.google.com/abc-defg-hij",
          },
          event("e2", "Lunch", true),
        ];
      if (command === "start_instant_meeting") return "https://meet.google.com/new-meet-ing";
      calls.push([command, args]);
      return null;
    });
    render(() => <CalendarView paneIndex={0} focused={false} />);
    const list = await screen.findByRole("listbox", { name: "Agenda" });
    await waitFor(() => expect(list.textContent).toContain("Lunch"));
    const joins = within(list).getAllByRole("button", { name: "Join" });
    expect(joins).toHaveLength(1);
    fireEvent.click(joins[0] as HTMLElement);
    await waitFor(() =>
      expect(calls).toContainEqual([
        "join_meeting",
        { url: "https://meet.google.com/abc-defg-hij" },
      ]),
    );

    const user = userEvent.setup();
    await user.pointer({ keys: "[MouseRight]", target: list });
    await user.click(await screen.findByRole("menuitem", { name: "New meeting" }));
    await waitFor(() => expect(toast()?.message).toMatch(/Meeting (link copied|ready)/));
  });

  it("lists the invitations the badge counts, from the agenda and the week, and clears as they are answered", async () => {
    const far = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 90, 10).toISOString();
    let pending = [
      { ...event("i1", "Offsite", false), start: far, end: far },
      { ...event("i2", "Board review", false), start: far, end: far },
    ];
    mockIPC((command, args) => {
      if (command === "calendar_accounts")
        return [
          {
            account_id: "a1",
            name: "T",
            email: "me@gmail.com",
            avatar: null,
            enabled: true,
            error: null,
          },
        ];
      if (command === "events") return [event("e1", "Point budget", true)];
      if (command === "badge_counts") return { invitations: pending.length, event_soon: false };
      if (command === "pending_invitations") return pending;
      if (command === "respond_event") {
        const { id } = args as { id: string };
        pending = pending.filter((entry) => entry.id !== id);
      }
      return null;
    });
    // The bar shows the invitations only while the sidebar is hidden.
    setSidebarOpen(false);
    render(() => <CalendarView paneIndex={0} focused={false} />);
    const user = userEvent.setup();

    for (const view of ["Agenda", "Week"]) {
      await user.click(await screen.findByRole("button", { name: view }));
      await user.click(
        await screen.findByRole("button", { name: `Invitations waiting: ${pending.length}` }),
      );
      const list = await screen.findByRole("listbox", { name: "Agenda" });
      await waitFor(() => expect(within(list).getAllByRole("option")).toHaveLength(2));
      expect(list.textContent).toContain("Offsite");
      expect(list.textContent).toContain("Board review");
      expect(list.textContent).not.toContain("Point budget");
    }

    fireEvent.keyDown(await screen.findByRole("listbox", { name: "Agenda" }), { key: "y" });
    await waitFor(() =>
      expect(
        within(screen.getByRole("listbox", { name: "Agenda" })).getAllByRole("option"),
      ).toHaveLength(1),
    );
    await user.click(screen.getByRole("button", { name: /^Invitations/ }));
    expect(await screen.findByRole("button", { name: "Invitations waiting: 1" })).toBeTruthy();

    // With the sidebar shown, the right-click menu of the calendar has them.
    setSidebarOpen(true);
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: /^Invitations waiting/ })).toBeNull(),
    );
    const background = document.querySelector("[data-row-key='calendar']")?.firstElementChild;
    await user.pointer({ keys: "[MouseRight]", target: background as HTMLElement });
    await user.click(await screen.findByRole("menuitem", { name: "Invitations waiting: 1" }));
    expect(invitationsOnly()).toBe(true);
  });

  it("shows the event behind the badge's dot and opens it, even outside the loaded account", async () => {
    const soon = { ...event("s1", "Standup", true), account_id: "other", calendar_id: "cal2" };
    mockIPC((command) => {
      if (command === "calendar_accounts")
        return [
          {
            account_id: "a1",
            name: "T",
            email: "me@gmail.com",
            avatar: null,
            enabled: true,
            error: null,
          },
        ];
      if (command === "events") return [event("e1", "Point budget", true)];
      if (command === "events_starting_soon") return [soon];
      return null;
    });
    render(() => <CalendarView paneIndex={0} focused={false} />);
    const chipButton = await screen.findByRole("button", { name: /Starting soon: Standup at/ });
    await userEvent.setup().click(chipButton);
    const details = await screen.findByRole("complementary", { name: "Details" });
    expect(details.textContent).toContain("Standup");
  });
});
