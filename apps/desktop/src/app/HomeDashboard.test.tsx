import { fireEvent, render, screen, waitFor, within } from "@solidjs/testing-library";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import userEvent from "@testing-library/user-event";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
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
import { activeRoute } from "./state";

// Events placed "in 30 minutes" must stay on today's card whatever the hour the suite runs;
// hoisted so the app's clock, created when its module loads, reads noon too.
vi.hoisted(() => {
  const noon = new Date();
  noon.setHours(12, 0, 0, 0);
  vi.useFakeTimers({ toFake: ["Date"], now: noon });
});

afterEach(() => {
  clearMocks();
  localStorage.clear();
});

afterAll(() => {
  vi.useRealTimers();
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
  has_attachments: false,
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
/** The cards of the left (0) or right (1) column, top to bottom. */
const column = (index: number) =>
  [
    ...(document
      .querySelector("[data-home-grid]")
      ?.children[index]?.querySelectorAll("[data-home-card]") ?? []),
  ].map((element) => element.getAttribute("aria-label") ?? "");

/** Every card on screen, as a user who kept the old grid's cards would have it. */
const showEveryCard = () =>
  localStorage.setItem(
    "orbit.home.layout",
    JSON.stringify({
      version: 3,
      left: ["today", "tasks", "drive", "forges", "agents", "notes"],
      right: ["mail", "activity"],
      hidden: [],
    }),
  );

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
        task("t2", "Ship today", today),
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
    showEveryCard();
    render(() => <HomeView paneIndex={0} focused={false} />);

    const agenda = await card("Today");
    await within(agenda).findByText("Standup");
    expect(within(agenda).getByText("Pricing workshop")).toBeTruthy();
    expect(within(agenda).queryByText("Done earlier")).toBeNull();

    const mail = await card("Inbox");
    await within(mail).findByText("Priya Shah");
    expect(within(mail).getByText("Inbox · 1 unread")).toBeTruthy();
    expect(within(mail).getByText("Launch date")).toBeTruthy();

    const tasks = await card("Due today");
    await within(tasks).findByText("Overdue thing");
    expect(within(tasks).getByText("Ship today")).toBeTruthy();
    // Something is due: what comes later stays in Tasks.
    expect(within(tasks).queryByText("Later")).toBeNull();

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
    showEveryCard();
    render(() => <HomeView paneIndex={0} focused={false} />);
    await within(await card("Today")).findByText("Nothing else today");
    await within(await card("Inbox")).findByText("Inbox zero");
    await within(await card("Due today")).findByText("No open tasks");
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
    const tasks = await card("Due today");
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
    await card("Due today");
    for (const name of ["Today", "Inbox", "Forges", "Drive"]) {
      expect(screen.queryByRole("region", { name })).toBeNull();
    }
  });

  it("opens an item where it lives, and joins a meeting from its Meet link", async () => {
    const calls: [string, unknown][] = [];
    mockWorld({
      connected: true,
      events: [{ ...event("e1", "Sync", -10, 60), meet: "https://meet.example/abc" }],
      threads: [thread("m1", "Priya Shah", "Launch date")],
      calls,
    });
    render(() => <HomeView paneIndex={0} focused={false} />);
    fireEvent.click(await within(await card("Inbox")).findByText("Launch date"));
    expect(activeRoute()).toEqual({ type: "block", id: "m1" });

    fireEvent.click(await within(await card("Today")).findByRole("button", { name: "Join Sync" }));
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
    expect(within(await card("What changed")).getByRole("listbox", { name: "Home" })).toBe(list);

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

  it("opens on the designed columns and offers the other cards from a card's right-click", async () => {
    mockWorld({ connected: true, files: ["Roadmap"] });
    render(() => <HomeView paneIndex={0} focused={false} />);
    await within(await card("Drive")).findByText("Roadmap");
    expect(column(0)).toEqual(["Today", "Due today", "Drive"]);
    expect(column(1)).toEqual(["Inbox", "What changed"]);
    expect(screen.queryByRole("button", { name: "Add card" })).toBeNull();

    const user = userEvent.setup();
    const header = (await card("Drive")).querySelector("header") as HTMLElement;
    await user.pointer({ keys: "[MouseRight]", target: header });
    await user.click(await screen.findByRole("menuitem", { name: "Show Forges" }));
    await card("Forges");
    expect(column(0)).toEqual(["Today", "Due today", "Drive", "Forges"]);
  });

  it("keeps Add card on screen once every card is hidden", async () => {
    const all = ["today", "tasks", "drive", "forges", "agents", "notes", "mail", "activity"];
    localStorage.setItem(
      "orbit.home.layout",
      JSON.stringify({ version: 3, left: all.slice(0, 6), right: all.slice(6), hidden: all }),
    );
    mockWorld({ connected: true });
    render(() => <HomeView paneIndex={0} focused={false} />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Add card" }));
    await user.click(await screen.findByRole("menuitem", { name: "Drive" }));
    await card("Drive");
  });

  it("shows a saved grid's cards in the designed columns, the extra ones under Drive", async () => {
    // The grid an existing user kept: every card on screen.
    localStorage.setItem(
      "orbit.home.layout",
      JSON.stringify({
        version: 2,
        cards: ["today", "mail", "tasks", "forges", "activity", "drive", "agents", "notes"].map(
          (id, index) => ({ id, x: (index % 3) * 2, y: index, w: 2, h: 4, hidden: false }),
        ),
      }),
    );
    mockWorld({ connected: true });
    render(() => <HomeView paneIndex={0} focused={false} />);
    for (const name of ["Drive", "Recent docs", "Agents", "Forges"]) await card(name);
    expect(column(0)).toEqual(["Today", "Due today", "Drive", "Forges", "Agents", "Recent docs"]);
    expect(column(1)).toEqual(["Inbox", "What changed"]);
  });

  it("moves, sends across and hides cards from a right-click on their header", async () => {
    const user = userEvent.setup();
    mockWorld({ connected: true });
    const { unmount } = render(() => <HomeView paneIndex={0} focused={false} />);
    await card("Drive");
    const rightClick = async (name: string, item: string) => {
      const header = (await card(name)).querySelector("header") as HTMLElement;
      await user.pointer({ keys: "[MouseRight]", target: header });
      await user.click(await screen.findByRole("menuitem", { name: item }));
    };

    await rightClick("Drive", "Move up");
    expect(column(0)).toEqual(["Today", "Drive", "Due today"]);
    await rightClick("Today", "Move to the right column");
    expect(column(1)).toEqual(["Inbox", "Today", "What changed"]);
    await rightClick("Due today", "Hide");
    await waitFor(() => expect(screen.queryByRole("region", { name: "Due today" })).toBeNull());

    unmount();
    render(() => <HomeView paneIndex={0} focused={false} />);
    await card("Drive");
    expect(column(0)).toEqual(["Drive"]);
    expect(column(1)).toEqual(["Inbox", "Today", "What changed"]);

    await rightClick("Drive", "Reset layout");
    expect(localStorage.getItem("orbit.home.layout")).toBeNull();
    await waitFor(() => expect(column(0)).toEqual(["Today", "Due today", "Drive"]));
  });
});
