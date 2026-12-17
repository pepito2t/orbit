import { fireEvent, render, screen, waitFor, within } from "@solidjs/testing-library";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import userEvent from "@testing-library/user-event";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import type {
  Block_Serialize,
  BlockSummary_Serialize,
  EventView_Serialize,
  FeedItem_Serialize,
  ForgeItemView_Serialize,
  KanbanCard_Serialize,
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

const summary = (id: string, title: string): BlockSummary_Serialize => ({
  block: block(id, "doc", title),
  status: null,
  priority: null,
  due: null,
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
  microsoft: false,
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
  pulls?: ForgeItemView_Serialize[];
  chats?: Block_Serialize[];
  files?: string[];
  /** Trello cards of one board; absent: Trello isn't connected. */
  trello?: KanbanCard_Serialize[];
  feed?: FeedItem_Serialize[];
  calls?: [string, unknown][];
}

const trelloCard = (
  id: string,
  title: string,
  due: string | null,
  extra: Partial<KanbanCard_Serialize> = {},
): KanbanCard_Serialize => ({
  id,
  column_id: "doing",
  title,
  pos: 1,
  url: `https://trello.com/c/${id}`,
  labels: [],
  members: [],
  due,
  due_complete: false,
  checklist: null,
  ...extra,
});

function mockWorld(world: World) {
  const account = { enabled: true, has_mail: true, id: "acc", account_id: "acc" };
  const accounts = world.connected ? [account] : [];
  mockIPC((command, args) => {
    world.calls?.push([command, args]);
    switch (command) {
      case "home_feed":
        return (
          world.feed ?? [
            { summary: summary("f1", "First in feed"), unread: false },
            { summary: summary("f2", "Second in feed"), unread: false },
          ]
        );
      case "trello_status":
        return {
          available: true,
          accounts: world.trello
            ? [{ id: "ta", name: "Me", username: "me", avatar_url: null, revoked: false }]
            : [],
        };
      case "trello_boards":
        return [
          {
            id: "tb",
            name: "Launch",
            workspace: null,
            workspace_id: null,
            url: "https://trello.com/b/tb",
            account: "ta",
          },
        ];
      case "trello_board":
        return {
          columns: [{ id: "doing", name: "Doing" }],
          cards: world.trello ?? [],
          labels: [],
          members: [],
        };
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
      left: ["today", "drive", "forges", "agents", "notes"],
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

    const forges = await card("Forges");
    await within(forges).findByText("Review me");
    expect(within(forges).getByText("My red PR")).toBeTruthy();
    expect(within(forges).queryByText("My draft")).toBeNull();

    await within(await card("Drive")).findByText("Roadmap");
    const agents = await card("Agents");
    await within(agents).findByText("Plan the week");
    expect(within(agents).getByText("New conversation")).toBeTruthy();
    expect(screen.queryByText("Connect mail and calendar…")).toBeNull();
    // One unread mail, one review asked of you; no tasks card any more (ADR 0071).
    expect(screen.getByText("2 things need you")).toBeTruthy();
    expect(screen.queryByRole("region", { name: "Due today" })).toBeNull();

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
    await within(await card("Forges")).findByText("Nothing waiting for you.");
    await within(await card("Drive")).findByText("No files yet.");
    expect(screen.queryByText(/needs? you/)).toBeNull();
  });

  it("hides apps that aren't connected and offers one link to connect", async () => {
    mockWorld({ connected: false });
    render(() => <HomeView paneIndex={0} focused={false} />);
    await screen.findByText("Connect mail and calendar…");
    await card("What changed");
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
    mockWorld({ connected: true });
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
    expect(column(0)).toEqual(["Today", "Drive"]);
    expect(column(1)).toEqual(["Inbox", "What changed"]);
    expect(screen.queryByRole("button", { name: "Add card" })).toBeNull();

    const user = userEvent.setup();
    const header = (await card("Drive")).querySelector("header") as HTMLElement;
    await user.pointer({ keys: "[MouseRight]", target: header });
    await user.click(await screen.findByRole("menuitem", { name: "Show Forges" }));
    await card("Forges");
    expect(column(0)).toEqual(["Today", "Drive", "Forges"]);
  });

  it("keeps Add card on screen once every card is hidden", async () => {
    const all = ["today", "drive", "forges", "agents", "notes", "mail", "activity"];
    localStorage.setItem(
      "orbit.home.layout",
      JSON.stringify({ version: 3, left: all.slice(0, 5), right: all.slice(5), hidden: all }),
    );
    mockWorld({ connected: true });
    render(() => <HomeView paneIndex={0} focused={false} />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Add card" }));
    await user.click(await screen.findByRole("menuitem", { name: "Drive" }));
    await card("Drive");
  });

  it("shows a saved grid's cards in the designed columns, without the retired tasks card", async () => {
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
    expect(column(0)).toEqual(["Today", "Drive", "Forges", "Agents", "Recent docs"]);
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
    expect(column(0)).toEqual(["Drive", "Today"]);
    await rightClick("Today", "Move to the right column");
    expect(column(1)).toEqual(["Inbox", "Today", "What changed"]);
    await rightClick("Inbox", "Hide");
    await waitFor(() => expect(screen.queryByRole("region", { name: "Inbox" })).toBeNull());

    unmount();
    render(() => <HomeView paneIndex={0} focused={false} />);
    await card("Drive");
    expect(column(0)).toEqual(["Drive"]);
    expect(column(1)).toEqual(["Today", "What changed"]);

    await rightClick("Drive", "Reset layout");
    expect(localStorage.getItem("orbit.home.layout")).toBeNull();
    await waitFor(() => expect(column(0)).toEqual(["Today", "Drive"]));
  });

  it("lists the Trello cards due today or overdue, and completes one from its circle", async () => {
    const calls: [string, unknown][] = [];
    mockWorld({
      connected: true,
      calls,
      trello: [
        trelloCard("c1", "Draft press kit", at(60), {
          labels: [{ id: "l1", name: "marketing", color: "pink" }],
        }),
        trelloCard("c2", "Set up status page", at(-60 * 48)),
        trelloCard("c3", "Next week", at(60 * 24 * 7)),
        trelloCard("c4", "Already done", at(-60), { due_complete: true }),
        trelloCard("c5", "In an archived list", at(-60), { column_id: "gone" }),
        trelloCard("c6", "No date", null),
      ],
    });
    render(() => <HomeView paneIndex={0} focused={false} />);
    const due = await card("Due today");
    await within(due).findByText("Draft press kit");
    // Overdue first, then today's; the others aren't due.
    const titles = within(due)
      .getAllByRole("button", { name: /^(?!Complete|Due today)/ })
      .map((button) => button.textContent);
    expect(titles).toEqual(["Set up status page", "Draft press kit"]);
    expect(within(due).getByText("marketing")).toBeTruthy();
    expect(within(due).getByText("Today")).toBeTruthy();
    expect(screen.getByText("2 things need you")).toBeTruthy();
    expect(column(0)).toEqual(["Today", "Due today", "Drive"]);

    fireEvent.click(within(due).getByRole("button", { name: "Complete Draft press kit" }));
    await waitFor(() =>
      expect(calls).toContainEqual([
        "trello_set_due_complete",
        { account: "ta", board: "tb", card: "c1", complete: true },
      ]),
    );
    expect(within(due).queryByText("Draft press kit")).toBeNull();
  });

  it("shows more tasks and files when the window is tall, and fewer when it shrinks", async () => {
    let height = 1000;
    const callbacks: (() => void)[] = [];
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(callback: () => void) {
          callbacks.push(callback);
        }
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
    const rows = (name: string) =>
      screen.getByRole("region", { name }).querySelectorAll('[class*="h-10 "],[class*="h-9.5"]')
        .length;
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockImplementation(() => height);
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(
      () => 200 + 40 * (rows("Due today") + rows("Drive")),
    );
    document.documentElement.style.fontSize = "16px";
    const shownRows = () => [
      screen.getAllByRole("button", { name: /^Complete Task/ }).length,
      screen.getAllByText(/^File \d+$/).length,
    ];
    const resize = (to: number) => {
      height = to;
      for (let pass = 0; pass < 3; pass++) for (const callback of callbacks) callback();
    };
    try {
      mockWorld({
        connected: true,
        files: Array.from({ length: 20 }, (_, index) => `File ${index}`),
        trello: Array.from({ length: 8 }, (_, index) =>
          trelloCard(`c${index}`, `Task ${index}`, at(-60 * 48)),
        ),
      });
      render(() => <HomeView paneIndex={0} focused={false} />);
      await screen.findByText("Task 0");
      await screen.findByText("File 0");
      expect(shownRows()).toEqual([5, 3]);

      resize(1000);
      expect(shownRows()).toEqual([8, 12]);
      resize(600);
      expect(shownRows()).toEqual([6, 3]);
      resize(300);
      expect(shownRows()).toEqual([5, 3]);
    } finally {
      document.documentElement.style.fontSize = "";
      vi.restoreAllMocks();
      vi.unstubAllGlobals();
    }
  });

  it("leaves Due today out while Trello isn't connected or nothing is due", async () => {
    mockWorld({ connected: true, files: ["Roadmap"] });
    const { unmount } = render(() => <HomeView paneIndex={0} focused={false} />);
    await within(await card("Drive")).findByText("Roadmap");
    expect(screen.queryByRole("region", { name: "Due today" })).toBeNull();
    unmount();

    mockWorld({
      connected: true,
      files: ["Roadmap"],
      trello: [trelloCard("c3", "Later", at(60 * 24 * 7))],
    });
    render(() => <HomeView paneIndex={0} focused={false} />);
    await within(await card("Drive")).findByText("Roadmap");
    expect(screen.queryByRole("region", { name: "Due today" })).toBeNull();
  });

  it("says in the feed what happened, and leaves out the mail the inbox card shows", async () => {
    const item = (
      id: string,
      kind: Block_Serialize["kind"],
      title: string,
    ): FeedItem_Serialize => ({
      summary: { ...summary(id, title), block: block(id, kind, title) },
      unread: false,
    });
    mockWorld({
      connected: true,
      threads: [thread("m1", "Priya Shah", "Launch date")],
      pulls: [pull("p1", "Add the dune palette", { number: 482, author: "maya" })],
      feed: [
        item("m1", "mail_thread", "Launch date"),
        item("p1", "pull_request", "Add the dune palette"),
        item("d1", "doc", "Pricing model"),
      ],
    });
    render(() => <HomeView paneIndex={0} focused={false} />);
    const list = await screen.findByRole("listbox", { name: "Home" });
    await within(list).findByText("PR #482 · Add the dune palette");
    expect(within(list).getByText("maya requested your review")).toBeTruthy();
    expect(within(list).getByText("Doc edited")).toBeTruthy();
    await waitFor(() => expect(within(list).queryByText("Launch date")).toBeNull());
  });
});
