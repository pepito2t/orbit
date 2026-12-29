import { cleanup, fireEvent, render, screen, waitFor, within } from "@solidjs/testing-library";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { MailAccountView, MailView as Message, ThreadView } from "../bindings";
import { createKeymap } from "../keymap/keymap";
import { writeSetting } from "../settings/settings-file";
import { notifyDataChanged } from "./blocks";
import { initialLayout } from "./layout";
import { MailSidebar } from "./MailSidebar";
import { MailSnoozeDialog } from "./MailSnoozeDialog";
import { MailView } from "./MailView";
import { composing, setComposing, setMailPlace } from "./mail";
import { mailCommands } from "./mail-keys";
import { toast, undoLast, updateLayout } from "./state";

// jsdom has no layout: pretend the pane is wide enough for the reading pane.
let paneWidth = 1200;
Object.defineProperty(HTMLElement.prototype, "clientWidth", {
  configurable: true,
  get: () => paneWidth,
});

// The mail keys go through the app's keymap, listening on the window as in the app.
const keymap = createKeymap(mailCommands);
beforeEach(() => {
  setMailPlace({ account: null, mailbox: "signal" });
  window.addEventListener("keydown", keymap.handleKeyDown);
});

afterEach(() => {
  window.removeEventListener("keydown", keymap.handleKeyDown);
  paneWidth = 1200;
  document.documentElement.style.fontSize = "";
  clearMocks();
  setMailPlace({ account: null, mailbox: "signal" });
  setComposing(null);
  // `t` opens the new task in a split.
  updateLayout(() => initialLayout());
});

const account: MailAccountView = {
  id: "a1",
  name: "Thomas",
  email: "me@orbit.test",
  google: false,
  provider: "imap",
  has_mail: true,
  avatar: null,
  last_sync_at: new Date().toISOString(),
  last_error: null,
};

const thread = (id: string, subject: string): ThreadView => ({
  id,
  account_id: account.id,
  subject,
  category: "signal",
  last_at: new Date().toISOString(),
  account_email: account.email,
  people: ["Camille"],
  sender: "camille@orbit.test",
  snippet: "Les chiffres sont prêts",
  messages: 1,
  unread: 1,
  starred: false,
  has_attachments: false,
  labels: [],
});

const bills = {
  account_id: account.id,
  name: "Bills",
  display: "Bills",
  role: null,
  selectable: true,
  delimiter: "/",
};

const message = (threadId: string): Message => ({
  id: `${threadId}-m1`,
  account_id: account.id,
  subject: "Budget Q1",
  from: { name: "Camille", address: "camille@x.ch" },
  reply_to: [],
  to: [
    { name: null, address: account.email },
    { name: "Léa", address: "lea@x.ch" },
  ],
  cc: [],
  sent_at: new Date().toISOString(),
  body: `Body of ${threadId}`,
  attachments: [],
  truncated: false,
  seen: true,
  outgoing: false,
  draft: false,
  starred: false,
  labels: [],
});

interface Call {
  command: string;
  args: Record<string, unknown>;
}

/** The Mail view in the focused pane, with two threads; every IPC call is recorded. */
async function setup(options: { sidebar?: boolean } = {}) {
  const calls: Call[] = [];
  mockIPC((command, args) => {
    calls.push({ command, args: args as Record<string, unknown> });
    if (command === "mail_accounts") return [account];
    if (command === "mail_folders") return [bills];
    if (command === "mail_threads") return [thread("t1", "Budget Q1"), thread("t2", "Promo")];
    if (command === "search_mail") return [{ ...thread("t9", "Old invoice"), folder: "Bills" }];
    if (command === "search_mail_server")
      return {
        threads: ["t8"],
        more: false,
        failures: [{ account: "other@orbit.test", message: "Timed out" }],
      };
    if (command === "mail_thread") return [message((args as { id: string }).id)];
    if (command === "get_block") return { id: (args as { id: string }).id, title: "Budget Q1" };
    if (command === "trello_board") return { columns: [{ id: "l1", name: "Inbox" }], cards: [] };
    if (command === "trello_create_card") return { id: "c1" };
    if (command === "mail_unread_counts") return [];
    return null;
  });
  writeSetting("trello.defaultList", { account: "a1", board: "b1", list: "l1" });
  const user = userEvent.setup();
  render(() => (
    <>
      {options.sidebar && <MailSidebar />}
      <section data-pane-index="0" tabIndex={-1}>
        <MailView paneIndex={0} focused />
      </section>
    </>
  ));
  const list = await screen.findByRole("listbox", { name: "Important" });
  await waitFor(() => expect(list.textContent).toContain("Promo"));
  await waitFor(() => expect(document.activeElement).toBe(list));
  return { calls, user, list };
}

const called = (calls: Call[], command: string) => calls.filter((c) => c.command === command);

/** Each key and what it should do to thread `id`. */
const THREAD_KEYS: [string, string, (calls: Call[], id: string) => void][] = [
  [
    "e",
    "archives",
    (calls, id) => expect(called(calls, "archive_mail_thread")[0]?.args.id).toBe(id),
  ],
  ["#", "trashes", (calls, id) => expect(called(calls, "trash_mail_thread")[0]?.args.id).toBe(id)],
  [
    "{Backspace}",
    "trashes with ⌫",
    (calls, id) => expect(called(calls, "trash_mail_thread")[0]?.args.id).toBe(id),
  ],
  ["s", "stars", (calls, id) => expect(called(calls, "star_mail_thread")[0]?.args.id).toBe(id)],
  [
    "u",
    "marks read",
    (calls, id) =>
      expect(called(calls, "set_mail_thread_seen")[0]?.args).toEqual({ id, seen: true }),
  ],
  [
    "!",
    "marks spam",
    (calls, id) =>
      expect(called(calls, "move_mail_thread")[0]?.args).toMatchObject({
        id,
        to: { role: "spam" },
      }),
  ],
  [
    "{Shift>}U{/Shift}",
    "marks unread",
    (calls, id) =>
      expect(called(calls, "set_mail_thread_seen")[0]?.args).toEqual({ id, seen: false }),
  ],
  [
    "{Shift>}I{/Shift}",
    "marks read",
    (calls, id) =>
      expect(called(calls, "set_mail_thread_seen")[0]?.args).toEqual({ id, seen: true }),
  ],
  [
    "t",
    "turns it into a Trello card in the default list, linking back",
    (calls, id) =>
      expect(called(calls, "trello_create_card")[0]?.args).toEqual({
        account: "a1",
        board: "b1",
        column: "l1",
        title: "Budget Q1",
        description: `[Budget Q1](orbit://block/${id})`,
      }),
  ],
  ["r", "replies", (_, id) => expect(composing()).toMatchObject({ replyTo: `${id}-m1`, cc: "" })],
  [
    "{Shift>}R{/Shift}",
    "replies to all",
    (_, id) => expect(composing()).toMatchObject({ replyTo: `${id}-m1`, cc: "Léa <lea@x.ch>" }),
  ],
  [
    "f",
    "forwards",
    (_, id) => expect(composing()).toMatchObject({ forwarding: `${id}-m1`, to: "", replyTo: null }),
  ],
];

describe("Mail keys", () => {
  it.each(THREAD_KEYS)(
    "in the list after a click, %s %s the clicked thread",
    async (key, _, check) => {
      const { calls, user, list } = await setup();
      await user.click(within(list).getByText("Promo"));
      await user.keyboard("{Escape}");
      expect(document.activeElement).toBe(list);
      expect(screen.queryByRole("complementary", { name: "Reading" })).toBeNull();
      await user.keyboard(key);
      await waitFor(() => check(calls, "t2"));
    },
  );

  it.each(THREAD_KEYS.filter(([, does]) => !does.startsWith("replies")))(
    "in the reader opened by a click, %s %s that thread",
    async (key, _, check) => {
      const { calls, user, list } = await setup();
      await user.click(within(list).getByText("Promo"));
      await waitFor(() =>
        expect(document.activeElement).toBe(screen.getByRole("article", { name: "Promo" })),
      );
      await user.keyboard(key);
      await waitFor(() => check(calls, "t2"));
    },
  );

  it("replying to the opened thread goes to its reply box, and Esc gives the keys back", async () => {
    const { calls, user, list } = await setup();
    await user.click(within(list).getByText("Promo"));
    const box = await screen.findByRole("textbox", { name: "Reply" });
    const reader = screen.getByRole("article", { name: "Promo" });
    await user.keyboard("r");
    expect(document.activeElement).toBe(box);
    expect((box as HTMLTextAreaElement).value).toBe("");
    await user.keyboard("{Escape}");
    expect(document.activeElement).toBe(reader);
    await user.keyboard("{Shift>}R{/Shift}");
    expect(document.activeElement).toBe(box);
    expect(screen.getByRole("button", { name: "Reply all", pressed: true })).toBeTruthy();
    expect(composing()).toBeNull();
    await user.keyboard("{Escape}e");
    await waitFor(() => expect(called(calls, "archive_mail_thread")[0]?.args.id).toBe("t2"));
  });

  it("snoozing the opened thread opens the next one", async () => {
    const { calls, user, list } = await setup();
    render(() => <MailSnoozeDialog />);
    await user.click(within(list).getByText("Budget Q1"));
    await user.click(await screen.findByRole("button", { name: "Snooze" }));
    await user.click(await screen.findByRole("button", { name: "Tomorrow, 9:00" }));
    await waitFor(() => expect(called(calls, "snooze_mail_thread")[0]?.args.id).toBe("t1"));
    await screen.findByRole("article", { name: "Promo" });
  });

  it("archiving the opened thread leaves the selection on another thread alone", async () => {
    const archived: unknown[] = [];
    mockIPC((command, args) => {
      if (command === "archive_mail_thread") archived.push((args as { id: string }).id);
      if (command === "mail_accounts") return [account];
      if (command === "mail_threads")
        return [thread("t1", "Budget Q1"), thread("t2", "Promo"), thread("t3", "Facture")].filter(
          (entry) => !archived.includes(entry.id),
        );
      if (command === "mail_thread") return [message((args as { id: string }).id)];
      return command === "mail_folders" || command === "mail_unread_counts" ? [] : null;
    });
    const user = userEvent.setup();
    render(() => (
      <section data-pane-index="0" tabIndex={-1}>
        <MailView paneIndex={0} focused />
      </section>
    ));
    const list = await screen.findByRole("listbox", { name: "Important" });
    await waitFor(() => expect(list.textContent).toContain("Facture"));
    await user.click(within(list).getByText("Budget Q1"));
    await screen.findByRole("article", { name: "Budget Q1" });
    list.focus();
    await user.keyboard("j");
    expect(within(list).getByRole("option", { selected: true }).textContent).toContain("Promo");
    await user.click(screen.getByRole("button", { name: "Archive" }));
    await waitFor(() => expect(archived).toEqual(["t1"]));
    const current = () => screen.getByRole("listbox", { name: "Important" });
    await waitFor(() => expect(current().textContent).not.toContain("Budget Q1"));
    expect(within(current()).getByRole("option", { selected: true }).textContent).toContain(
      "Promo",
    );
  });

  it("acts right after the view opens, on the first thread", async () => {
    const { calls, user } = await setup();
    await user.keyboard("e");
    await waitFor(() => expect(called(calls, "archive_mail_thread")[0]?.args.id).toBe("t1"));
  });

  it("with the mouse: a click reads, the reader's Close goes back, compose starts a message", async () => {
    const { user, list } = await setup({ sidebar: true });
    await user.click(within(list).getByText("Promo"));
    await screen.findByRole("article", { name: "Promo" });
    await user.click(screen.getByRole("button", { name: "More actions" }));
    await user.click(await screen.findByRole("menuitem", { name: "Close" }));
    expect(screen.queryByRole("article")).toBeNull();
    expect(document.activeElement).toBe(list);

    setComposing(null);
    await user.click(screen.getByRole("button", { name: "New mail" }));
    expect(composing()).toMatchObject({ subject: "", replyTo: null });
  });

  it("j and k move the selection, Enter opens it, Esc closes it", async () => {
    const { user, list } = await setup();
    await user.keyboard("j");
    expect(within(list).getByRole("option", { selected: true }).textContent).toContain("Promo");
    await user.keyboard("k");
    expect(within(list).getByRole("option", { selected: true }).textContent).toContain("Budget");
    await user.keyboard("{Enter}");
    const reader = await screen.findByRole("article", { name: "Budget Q1" });
    await waitFor(() => expect(document.activeElement).toBe(reader));
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("article")).toBeNull();
    expect(document.activeElement).toBe(list);
  });

  it("j and k in the reader open the next and previous threads", async () => {
    const { user, list } = await setup();
    await user.click(within(list).getByText("Budget Q1"));
    await user.keyboard("j");
    const next = await screen.findByRole("article", { name: "Promo" });
    await waitFor(() => expect(document.activeElement).toBe(next));
    await user.keyboard("k");
    await screen.findByRole("article", { name: "Budget Q1" });
  });

  it("the reader opens only where it fits, at the current text size", async () => {
    paneWidth = 700;
    const first = await setup();
    await first.user.click(within(first.list).getByText("Promo"));
    await screen.findByRole("article", { name: "Promo" });
    cleanup();
    clearMocks();

    document.documentElement.style.fontSize = "24px";
    const second = await setup();
    await second.user.click(within(second.list).getByText("Promo"));
    expect(screen.queryByRole("article")).toBeNull();
  });

  it("v opens the folder picker and c a new message, from the list and the reader", async () => {
    const { user, list } = await setup();
    await user.keyboard("v");
    await screen.findByRole("dialog");
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    await user.click(within(list).getByText("Promo"));
    await user.keyboard("c");
    expect(composing()).toMatchObject({ subject: "", replyTo: null });
  });

  it("a mailbox clicked in the sidebar hands the keys to its threads", async () => {
    const { calls, user } = await setup({ sidebar: true });
    const mailboxes = await screen.findByRole("listbox", { name: "Mailboxes" });
    await user.click(within(mailboxes).getByText("Snoozed"));
    const other = await screen.findByRole("listbox", { name: "Snoozed" });
    await waitFor(() => expect(document.activeElement).toBe(other));
    await user.keyboard("{Backspace}");
    await waitFor(() => expect(called(calls, "trash_mail_thread")[0]?.args.id).toBe("t1"));
  });

  it("archiving from the reader opens the next thread, and the last one closes it", async () => {
    const gone = new Set<string>();
    mockIPC((command, args) => {
      if (command === "archive_mail_thread") gone.add((args as { id: string }).id);
      if (command === "mail_accounts") return [account];
      if (command === "mail_threads")
        return [thread("t1", "Budget Q1"), thread("t2", "Promo")].filter((t) => !gone.has(t.id));
      if (command === "mail_thread") return [message((args as { id: string }).id)];
      return command === "mail_folders" || command === "mail_unread_counts" ? [] : null;
    });
    const user = userEvent.setup();
    render(() => <MailView paneIndex={0} focused />);
    const list = await screen.findByRole("listbox", { name: "Important" });
    await user.click(await within(list).findByText("Budget Q1"));
    await user.click(await screen.findByRole("button", { name: "Archive" }));
    await screen.findByRole("article", { name: "Promo" });
    await screen.findByText("Body of t2");
    await user.click(screen.getByRole("button", { name: "Archive" }));
    await waitFor(() => expect([...gone]).toEqual(["t1", "t2"]));
    await waitFor(() =>
      expect(screen.queryByRole("complementary", { name: "Reading" })).toBeNull(),
    );
  });

  it("with only unread mail shown, the thread being read stays open", async () => {
    const seen = new Set<string>();
    mockIPC((command, args) => {
      if (command === "open_mail_thread") seen.add((args as { id: string }).id);
      if (command === "mail_accounts") return [account];
      if (command === "mail_threads")
        return [thread("t1", "Budget Q1"), thread("t2", "Promo")].map((t) =>
          seen.has(t.id) ? { ...t, unread: 0 } : t,
        );
      if (command === "mail_thread") return [message((args as { id: string }).id)];
      return command === "mail_folders" || command === "mail_unread_counts" ? [] : null;
    });
    const user = userEvent.setup();
    render(() => <MailView paneIndex={0} focused />);
    const list = await screen.findByRole("listbox", { name: "Important" });
    await user.click(await screen.findByRole("button", { name: "Unread" }));
    await user.click(await within(list).findByText("Budget Q1"));
    await waitFor(() => expect(screen.getAllByRole("img", { name: "Unread" })).toHaveLength(1));
    expect(screen.getByRole("article", { name: "Budget Q1" })).toBeTruthy();
    await user.click(within(list).getByText("Promo"));
    await screen.findByRole("article", { name: "Promo" });
    await waitFor(() => expect(within(list).queryByText("Budget Q1")).toBeNull());
  });

  it("after archiving from the reader, the keys act on the thread that opens", async () => {
    const { calls, user, list } = await setup();
    await user.click(within(list).getByText("Budget Q1"));
    await user.keyboard("e");
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole("article", { name: "Promo" })),
    );
    await user.keyboard("e");
    await waitFor(() =>
      expect(called(calls, "archive_mail_thread").map((call) => call.args.id)).toEqual([
        "t1",
        "t2",
      ]),
    );
  });
});

describe("Mail row menu", () => {
  it("right-click selects the row and lists its actions", async () => {
    const { user, list } = await setup();
    await user.pointer({ keys: "[MouseRight]", target: within(list).getByText("Promo") });
    const menu = await screen.findByRole("menu");
    expect(within(list).getByRole("option", { selected: true }).textContent).toContain("Promo");
    expect(
      within(menu)
        .getAllByRole("menuitem")
        .map((item) => item.textContent),
    ).toEqual([
      "Open",
      "Reply",
      "Reply all",
      "Forward",
      "Archive",
      "Trash",
      "Star",
      "Mark as read",
      "Snooze…",
      "Move to…",
      "Mark as spam",
      "Create Trello card",
    ]);
  });

  it("hides what doesn't apply: no Trash in the trash, Archive becomes Move back", async () => {
    setMailPlace({ account: null, mailbox: "trash" });
    mockIPC((command) => {
      if (command === "mail_accounts") return [account];
      if (command === "mail_folders") return [];
      if (command === "mail_threads") return [thread("t1", "Budget Q1")];
      return null;
    });
    render(() => <MailView paneIndex={0} focused={false} />);
    const list = await screen.findByRole("listbox", { name: "Trash" });
    await waitFor(() => expect(list.textContent).toContain("Budget Q1"));
    fireEvent.contextMenu(within(list).getByText("Budget Q1"));
    const menu = await screen.findByRole("menu");
    const labels = within(menu)
      .getAllByRole("menuitem")
      .map((item) => item.textContent);
    expect(labels).toContain("Move back to inbox");
    expect(labels.some((label) => label?.startsWith("Trash"))).toBe(false);
  });

  it("runs an action, then Esc closes it and the keys still work", async () => {
    const { calls, user, list } = await setup();
    await user.pointer({ keys: "[MouseRight]", target: within(list).getByText("Promo") });
    await user.click(await screen.findByRole("menuitem", { name: /Star/ }));
    await waitFor(() => expect(called(calls, "star_mail_thread")[0]?.args.id).toBe("t2"));
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(list));

    await user.pointer({ keys: "[MouseRight]", target: within(list).getByText("Budget Q1") });
    const menu = await screen.findByRole("menu");
    await user.keyboard("{ArrowDown}{Escape}");
    await waitFor(() => expect(menu.isConnected).toBe(false));
    expect(called(calls, "archive_mail_thread")).toHaveLength(0);
    await waitFor(() => expect(document.activeElement).toBe(list));
    await user.keyboard("e");
    await waitFor(() => expect(called(calls, "archive_mail_thread")[0]?.args.id).toBe("t1"));
  });
});

describe("Mail selection", () => {
  const bar = () => screen.queryByRole("toolbar", { name: "Selected threads" });

  it("x ticks threads; the bar archives them together and one undo brings them back", async () => {
    const { calls, user } = await setup();
    await user.keyboard("xjx");
    await waitFor(() => expect(bar()?.textContent).toContain("2 selected"));
    await user.click(within(bar() as HTMLElement).getByRole("button", { name: "Archive" }));
    await waitFor(() =>
      expect(called(calls, "archive_mail_thread").map((call) => call.args)).toEqual([
        { id: "t1", archived: true },
        { id: "t2", archived: true },
      ]),
    );
    await waitFor(() => expect(toast()?.message).toBe("2 threads archived"));
    expect(bar()).toBeNull();
    await undoLast();
    expect(called(calls, "archive_mail_thread").map((call) => call.args)).toContainEqual({
      id: "t2",
      archived: false,
    });
  });

  it("keys act on every ticked thread: Shift+I marks them read", async () => {
    const { calls, user } = await setup();
    await user.keyboard("xjx{Shift>}I{/Shift}");
    await waitFor(() =>
      expect(called(calls, "set_mail_thread_seen").map((call) => call.args)).toEqual([
        { id: "t1", seen: true },
        { id: "t2", seen: true },
      ]),
    );
  });

  it("Ctrl+click ticks, Shift+click ticks the range, Esc clears; a plain Shift+click opens a split", async () => {
    const { user, list } = await setup();
    await user.keyboard("{Control>}");
    await user.click(within(list).getByText("Budget Q1"));
    await user.keyboard("{/Control}");
    expect(bar()?.textContent).toContain("1 selected");
    expect(screen.queryByRole("article")).toBeNull();
    await user.keyboard("{Shift>}");
    await user.click(within(list).getByText("Promo"));
    await user.keyboard("{/Shift}");
    expect(bar()?.textContent).toContain("2 selected");
    await user.keyboard("{Escape}");
    expect(bar()).toBeNull();

    await user.keyboard("{Shift>}");
    await user.click(within(list).getByText("Promo"));
    await user.keyboard("{/Shift}");
    expect(bar()).toBeNull();
  });

  it("the row's box ticks with the mouse, and Select all ticks every thread", async () => {
    const { user, list } = await setup();
    await user.click(within(list).getAllByRole("checkbox", { name: "Select" })[1] as HTMLElement);
    expect(bar()?.textContent).toContain("1 selected");
    expect(screen.queryByRole("article")).toBeNull();
    await user.click(within(bar() as HTMLElement).getByRole("checkbox", { name: "Select all" }));
    expect(bar()?.textContent).toContain("2 selected");
    await user.click(
      within(bar() as HTMLElement).getByRole("button", { name: "Clear the selection" }),
    );
    expect(bar()).toBeNull();

    await user.click(screen.getByRole("button", { name: "More" }));
    await user.click(await screen.findByRole("menuitem", { name: "Select all" }));
    await waitFor(() => expect(bar()?.textContent).toContain("2 selected"));
  });

  it("selects every thread from the list header box or with mod+A", async () => {
    const { user } = await setup();
    await user.click(screen.getByRole("checkbox", { name: "Select all" }));
    await waitFor(() => expect(bar()?.textContent).toContain("2 selected"));
    await user.click(
      within(bar() as HTMLElement).getByRole("button", { name: "Clear the selection" }),
    );
    await user.keyboard("{Control>}a{/Control}");
    await waitFor(() => expect(bar()?.textContent).toContain("2 selected"));
  });
});

/** Opens the search box, types `text` and waits for its results. */
async function search(user: ReturnType<typeof userEvent.setup>, text: string) {
  await user.keyboard("/");
  const box = await screen.findByRole("searchbox", { name: "Search mail" });
  await waitFor(() => expect(document.activeElement).toBe(box));
  await user.type(box, text);
  const results = await screen.findByRole("listbox", { name: "Search results" });
  await waitFor(() => expect(results.textContent).toContain("Old invoice"));
  return screen.getByRole("listbox", { name: "Search results" });
}

describe("Mail list search and boxes", () => {
  it("/ opens the search: results replace the list, Esc brings it back", async () => {
    const { calls, user } = await setup();
    const results = await search(user, "from:ana budget");
    expect(results.textContent).toContain("Old invoice");
    expect(results.textContent).not.toContain("Promo");
    expect(called(calls, "search_mail").at(-1)?.args).toEqual({
      query: "from:ana budget",
      also: [],
      limit: 500,
    });
    await user.keyboard("{Escape}");
    const list = await screen.findByRole("listbox", { name: "Important" });
    await waitFor(() => expect(list.textContent).toContain("Promo"));
    expect(screen.queryByRole("searchbox")).toBeNull();
  });

  it("picking a mailbox leaves the search, even the one it started from", async () => {
    const { user } = await setup({ sidebar: true });
    const boxes = await screen.findByRole("listbox", { name: "Mailboxes" });
    await user.click(within(boxes).getByText("Trash"));
    await screen.findByRole("listbox", { name: "Trash" });
    await search(user, "budget");
    await user.click(within(boxes).getByText("Trash"));
    await screen.findByRole("listbox", { name: "Trash" });
    expect(screen.queryByRole("searchbox")).toBeNull();
  });

  it("the filter menu writes the operators", async () => {
    const { calls, user } = await setup();
    await user.keyboard("/");
    const box = await screen.findByRole<HTMLInputElement>("searchbox", { name: "Search mail" });
    await user.type(box, "budget");
    await user.click(screen.getByRole("button", { name: "Search filters" }));
    await user.click(await screen.findByRole("menuitem", { name: "Has attachments" }));
    await waitFor(() => expect(document.activeElement).toBe(box));
    expect(box.value).toBe("budget has:attachment ");
    await user.click(screen.getByRole("button", { name: "Search filters" }));
    await user.click(await screen.findByRole("menuitem", { name: "From…" }));
    await waitFor(() => expect(document.activeElement).toBe(box));
    await user.keyboard("ana");
    expect(box.value).toBe("budget has:attachment from:ana");
    await waitFor(() =>
      expect(called(calls, "search_mail").at(-1)?.args.query).toBe(
        "budget has:attachment from:ana",
      ),
    );
  });

  it("actions on a result start from the folder it is in, and undo puts it back there", async () => {
    const { calls, user } = await setup();
    const results = await search(user, "invoice");
    await user.click(within(results).getByText("Old invoice"));
    const reader = await screen.findByRole("article", { name: "Old invoice" });
    expect(within(reader).getByText("Bills")).toBeTruthy();
    results.focus();
    await user.keyboard("e");
    await waitFor(() =>
      expect(called(calls, "move_mail_thread")[0]?.args).toEqual({
        id: "t9",
        from: { folder: "Bills" },
        to: { role: "archive" },
      }),
    );
    await waitFor(() => expect(toast()?.message).toBe("Thread archived"));
    await undoLast();
    expect(called(calls, "move_mail_thread").at(-1)?.args).toEqual({
      id: "t9",
      from: { role: "archive" },
      to: { folder: "Bills" },
    });
  });

  it("searches the server on request, lists what it matched and says which account failed", async () => {
    const { calls, user } = await setup();
    const results = await search(user, "invoice");
    await user.click(within(results).getByRole("button", { name: "Search the server" }));
    await waitFor(() => expect(called(calls, "search_mail").at(-1)?.args.also).toEqual(["t8"]));
    expect(called(calls, "search_mail_server")[0]?.args).toEqual({ query: "invoice" });
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("other@orbit.test : Timed out");
    // It can be asked again, for that account.
    expect(await screen.findByRole("button", { name: "Search the server" })).toBeTruthy();
  });

  it("fresh data keeps the ticked threads", async () => {
    const { user } = await setup();
    await user.keyboard("x");
    const bar = await screen.findByRole("toolbar", { name: "Selected threads" });
    notifyDataChanged();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(bar.isConnected).toBe(true);
    expect(bar.textContent).toContain("1 selected");
  });

  it("3 opens Starred, a list of every account's starred threads", async () => {
    const { calls, user } = await setup();
    await user.keyboard("3");
    await screen.findByRole("listbox", { name: "Starred" });
    expect(called(calls, "mail_threads").map((call) => call.args.mailbox)).toContain("starred");
  });
});
