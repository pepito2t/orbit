import { fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { afterEach, describe, expect, it } from "vitest";
import type { MailAccountView, MailFolderRole } from "../bindings";
import { MailSidebar } from "./MailSidebar";
import { collapsedRows, mailPlace, setCollapsed, setMailPlace } from "./mail";

afterEach(() => {
  clearMocks();
  setMailPlace({ account: null, mailbox: "signal" });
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

function mockMail(folders: unknown[] = []) {
  mockIPC((command) => {
    if (command === "mail_folders") return folders;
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
  it("moves through the boxes with j, scopes to an account with Enter, and counts unread", async () => {
    mockMail();
    render(() => <MailSidebar />);
    const list = await screen.findByRole("listbox", { name: "Mailboxes" });
    await waitFor(() => expect(list.textContent).toContain("home@orbit.test"));
    expect(selectedText()).toBe("Important2");
    expect(list.textContent).toContain("Inbox3");

    fireEvent.keyDown(list, { key: "j" });
    expect(mailPlace()).toEqual({ account: null, mailbox: "noise" });
    for (let step = 0; step < 5; step++) fireEvent.keyDown(list, { key: "j" });
    // On an account row: the list keeps showing the trash.
    expect(selectedText()).toContain("work@orbit.test2");
    expect(mailPlace()).toEqual({ account: null, mailbox: "trash" });

    fireEvent.keyDown(list, { key: "Enter" });
    expect(mailPlace()).toEqual({ account: "a1", mailbox: "trash" });
    fireEvent.keyDown(list, { key: "Enter" });
    expect(mailPlace()).toEqual({ account: null, mailbox: "trash" });
  });

  it("scopes to an account on click, and back to every account on a second click", async () => {
    mockMail();
    render(() => <MailSidebar />);
    const list = await screen.findByRole("listbox", { name: "Mailboxes" });
    await waitFor(() => expect(list.textContent).toContain("home@orbit.test"));
    fireEvent.click(screen.getAllByText("home@orbit.test")[0] as HTMLElement);
    expect(mailPlace()).toEqual({ account: "a2", mailbox: "signal" });
    fireEvent.click(screen.getAllByText("home@orbit.test")[0] as HTMLElement);
    expect(mailPlace()).toEqual({ account: null, mailbox: "signal" });
  });

  it("follows a place chosen from the thread list", async () => {
    mockMail();
    render(() => <MailSidebar />);
    await screen.findByRole("listbox", { name: "Mailboxes" });
    setMailPlace({ account: "a2", mailbox: "trash" });
    await waitFor(() => expect(selectedText()).toBe("Trash"));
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
});
