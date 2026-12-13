import { fireEvent, render, screen, waitFor, within } from "@solidjs/testing-library";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { Show } from "solid-js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { MailAccountView, ThreadView } from "../bindings";
import { MailSidebar } from "./MailSidebar";
import { MailView } from "./MailView";
import { composing, setComposing, setMailPlace } from "./mail";
import { layout, setSidebarOpen, sidebarOpen, toast, undoLast } from "./state";

// jsdom has no layout: pretend the pane is wide enough for the reading pane.
Object.defineProperty(HTMLElement.prototype, "clientWidth", { configurable: true, value: 1200 });

beforeEach(() => setMailPlace({ account: null, mailbox: "signal" }));

afterEach(() => {
  clearMocks();
  setMailPlace({ account: null, mailbox: "signal" });
  setComposing(null);
  setSidebarOpen(true);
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

const thread = (id: string, subject: string, category: ThreadView["category"]): ThreadView => ({
  id,
  account_id: account.id,
  subject,
  category,
  last_at: new Date().toISOString(),
  account_email: account.email,
  people: ["Camille"],
  sender: "camille@orbit.test",
  snippet: "Les chiffres sont prêts",
  messages: 2,
  unread: 1,
  starred: false,
  has_attachments: false,
  labels: [],
});

/** As in the app: the focused pane, whose list takes the focus back once it loads. */
const renderInPane = () =>
  render(() => (
    <section data-pane-index="0" tabIndex={-1}>
      <MailView paneIndex={0} focused />
    </section>
  ));

describe("MailView", () => {
  it("archives with e at once, undo brings it back, and 2 shows Other", async () => {
    const archived = new Set<string>();
    const calls: unknown[] = [];
    const boxes: unknown[] = [];
    mockIPC((command, args) => {
      if (command === "mail_accounts") return [account];
      if (command === "mail_threads") {
        const { mailbox } = args as { mailbox: string };
        boxes.push(mailbox);
        const all = [thread("t1", "Budget Q1", "signal"), thread("t2", "Promo -50%", "noise")];
        return all.filter((t) =>
          mailbox === "archive"
            ? archived.has(t.id)
            : t.category === mailbox && !archived.has(t.id),
        );
      }
      if (command === "archive_mail_thread") {
        const { id, archived: value } = args as { id: string; archived: boolean };
        calls.push(value);
        if (value) archived.add(id);
        else archived.delete(id);
      }
      return null;
    });
    render(() => <MailView paneIndex={0} focused={false} />);
    const list = await screen.findByRole("listbox", { name: "Important" });
    await waitFor(() => expect(list.textContent).toContain("Budget Q1"));
    expect(list.textContent).not.toContain("Promo");

    fireEvent.keyDown(list, { key: "e" });
    await waitFor(() => expect(calls).toEqual([true]));
    await waitFor(() => expect(toast()?.message).toContain("Thread archived"));
    await waitFor(() =>
      expect(screen.queryByRole("listbox", { name: "Important" })?.textContent ?? "").not.toContain(
        "Budget Q1",
      ),
    );
    await undoLast();
    await waitFor(() =>
      expect(screen.getByRole("listbox", { name: "Important" }).textContent).toContain("Budget Q1"),
    );
    expect(calls).toEqual([true, false]);

    fireEvent.keyDown(screen.getByRole("listbox", { name: "Important" }), { key: "2" });
    const noise = await screen.findByRole("listbox", { name: "Other" });
    await waitFor(() => expect(noise.textContent).toContain("Promo -50%"));
    expect(boxes).toContain("noise");
  });

  it("says so when the thread to move a sender from can't be loaded", async () => {
    mockIPC((command, args) => {
      if (command === "mail_accounts") return [account];
      if (command === "mail_threads") {
        const { mailbox } = args as { mailbox: string };
        return mailbox === "signal" ? [thread("t1", "Budget Q1", "signal")] : [];
      }
      if (command === "mail_thread") throw new Error("thread gone");
      return null;
    });
    render(() => <MailView paneIndex={0} focused={false} />);
    const list = await screen.findByRole("listbox", { name: "Important" });
    await waitFor(() => expect(list.textContent).toContain("Budget Q1"));
    fireEvent.keyDown(list, { key: "m" });
    await waitFor(() => expect(toast()?.message).toBe("Couldn't move this sender."));
    expect(list.textContent).toContain("Budget Q1");
  });

  it("undoing a refile forgets the sender rule when there was none", async () => {
    const calls: unknown[] = [];
    mockIPC((command, args) => {
      if (command === "mail_accounts") return [account];
      if (command === "mail_threads") {
        const { mailbox } = args as { mailbox: string };
        return mailbox === "signal" ? [thread("t1", "Budget Q1", "signal")] : [];
      }
      if (command === "mail_thread") {
        return [{ outgoing: false, from: { name: "Camille", address: "camille@x.ch" } }];
      }
      if (command === "set_sender_category" || command === "clear_sender_category") {
        calls.push([command, args]);
      }
      return null;
    });
    render(() => <MailView paneIndex={0} focused={false} />);
    const list = await screen.findByRole("listbox", { name: "Important" });
    await waitFor(() => expect(list.textContent).toContain("Budget Q1"));
    fireEvent.keyDown(list, { key: "m" });
    await waitFor(() => expect(toast()?.message).toContain("camille@x.ch → Other"));
    await undoLast();
    await waitFor(() =>
      expect(calls).toEqual([
        ["set_sender_category", { address: "camille@x.ch", category: "noise" }],
        ["clear_sender_category", { address: "camille@x.ch", category: "signal" }],
      ]),
    );
  });

  it("] steps to the next mailbox; in the trash e restores from the reader and # does nothing", async () => {
    const asked: unknown[] = [];
    const calls: string[] = [];
    const moves: unknown[] = [];
    mockIPC((command, args) => {
      calls.push(command);
      if (command === "move_mail_thread") moves.push(args);
      if (command === "mail_accounts") return [account];
      if (command === "mail_threads") {
        asked.push(args);
        return [thread("t1", "Budget Q1", "signal")];
      }
      return null;
    });
    render(() => <MailView paneIndex={0} focused={false} />);
    setMailPlace({ account: null, mailbox: "inbox" });
    const list = await screen.findByRole("listbox", { name: "Inbox" });
    fireEvent.keyDown(list, { key: "]" });
    await screen.findByRole("listbox", { name: "Snoozed" });
    expect(asked).toContainEqual({ mailbox: "snoozed", account: null, folder: null });

    setMailPlace({ account: null, mailbox: "trash" });
    const trash = await screen.findByRole("listbox", { name: "Trash" });
    await waitFor(() => expect(trash.textContent).toContain("Budget Q1"));
    fireEvent.keyDown(trash, { key: "#" });
    expect(calls).not.toContain("trash_mail_thread");
    fireEvent.keyDown(trash, { key: "Enter" });
    const reader = await screen.findByRole("article", { name: "Budget Q1" });
    expect(screen.queryByRole("button", { name: /^Trash/ })).toBeNull();
    fireEvent.keyDown(reader, { key: "#" });
    fireEvent.keyDown(reader, { key: "e" });
    await waitFor(() =>
      expect(moves).toContainEqual({ id: "t1", from: { role: "trash" }, to: { role: "inbox" } }),
    );
    expect(calls).not.toContain("archive_mail_thread");
    expect(calls).not.toContain("trash_mail_thread");
  });

  it("every mail shows its sender's avatar and none shows its account", async () => {
    const work: MailAccountView = { ...account, id: "a2", name: "Work", email: "me@work.test" };
    mockIPC((command) => {
      if (command === "mail_accounts") return [account, work];
      if (command === "mail_threads")
        return [
          thread("t1", "Budget Q1", "signal"),
          { ...thread("t2", "Roadmap", "signal"), account_id: work.id },
        ];
      return null;
    });
    setMailPlace({ account: null, mailbox: "inbox" });
    render(() => <MailView paneIndex={0} focused={false} />);
    const list = await screen.findByRole("listbox", { name: "Inbox" });
    await waitFor(() => expect(list.textContent).toContain("Roadmap"));
    expect(screen.queryByTitle("me@work.test")).toBeNull();
    expect(screen.queryByTitle("me@orbit.test")).toBeNull();
    for (const row of within(list).getAllByRole("option")) {
      expect(row.querySelector("span.rounded-full[aria-hidden='true']")?.textContent).toBeTruthy();
    }
  });

  it("an account's inbox in the sidebar shows only that account's mail", async () => {
    const work: MailAccountView = { ...account, id: "a2", name: "Work", email: "me@work.test" };
    const all = [
      thread("t1", "Budget Q1", "signal"),
      { ...thread("t2", "Roadmap", "signal"), account_id: work.id },
    ];
    mockIPC((command, args) => {
      if (command === "mail_accounts") return [account, work];
      if (command === "mail_folders" || command === "mail_unread_counts") return [];
      if (command === "mail_threads") {
        const { account: only } = args as { account: string | null };
        return all.filter((entry) => only === null || entry.account_id === only);
      }
      return null;
    });
    setMailPlace({ account: null, mailbox: "inbox" });
    render(() => (
      <>
        <MailSidebar />
        <MailView paneIndex={0} focused={false} />
      </>
    ));
    const list = await screen.findByRole("listbox", { name: "Inbox" });
    await waitFor(() => expect(list.textContent).toContain("Budget Q1"));

    const sidebar = screen.getByRole("listbox", { name: "Mailboxes" });
    const workRow = within(sidebar)
      .getAllByRole("option")
      .find((row) => row.textContent?.includes("me@work.test"));
    fireEvent.click(workRow as HTMLElement);
    const inbox = await screen.findByRole("listbox", { name: "Inbox" });
    await waitFor(() => expect(inbox.textContent).not.toContain("Budget Q1"));
    expect(inbox.textContent).toContain("Roadmap");
  });

  it("keeps the mailbox keys in an empty mailbox", async () => {
    mockIPC((command, args) => {
      if (command === "mail_accounts") return [account];
      if (command === "mail_threads") {
        return (args as { mailbox: string }).mailbox === "snoozed"
          ? []
          : [thread("t1", "Budget Q1", "signal")];
      }
      return null;
    });
    setMailPlace({ account: null, mailbox: "inbox" });
    render(() => <MailView paneIndex={0} focused={false} />);
    fireEvent.keyDown(await screen.findByRole("listbox", { name: "Inbox" }), { key: "]" });
    await waitFor(() =>
      expect(screen.getByRole("listbox", { name: "Snoozed" }).textContent).toContain(
        "Nothing here.",
      ),
    );
    fireEvent.keyDown(screen.getByRole("listbox", { name: "Snoozed" }), { key: "]" });
    expect(await screen.findByRole("listbox", { name: "Sent" })).toBeTruthy();
  });

  it("b shows the hidden sidebar and focuses it once its mailboxes load", async () => {
    mockIPC((command) => {
      if (command === "mail_accounts") return [account];
      if (command === "mail_threads") return [thread("t1", "Budget Q1", "signal")];
      if (command === "mail_unread_counts") return [];
      return null;
    });
    setSidebarOpen(false);
    render(() => (
      <>
        <Show when={sidebarOpen()}>
          <MailSidebar />
        </Show>
        <MailView paneIndex={0} focused={false} />
      </>
    ));
    fireEvent.keyDown(await screen.findByRole("listbox", { name: "Important" }), { key: "b" });
    const sidebar = await screen.findByRole("listbox", { name: "Mailboxes" });
    await waitFor(() => expect(document.activeElement).toBe(sidebar));
  });

  it("marks unread threads with an Unread dot and leaves read ones plain", async () => {
    mockIPC((command) => {
      if (command === "mail_accounts") return [account];
      if (command === "mail_threads")
        return [
          thread("t1", "Budget Q1", "signal"),
          { ...thread("t2", "Old news", "signal"), unread: 0 },
        ];
      if (command === "mail_unread_counts") return [];
      return null;
    });
    render(() => <MailView paneIndex={0} focused={false} />);
    const rows = await screen.findAllByRole("option");
    expect(rows).toHaveLength(2);
    expect(within(rows[0] as HTMLElement).getByRole("img", { name: "Unread" })).toBeTruthy();
    expect(within(rows[1] as HTMLElement).queryByRole("img", { name: "Unread" })).toBeNull();
  });

  it("asks to connect an account when there is none", async () => {
    mockIPC((command) => (command === "mail_accounts" || command === "mail_threads" ? [] : null));
    render(() => <MailView paneIndex={0} focused={false} />);
    expect(await screen.findByRole("button", { name: "Connect an account" })).toBeTruthy();
    expect(screen.queryByText(/archiver/)).toBeNull();
  });

  it("stars with s, trashes with #, and undo moves it from the trash back here", async () => {
    const calls: unknown[] = [];
    const trashed = new Set<string>();
    mockIPC((command, args) => {
      if (command === "mail_accounts") return [account];
      if (command === "mail_threads") {
        const { mailbox } = args as { mailbox: string };
        return mailbox === "signal" && !trashed.has("t1")
          ? [thread("t1", "Budget Q1", "signal")]
          : [];
      }
      if (command === "star_mail_thread")
        calls.push(["star", (args as { starred: boolean }).starred]);
      if (command === "trash_mail_thread") {
        calls.push("trash");
        trashed.add("t1");
      }
      if (command === "move_mail_thread") {
        calls.push(args);
        trashed.delete("t1");
      }
      return null;
    });
    render(() => <MailView paneIndex={0} focused={false} />);
    const list = await screen.findByRole("listbox", { name: "Important" });
    await waitFor(() => expect(list.textContent).toContain("Budget Q1"));

    fireEvent.keyDown(list, { key: "s" });
    expect(await screen.findByRole("img", { name: "Star" })).toBeTruthy();
    await waitFor(() => expect(calls).toEqual([["star", true]]));

    // Swiss keyboard: "#" comes with ⌥.
    fireEvent.keyDown(screen.getByRole("listbox", { name: "Important" }), {
      key: "#",
      altKey: true,
    });
    await waitFor(() => expect(calls).toContain("trash"));
    await waitFor(() => expect(toast()?.message).toContain("trash"));
    await undoLast();
    await waitFor(() =>
      expect(calls).toContainEqual({ id: "t1", from: { role: "trash" }, to: { role: "inbox" } }),
    );
    await waitFor(() =>
      expect(screen.getByRole("listbox", { name: "Important" }).textContent).toContain("Budget Q1"),
    );
  });

  it("reads a thread in the right pane with Enter, keeps the list, and Esc goes back to it", async () => {
    const calls: string[] = [];
    mockIPC((command) => {
      calls.push(command);
      if (command === "mail_accounts") return [account];
      if (command === "mail_threads") return [thread("t1", "Budget Q1", "signal")];
      if (command === "mail_thread") {
        return [
          {
            id: "m1",
            account_id: "a1",
            subject: "Budget Q1",
            from: { name: "Camille", address: "camille@x.ch" },
            reply_to: [],
            to: [],
            cc: [],
            sent_at: new Date().toISOString(),
            body: "Les chiffres sont en pièce jointe.",
            attachments: [],
            truncated: false,
            outgoing: false,
            draft: false,
            starred: false,
            labels: [],
          },
        ];
      }
      return null;
    });
    const before = JSON.stringify(layout);
    renderInPane();
    const list = await screen.findByRole("listbox", { name: "Important" });
    await waitFor(() => expect(list.textContent).toContain("Budget Q1"));
    expect(calls).not.toContain("mail_thread");
    expect(screen.queryByRole("complementary", { name: "Reading" })).toBeNull();

    fireEvent.keyDown(list, { key: "Enter" });
    await screen.findByText("Les chiffres sont en pièce jointe.");
    const reader = screen.getByRole("article", { name: "Budget Q1" });
    await waitFor(() => expect(document.activeElement).toBe(reader));
    await waitFor(() => expect(calls).toContain("open_mail_thread"));
    expect(screen.getByRole("listbox", { name: "Important" })).toBeTruthy();
    expect(JSON.stringify(layout)).toBe(before);

    fireEvent.keyDown(reader, { key: "Escape" });
    expect(document.activeElement).toBe(screen.getByRole("listbox", { name: "Important" }));
    expect(screen.queryByRole("article", { name: "Budget Q1" })).toBeNull();

    fireEvent.keyDown(screen.getByRole("listbox", { name: "Important" }), { key: "Enter" });
    const again = await screen.findByRole("article", { name: "Budget Q1" });
    fireEvent.keyDown(again, { key: "e" });
    await waitFor(() => expect(calls).toContain("archive_mail_thread"));
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole("listbox", { name: "Important" })),
    );
    expect(JSON.stringify(layout)).toBe(before);
  });

  const folders = [
    {
      account_id: "a1",
      name: "INBOX",
      display: "INBOX",
      delimiter: "/",
      role: "inbox",
      selectable: true,
    },
    {
      account_id: "a1",
      name: "Junk",
      display: "Junk",
      delimiter: "/",
      role: "spam",
      selectable: true,
    },
    {
      account_id: "a1",
      name: "Archive",
      display: "Archive",
      delimiter: "/",
      role: "archive",
      selectable: true,
    },
    {
      account_id: "a1",
      name: "INBOX.Clients",
      display: "Clients",
      delimiter: "/",
      role: null,
      selectable: true,
    },
    {
      account_id: "a1",
      name: "INBOX.Receipts",
      display: "Receipts",
      delimiter: "/",
      role: null,
      selectable: true,
    },
    {
      account_id: "a2",
      name: "Elsewhere",
      display: "Elsewhere",
      delimiter: "/",
      role: null,
      selectable: true,
    },
  ];

  function mockFolders(moves: unknown[], extra: (command: string) => unknown = () => null) {
    const moved = new Set<string>();
    mockIPC((command, args) => {
      if (command === "mail_accounts") return [account];
      if (command === "mail_folders") return folders;
      if (command === "mail_threads") {
        const { mailbox, folder } = args as { mailbox: string; folder: string | null };
        if (mailbox === "folder")
          return folder === "INBOX.Clients" ? [thread("t2", "Offer", "signal")] : [];
        return mailbox === "signal" && !moved.has("t1")
          ? [thread("t1", "Budget Q1", "signal")]
          : [];
      }
      if (command === "move_mail_thread") {
        moves.push(args);
        const { to } = args as { to: { role?: string } };
        if (to.role === "inbox") moved.delete("t1");
        else moved.add("t1");
      }
      return extra(command);
    });
  }

  it("v moves to a folder picked by typing, and undo moves it back", async () => {
    const moves: unknown[] = [];
    mockFolders(moves);
    render(() => <MailView paneIndex={0} focused={false} />);
    const list = await screen.findByRole("listbox", { name: "Important" });
    await waitFor(() => expect(list.textContent).toContain("Budget Q1"));

    fireEvent.keyDown(list, { key: "v" });
    const picker = await screen.findByRole("listbox", { name: "Folders" });
    expect(picker.textContent).toBe("ArchiveSpamClientsReceipts");
    const filter = screen.getByRole("textbox", { name: "Folder" });
    fireEvent.input(filter, { target: { value: "rec" } });
    await waitFor(() => expect(picker.textContent).toBe("Receipts"));
    fireEvent.keyDown(filter, { key: "Enter" });
    await waitFor(() =>
      expect(moves).toEqual([
        { id: "t1", from: { role: "inbox" }, to: { folder: "INBOX.Receipts" } },
      ]),
    );
    await waitFor(() => expect(toast()?.message).toContain("Moved to Receipts"));
    expect(screen.queryByRole("listbox", { name: "Folders" })).toBeNull();

    await undoLast();
    expect(moves.at(-1)).toEqual({
      id: "t1",
      from: { folder: "INBOX.Receipts" },
      to: { role: "inbox" },
    });
    await waitFor(() =>
      expect(screen.getByRole("listbox", { name: "Important" }).textContent).toContain("Budget Q1"),
    );
  });

  it("keys typed in the picker's list stay there", async () => {
    const calls: string[] = [];
    mockFolders([], (command) => {
      calls.push(command);
      return null;
    });
    render(() => <MailView paneIndex={0} focused={false} />);
    const list = await screen.findByRole("listbox", { name: "Important" });
    await waitFor(() => expect(list.textContent).toContain("Budget Q1"));
    fireEvent.keyDown(list, { key: "v" });
    const picker = await screen.findByRole("listbox", { name: "Folders" });
    fireEvent.keyDown(picker, { key: "e" });
    fireEvent.keyDown(picker, { key: "u" });
    fireEvent.keyDown(picker, { key: "j" });
    expect(calls).not.toContain("archive_mail_thread");
    expect(calls).not.toContain("set_mail_thread_seen");
    expect(picker.querySelector("[aria-selected='true']")?.textContent).toBe("Spam");
  });

  it("! marks spam from a folder, ! in Spam brings it back, u toggles read", async () => {
    const moves: unknown[] = [];
    const seen: unknown[] = [];
    mockFolders(moves);
    setMailPlace({ account: "a1", mailbox: "folder", folder: "INBOX.Clients" });
    render(() => <MailView paneIndex={0} focused={false} />);
    const list = await screen.findByRole("listbox", { name: "Clients" });
    await waitFor(() => expect(list.textContent).toContain("Offer"));
    mockFolders(moves, () => null);

    fireEvent.keyDown(list, { key: "!" });
    await waitFor(() =>
      expect(moves).toEqual([
        { id: "t2", from: { folder: "INBOX.Clients" }, to: { role: "spam" } },
      ]),
    );
    await waitFor(() => expect(toast()?.message).toContain("Marked as spam"));

    setMailPlace({ account: null, mailbox: "spam" });
    mockIPC((command, args) => {
      if (command === "mail_accounts") return [account];
      if (command === "mail_folders") return folders;
      if (command === "mail_threads") return [thread("t3", "Prize", "noise")];
      if (command === "move_mail_thread") moves.push(args);
      if (command === "set_mail_thread_seen") seen.push(args);
      return null;
    });
    const spam = await screen.findByRole("listbox", { name: "Spam" });
    await waitFor(() => expect(spam.textContent).toContain("Prize"));
    fireEvent.keyDown(spam, { key: "u" });
    await waitFor(() => expect(seen).toEqual([{ id: "t3", seen: true }]));
    fireEvent.keyDown(spam, { key: "!" });
    await waitFor(() =>
      expect(moves.at(-1)).toEqual({ id: "t3", from: { role: "spam" }, to: { role: "inbox" } }),
    );
  });

  it("opens a draft in the composer, ready to send from it", async () => {
    mockIPC((command) => {
      if (command === "mail_accounts") return [account];
      if (command === "mail_folders") {
        return [
          { account_id: "a1", name: "Drafts", display: "Drafts", role: "drafts", selectable: true },
        ];
      }
      if (command === "mail_threads") return [thread("t1", "Plan", "signal")];
      if (command === "mail_thread") {
        return [
          {
            id: "d1",
            account_id: "a1",
            subject: "Plan",
            from: { name: null, address: "me@orbit.test" },
            reply_to: [],
            to: [{ name: "Ana", address: "ana@y.com" }],
            cc: [],
            sent_at: new Date().toISOString(),
            body: "Half written",
            attachments: [],
            truncated: false,
            outgoing: true,
            draft: true,
            starred: false,
            labels: [],
          },
        ];
      }
      return null;
    });
    setMailPlace({ account: null, mailbox: "drafts" });
    render(() => <MailView paneIndex={0} focused={false} />);
    const list = await screen.findByRole("listbox", { name: "Drafts" });
    await waitFor(() => expect(list.textContent).toContain("Plan"));
    fireEvent.keyDown(list, { key: "Enter" });
    await waitFor(() =>
      expect(composing()).toMatchObject({
        accountId: "a1",
        to: "Ana <ana@y.com>",
        subject: "Plan",
        text: "Half written",
        fromDraft: "d1",
      }),
    );
  });
});
