import { fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { afterEach, describe, expect, it } from "vitest";
import type { MailAccountView, MailFolderRole } from "../bindings";
import { MailSidebar } from "./MailSidebar";
import { collapsedRows, mailPlace, setCollapsed, setMailPlace } from "./mail";

afterEach(() => {
  clearMocks();
  setMailPlace({ account: null, mailbox: "inbox" });
  for (const key of collapsedRows()) setCollapsed(key, false);
});

const account = (id: string, email: string): MailAccountView => ({
  id,
  name: email,
  email,
  google: false,
  provider: "imap",
  has_mail: true,
  avatar: null,
  last_sync_at: null,
  last_error: null,
});

const folder = (account_id: string, display: string, role: MailFolderRole | null = null) => ({
  account_id,
  name: display,
  display,
  delimiter: "/",
  role,
  selectable: true,
});

function mockMail(folders: unknown[] = [], asked: string[] = []) {
  mockIPC((command) => {
    asked.push(command);
    if (command === "mail_folders") return folders;
    if (command === "mail_held_counts") return { snoozed: 2, drafts: 1 };
    if (command === "mail_accounts") {
      return [account("a1", "work@orbit.test"), account("a2", "home@orbit.test")];
    }
    if (command === "mail_unread_counts") {
      return [
        { account_id: "a1", folder: "INBOX", role: "inbox", category: "signal", unread: 2 },
        { account_id: "a2", folder: "INBOX", role: "inbox", category: "noise", unread: 1 },
      ];
    }
    return null;
  });
}

const selectedText = () =>
  screen.getByRole("listbox", { name: "Mailboxes" }).querySelector("[aria-selected='true']")
    ?.textContent;

describe("MailSidebar", () => {
  it("lists the boxes, then the accounts under one heading, with counts", async () => {
    mockMail();
    render(() => <MailSidebar />);
    const list = await screen.findByRole("listbox", { name: "Mailboxes" });
    await waitFor(() => expect(list.textContent).toContain("home@orbit.test"));
    expect(selectedText()).toBe("Inbox3");
    expect(list.textContent).toContain("Snoozed2");
    expect(list.textContent).toContain("Starred");
    expect(list.textContent).toContain("Drafts1");
    expect(list.textContent).not.toContain("Important");
    expect(list.textContent).not.toContain("Spam");
    expect(list.textContent).toContain("Accounts");
    expect(list.textContent).not.toContain("Labels");

    for (let step = 0; step < 7; step++) fireEvent.keyDown(list, { key: "j" });
    expect(mailPlace()).toEqual({ account: "a1", mailbox: "inbox" });
    expect(selectedText()).toContain("work@orbit.test2");
    fireEvent.keyDown(list, { key: "j" });
    expect(mailPlace()).toEqual({ account: "a2", mailbox: "inbox" });
  });

  it("counts Snoozed and Drafts with one count query, without listing their threads", async () => {
    const asked: string[] = [];
    mockMail([], asked);
    render(() => <MailSidebar />);
    const list = await screen.findByRole("listbox", { name: "Mailboxes" });
    await waitFor(() => expect(list.textContent).toContain("Snoozed2"));
    expect(asked).toContain("mail_held_counts");
    expect(asked).not.toContain("mail_threads");
  });

  it("follows a place chosen from the thread list", async () => {
    mockMail();
    render(() => <MailSidebar />);
    await screen.findByRole("listbox", { name: "Mailboxes" });
    setMailPlace({ account: "a2", mailbox: "inbox" });
    await waitFor(() => expect(selectedText()).toContain("home@orbit.test1"));
  });

  it("folds folders with ← and →, and opens a folder by selecting it", async () => {
    mockMail([
      folder("a1", "INBOX", "inbox"),
      folder("a1", "Projects"),
      folder("a1", "Projects/Orbit"),
    ]);
    setMailPlace({ account: "a1", mailbox: "folder", folder: "Projects" });
    render(() => <MailSidebar />);
    const list = await screen.findByRole("listbox", { name: "Mailboxes" });
    await waitFor(() => expect(selectedText()).toBe("Projects"));
    expect(list.textContent).toContain("Orbit");

    fireEvent.keyDown(list, { key: "ArrowLeft" });
    await waitFor(() => expect(list.textContent).not.toContain("Orbit"));
    expect(localStorage.getItem("orbit.mail.collapsed")).toBe('["folder:a1:Projects"]');
    fireEvent.keyDown(list, { key: "ArrowRight" });
    await waitFor(() => expect(list.textContent).toContain("Orbit"));

    fireEvent.keyDown(list, { key: "j" });
    expect(mailPlace()).toEqual({ account: "a1", mailbox: "folder", folder: "Projects/Orbit" });
  });

  it("keeps each account's folders under it, and folds them with the account", async () => {
    mockMail([folder("a1", "Projects"), folder("a2", "Receipts")]);
    render(() => <MailSidebar />);
    const list = await screen.findByRole("listbox", { name: "Mailboxes" });
    await waitFor(() => expect(list.textContent).toContain("Receipts"));
    const text = list.textContent ?? "";
    expect(text.indexOf("work@orbit.test")).toBeLessThan(text.indexOf("Projects"));
    expect(text.indexOf("Projects")).toBeLessThan(text.indexOf("home@orbit.test"));
    expect(text.indexOf("home@orbit.test")).toBeLessThan(text.indexOf("Receipts"));

    fireEvent.click(screen.getAllByRole("button", { name: "Collapse" })[0] as HTMLElement);
    await waitFor(() => expect(list.textContent).not.toContain("Projects"));
    expect(list.textContent).toContain("Receipts");
  });
});
