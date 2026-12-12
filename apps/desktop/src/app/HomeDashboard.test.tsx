import { fireEvent, render, screen, waitFor, within } from "@solidjs/testing-library";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  Block_Serialize,
  BlockSummary_Serialize,
  EventView_Serialize,
  ForgeItemView_Serialize,
  ThreadView,
} from "../bindings";
import { panelChat, panelOpen, setPanelOpen } from "./agents";
import { addDays, localDay } from "./calendar";
import { HomeView } from "./HomeView";
import { cardHeight, GAP, MIN_ROW_HEIGHT } from "./home-layout";

import { activeRoute } from "./state";

afterEach(() => {
  clearMocks();
  localStorage.clear();
});

const now = Date.now();
const at = (minutes: number) => new Date(now + minutes * 60_000).toISOString();
const today = localDay(new Date());

const block = (id: string, kind: Block_Serialize["kind"], title: string): Block_Serialize => ({
  id,
  kind,
  title,
  created_at: at(-60),
  updated_at: at(-5),
  archived_at: null,
  done_at: null,
});

const task = (id: string, title: string, due: string | null): BlockSummary_Serialize => ({
  block: block(id, "task", title),
  status: "todo",
  priority: "high",
  due,
  remind_at: null,
  tags: [],
  assignees: [],
  favorite: false,
  in_vault: false,
});

const event = (id: string, title: string, from: number, to: number): EventView_Serialize => ({
  calendar_id: "cal",
  calendar_name: "Work",
  color: "#5b8def",
  account_id: "acc",
  id,
  title,
  description: null,
  location: null,
  start: at(from),
  end: at(to),
  all_day: false,
  start_date: null,
  end_date: null,
  link: null,
  editable: true,
  declined: false,
  recurring: false,
  series_id: null,
  response: null,
  attendees: [],
  meet: null,
  reminders: null,
  busy: true,
  color_id: null,
  private: false,
  repeat: null,
  google: true,
  can_respond: false,
});

const thread = (id: string, from: string, subject: string): ThreadView => ({
  id,
  account_id: "acc",
  subject,
  category: "signal",
  last_at: at(-10),
  account_email: "me@example.com",
  people: [from],
  sender: null,
  snippet: "",
  messages: 1,
  unread: 1,
  starred: false,
  labels: [],
});

const pull = (
  id: string,
  title: string,
  extra: Partial<ForgeItemView_Serialize>,
): ForgeItemView_Serialize => ({
  block_id: id,
  account_id: "forge",
  account_login: "me",
  host: "github.com",
  kind: "pull_request",
  title,
  repo: "acme/app",
  number: 7,
  state: "open",
  url: "https://github.com/acme/app/pull/7",
  author: "sam",
  author_avatar: null,
  involvement: "review_requested",
  ci: null,
  labels: [],
  updated_at: at(-30),
  additions: null,
  deletions: null,
  in_inbox: true,
  ...extra,
});

interface World {
  connected: boolean;
  events?: EventView_Serialize[];
  threads?: ThreadView[];
  tasks?: BlockSummary_Serialize[];
  pulls?: ForgeItemView_Serialize[];
  chats?: Block_Serialize[];
  files?: string[];
  calls?: [string, unknown][];
}

function mockWorld(world: World) {
  const account = { enabled: true, has_mail: true, id: "acc", account_id: "acc" };
  const accounts = world.connected ? [account] : [];
  mockIPC((command, args) => {
    world.calls?.push([command, args]);
    switch (command) {
      case "home_feed":
        return [
          { summary: task("f1", "First in feed", null), unread: false },
          { summary: task("f2", "Second in feed", null), unread: false },
        ];
      case "calendar_accounts":
      case "mail_accounts":
      case "forge_accounts":
      case "drive_accounts":
        return accounts;
      case "events":
        return world.events ?? [];
      case "mail_unread_counts":
        return [
          {
            account_id: "acc",
            folder: "INBOX",
            role: "inbox",
            category: "signal",
            unread: world.threads?.length ?? 0,
          },
        ];
      case "mail_threads":
        return world.threads ?? [];
      case "list_task_summaries":
        return world.tasks ?? [];
      case "forge_inbox":
        return world.pulls ?? [];
      case "drive_files":
        return {
          files: (world.files ?? []).map((name) => ({
            account_id: "acc",
            id: name,
            name,
            mime_type: "application/vnd.google-apps.document",
            modified_at: at(-20),
            owner: null,
            web_link: null,
            size: null,
            starred: false,
          })),
          problems: [],
        };
      case "list_blocks":
        return world.chats ?? [];
      default:
        return null;
    }
  });
}

const card = (name: string) => screen.findByRole("region", { name });
const cardNames = () =>
  [...document.querySelectorAll<HTMLElement>("[data-home-card]")].map(
    (element) => element.getAttribute("aria-label") ?? "",
  );

const cellsOf = (id: string) =>
  document.querySelector(`[data-home-card="${id}"]`)?.getAttribute("data-cells");

/** jsdom lays nothing out: give the grid a width where a column and its gap measure 200px. */
function measureGrid() {
  const grid = document.querySelector("[data-home-grid]") as HTMLElement;
  grid.getBoundingClientRect = () => ({ width: 1184, height: 800, left: 0, top: 0 }) as DOMRect;
}

function dragFrom(element: Element, dx: number, dy: number) {
  fireEvent.pointerDown(element, { button: 0, clientX: 500, clientY: 100, pointerId: 1 });
  fireEvent.pointerMove(element, { clientX: 500 + dx / 2, clientY: 100 + dy / 2, pointerId: 1 });
  fireEvent.pointerMove(element, { clientX: 500 + dx, clientY: 100 + dy, pointerId: 1 });
  fireEvent.pointerUp(element, { pointerId: 1 });
}

describe("Home dashboard", () => {
  it("fills each card from what the apps hold", async () => {
    mockWorld({
      connected: true,
      events: [
        event("e1", "Standup", -10, 20),
        event("e2", "Pricing workshop", 60, 120),
        event("e0", "Done earlier", -120, -60),
      ],
      threads: [thread("m1", "Priya Shah", "Launch date")],
      tasks: [
        task("t1", "Overdue thing", addDays(today, -1)),
        task("t2", "Due today", today),
        task("t3", "Later", addDays(today, 7)),
      ],
      pulls: [
        pull("p1", "Review me", {}),
        pull("p2", "My red PR", { involvement: "authored", ci: "failure" }),
        pull("p3", "My draft", { involvement: "authored", ci: "failure", state: "draft" }),
      ],
      files: ["Roadmap"],
      chats: [block("c1", "agent_chat", "Plan the week")],
    });
    render(() => <HomeView paneIndex={0} focused={false} />);

    const agenda = await card("Today");
    await within(agenda).findByText("Standup");
    expect(within(agenda).getByText("Now")).toBeTruthy();
    expect(within(agenda).getByText("Pricing workshop")).toBeTruthy();
    expect(within(agenda).queryByText("Done earlier")).toBeNull();

    const mail = await card("All inboxes");
    await within(mail).findByText("Priya Shah");
    expect(within(mail).getByText("Launch date")).toBeTruthy();

    const tasks = await card("Tasks");
    await within(tasks).findByText("Overdue thing");
    expect(within(tasks).getByText("Due today")).toBeTruthy();
    expect(within(tasks).getByText("Up next")).toBeTruthy();
    expect(within(tasks).getByText("Later")).toBeTruthy();

    const forges = await card("Forges");
    await within(forges).findByText("Review me");
    expect(within(forges).getByText("My red PR")).toBeTruthy();
    expect(within(forges).queryByText("My draft")).toBeNull();

    await within(await card("Drive")).findByText("Roadmap");
    const agents = await card("Agents");
    await within(agents).findByText("Plan the week");
    expect(within(agents).getByText("New conversation")).toBeTruthy();
    expect(screen.queryByText("Connect mail and calendar…")).toBeNull();
    // Two tasks due, one unread mail, one review asked of you.
    expect(screen.getByText("4 things need you")).toBeTruthy();

    fireEvent.click(within(agents).getByText("Plan the week"));
    expect(panelOpen()).toBe(true);
    expect(panelChat()).toBe("c1");
    fireEvent.click(within(agents).getByText("New conversation"));
    expect(panelChat()).toBeNull();
    setPanelOpen(false);
  });

  it("says so in one quiet line when a connected app has nothing", async () => {
    mockWorld({ connected: true });
    render(() => <HomeView paneIndex={0} focused={false} />);
    await within(await card("Today")).findByText("Nothing else today");
    await within(await card("All inboxes")).findByText("Inbox zero");
    await within(await card("Tasks")).findByText("No open tasks");
    await within(await card("Forges")).findByText("Nothing waiting for you.");
    await within(await card("Drive")).findByText("No files yet.");
    expect(screen.queryByText(/needs? you/)).toBeNull();
  });

  it("lists open tasks without a due date when nothing is due today", async () => {
    mockWorld({
      connected: true,
      tasks: [task("t1", "Someday", null), task("t2", "Next week", addDays(today, 7))],
    });
    render(() => <HomeView paneIndex={0} focused={false} />);
    const tasks = await card("Tasks");
    await within(tasks).findByText("Nothing due today");
    expect(within(tasks).getByText("Next week")).toBeTruthy();
    expect(within(tasks).getByText("Someday")).toBeTruthy();
    const titles = [...tasks.querySelectorAll("button span.flex-1")].map((el) => el.textContent);
    expect(titles).toEqual(["Next week", "Someday"]);
  });

  it("hides apps that aren't connected and offers one link to connect", async () => {
    mockWorld({ connected: false });
    render(() => <HomeView paneIndex={0} focused={false} />);
    await screen.findByText("Connect mail and calendar…");
    await card("Tasks");
    for (const name of ["Today", "All inboxes", "Forges", "Drive"]) {
      expect(screen.queryByRole("region", { name })).toBeNull();
    }
  });

  it("opens an item where it lives, and joins the meeting up next", async () => {
    const calls: [string, unknown][] = [];
    mockWorld({
      connected: true,
      events: [{ ...event("e1", "Sync", 30, 60), meet: "https://meet.example/abc" }],
      threads: [thread("m1", "Priya Shah", "Launch date")],
      calls,
    });
    render(() => <HomeView paneIndex={0} focused={false} />);
    fireEvent.click(await within(await card("All inboxes")).findByText("Launch date"));
    expect(activeRoute()).toEqual({ type: "block", id: "m1" });

    fireEvent.click(await within(await card("Today")).findByRole("button", { name: /Join/ }));
    await waitFor(() =>
      expect(calls).toContainEqual(["join_meeting", { url: "https://meet.example/abc" }]),
    );
  });

  it("leaves j/k/e/f to the feed, which has focus by default", async () => {
    mockWorld({ connected: true, tasks: [task("t2", "Due today", today)] });
    render(() => <HomeView paneIndex={0} focused={false} />);
    const list = await screen.findByRole("listbox", { name: "Home" });
    await within(list).findByText("Second in feed");
    expect(list.hasAttribute("data-autofocus")).toBe(true);
    expect(document.querySelectorAll("[data-autofocus]")).toHaveLength(1);
    expect(within(await card("Activity")).getByRole("listbox", { name: "Home" })).toBe(list);

    fireEvent.keyDown(list, { key: "j" });
    await waitFor(() =>
      expect(within(list).getByRole("option", { selected: true }).textContent).toContain(
        "Second in feed",
      ),
    );
    list.focus();
    fireEvent.keyDown(list, { key: "f" });
    expect(document.activeElement?.textContent).toBe("All");
  });

  it("shows untitled (free/busy) events as Busy, and folds all-day events into one line", async () => {
    const allDay = (id: string, title: string): EventView_Serialize => ({
      ...event(id, title, 0, 0),
      all_day: true,
      start: null,
      end: null,
      start_date: today,
      end_date: addDays(today, 1),
    });
    mockWorld({
      connected: true,
      events: [
        allDay("a1", "Offsite"),
        allDay("a2", ""),
        allDay("a3", "Holiday"),
        event("e1", "", 30, 60),
        event("e2", "  ", 90, 120),
      ],
    });
    render(() => <HomeView paneIndex={0} focused={false} />);
    const agenda = await card("Today");
    await waitFor(() => expect(within(agenda).getAllByText("Busy")).toHaveLength(3));
    const line = within(agenda).getByText("All day").closest("button") as HTMLElement;
    expect(line.textContent).toContain("Offsite");
    expect(line.textContent).toContain("+1");
    expect(line.title).toBe("Offsite, Busy, Holiday");
  });

  it("sizes drag steps by the live row height of a wide grid", async () => {
    const callbacks: ResizeObserverCallback[] = [];
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(callback: ResizeObserverCallback) {
          callbacks.push(callback);
        }
        observe(): void {}
        unobserve(): void {}
        disconnect(): void {}
      },
    );
    mockWorld({ connected: true });
    render(() => <HomeView paneIndex={0} focused={false} />);
    await card("Recent docs");
    measureGrid();
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(1500);
    for (const callback of callbacks) callback([], {} as ResizeObserver);

    const grid = document.querySelector("[data-home-grid]") as HTMLElement;
    const rowHeight = Number.parseInt(grid.style.gridAutoRows, 10);
    expect(rowHeight).toBeGreaterThan(MIN_ROW_HEIGHT);

    const mail = await card("All inboxes");
    expect(mail.style.height).toBe(`${cardHeight(4, rowHeight)}px`);
    dragFrom(mail.querySelector("[data-resize-handle]") as Element, 0, 2 * (rowHeight + GAP));
    expect(cellsOf("mail")).toBe("2,0,2,6");
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("moves a card by its header and resizes it by its corner, and remembers it", async () => {
    mockWorld({ connected: true });
    const { unmount } = render(() => <HomeView paneIndex={0} focused={false} />);
    await card("Recent docs");
    await waitFor(() => expect(cellsOf("tasks")).toBe("4,0,2,4"));
    measureGrid();

    const tasks = await card("Tasks");
    dragFrom(tasks.querySelector("header") as Element, -800, 0);
    expect(cellsOf("tasks")).toBe("0,0,2,4");
    expect(cellsOf("today")).toBe("0,4,2,4");
    expect(cardNames().slice(0, 2)).toEqual(["Tasks", "All inboxes"]);

    const mail = await card("All inboxes");
    dragFrom(mail.querySelector("[data-resize-handle]") as Element, 200, 128);
    expect(cellsOf("mail")).toBe("2,0,3,6");
    expect(cellsOf("activity")).toBe("2,6,4,9");

    unmount();
    render(() => <HomeView paneIndex={0} focused={false} />);
    await card("Recent docs");
    await waitFor(() => expect(cellsOf("mail")).toBe("2,0,3,6"));
    expect(cellsOf("tasks")).toBe("0,0,2,4");
    expect(JSON.parse(localStorage.getItem("orbit.home.layout") ?? "{}").version).toBe(2);
  });

  it("puts a card back where it was when the drag is cancelled", async () => {
    mockWorld({ connected: true });
    render(() => <HomeView paneIndex={0} focused={false} />);
    await card("Recent docs");
    measureGrid();
    const header = (await card("Tasks")).querySelector("header") as Element;
    fireEvent.pointerDown(header, { button: 0, clientX: 500, clientY: 100, pointerId: 1 });
    fireEvent.pointerMove(header, { clientX: -300, clientY: 100, pointerId: 1 });
    expect(document.querySelector("[data-home-placeholder]")).not.toBeNull();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(document.querySelector("[data-home-placeholder]")).toBeNull();
    expect(cellsOf("tasks")).toBe("4,0,2,4");
    expect(localStorage.getItem("orbit.home.layout")).toBeNull();
  });

  it("hides, adds back and resets cards from the menus", async () => {
    const user = userEvent.setup();
    mockWorld({ connected: true });
    const { unmount } = render(() => <HomeView paneIndex={0} focused={false} />);
    await card("Recent docs");
    await user.click(await screen.findByRole("button", { name: "Forges options" }));
    await user.click(await screen.findByRole("menuitem", { name: "Hide" }));
    await waitFor(() => expect(screen.queryByRole("region", { name: "Forges" })).toBeNull());
    // The hole closes: Drive rises under Today.
    expect(cellsOf("drive")).toBe("0,4,2,4");

    unmount();
    render(() => <HomeView paneIndex={0} focused={false} />);
    await card("Recent docs");
    expect(screen.queryByRole("region", { name: "Forges" })).toBeNull();

    await user.click(screen.getByRole("button", { name: "Add card" }));
    await user.click(await screen.findByRole("menuitem", { name: "Forges" }));
    await card("Forges");
    // Back below the others in its columns, under Agents.
    expect(cellsOf("forges")).toBe("0,12,2,5");

    await user.click(screen.getByRole("button", { name: "Add card" }));
    await user.click(await screen.findByRole("menuitem", { name: "Reset layout" }));
    expect(localStorage.getItem("orbit.home.layout")).toBeNull();
    await waitFor(() =>
      expect(cardNames().slice(0, 4)).toEqual(["Today", "All inboxes", "Tasks", "Forges"]),
    );
  });

  it("lays out only the cards on screen until the user arranges them", async () => {
    mockWorld({ connected: false });
    render(() => <HomeView paneIndex={0} focused={false} />);
    await card("Agents");
    await waitFor(() => expect(cellsOf("tasks")).toBe("0,0,2,4"));
    expect(cellsOf("activity")).toBe("2,0,4,9");
    expect(cellsOf("agents")).toBe("0,4,2,4");
  });
});
