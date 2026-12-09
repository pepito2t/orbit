import { fireEvent, render, screen, waitFor, within } from "@solidjs/testing-library";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { afterEach, describe, expect, it } from "vitest";
import type {
  Block_Serialize,
  BlockSummary_Serialize,
  EventView_Serialize,
  ForgeItemView_Serialize,
  ThreadView,
} from "../bindings";
import { addDays, localDay } from "./calendar";
import { HomeView } from "./HomeView";
import { activeRoute } from "./state";

afterEach(() => clearMocks());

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
  involvement: "review_requested",
  ci: null,
  labels: [],
  updated_at: at(-30),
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

const overview = () => screen.findByRole("region", { name: "At a glance" });
const card = async (name: string) => within(await overview()).findByRole("region", { name });

describe("Home overview", () => {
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

    const mail = await card("Important");
    await within(mail).findByText("Priya Shah");
    expect(within(mail).getByText("Launch date")).toBeTruthy();

    const tasks = await card("Tasks");
    await within(tasks).findByText("Overdue thing");
    expect(within(tasks).getByText("Due today")).toBeTruthy();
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
  });

  it("says so in one quiet line when a connected app has nothing", async () => {
    mockWorld({ connected: true });
    render(() => <HomeView paneIndex={0} focused={false} />);
    const region = await overview();
    await within(region).findByText("Nothing else today");
    await within(region).findByText("Inbox zero");
    await within(region).findByText("Nothing due today");
    await within(region).findByText("Nothing waiting for you.");
    await within(region).findByText("No files yet.");
  });

  it("hides apps that aren't connected and offers one link to connect", async () => {
    mockWorld({ connected: false });
    render(() => <HomeView paneIndex={0} focused={false} />);
    await screen.findByText("Connect mail and calendar…");
    const region = await overview();
    await within(region).findByRole("region", { name: "Tasks" });
    for (const name of ["Today", "Important", "Forges", "Drive"]) {
      expect(within(region).queryByRole("region", { name })).toBeNull();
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
    fireEvent.click(await within(await card("Important")).findByText("Launch date"));
    expect(activeRoute()).toEqual({ type: "block", id: "m1" });

    fireEvent.click(await within(await card("Today")).findByRole("button", { name: /Join/ }));
    await waitFor(() =>
      expect(calls).toContainEqual(["join_meeting", { url: "https://meet.example/abc" }]),
    );
  });

  it("leaves j/k to the feed and folds away with o, remembered", async () => {
    mockWorld({ connected: true, tasks: [task("t2", "Due today", today)] });
    render(() => <HomeView paneIndex={0} focused={false} />);
    const list = await screen.findByRole("listbox", { name: "Home" });
    await within(list).findByText("Second in feed");
    await within(await card("Tasks")).findByText("Due today");

    fireEvent.keyDown(list, { key: "j" });
    await waitFor(() =>
      expect(within(list).getByRole("option", { selected: true }).textContent).toContain(
        "Second in feed",
      ),
    );

    fireEvent.keyDown(list, { key: "o" });
    await waitFor(() => expect(screen.queryByRole("region", { name: "Tasks" })).toBeNull());
    expect(localStorage.getItem("orbit.home.overview")).toBe("hidden");
    expect(screen.getByRole("button", { name: "Show overview" })).toBeTruthy();

    fireEvent.keyDown(list, { key: "o" });
    await card("Tasks");
    expect(localStorage.getItem("orbit.home.overview")).toBe("shown");
  });
});
