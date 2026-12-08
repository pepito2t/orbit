import { fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { afterEach, describe, expect, it } from "vitest";
import type { MailAccountView } from "../bindings";
import { MailSidebar } from "./MailSidebar";
import { collapsedAccounts, mailPlace, setMailPlace, toggleAccountCollapsed } from "./mail";

afterEach(() => {
  clearMocks();
  setMailPlace({ account: null, mailbox: "signal" });
  for (const id of collapsedAccounts()) toggleAccountCollapsed(id);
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

function mockMail() {
  mockIPC((command) => {
    if (command === "mail_accounts") {
      return [account("a1", "work@orbit.test"), account("a2", "home@orbit.test")];
    }
    if (command === "mail_unread_counts") {
      return [
        { account_id: "a1", mailbox: "signal", unread: 2 },
        { account_id: "a2", mailbox: "noise", unread: 1 },
      ];
    }
    return null;
  });
}

const selectedText = () =>
  screen.getByRole("listbox", { name: "Mailboxes" }).querySelector("[aria-selected='true']")
    ?.textContent;

describe("MailSidebar", () => {
  it("moves through mailboxes with j, folds an account with Enter, and counts unread", async () => {
    mockMail();
    render(() => <MailSidebar />);
    const list = await screen.findByRole("listbox", { name: "Mailboxes" });
    await waitFor(() => expect(list.textContent).toContain("home@orbit.test"));
    expect(selectedText()).toBe("Important2");
    expect(list.textContent).toContain("All inboxes3");

    fireEvent.keyDown(list, { key: "j" });
    expect(mailPlace()).toEqual({ account: null, mailbox: "noise" });
    fireEvent.keyDown(list, { key: "j" });
    fireEvent.keyDown(list, { key: "j" });
    // On an account row: the list keeps showing the archive.
    expect(selectedText()).toContain("work@orbit.test2");
    expect(mailPlace()).toEqual({ account: null, mailbox: "archive" });

    const sentRows = () => list.querySelectorAll("[role='option']").length;
    const before = sentRows();
    fireEvent.keyDown(list, { key: "Enter" });
    await waitFor(() => expect(sentRows()).toBe(before - 4));
    expect(localStorage.getItem("orbit.mail.collapsed")).toBe('["a1"]');

    fireEvent.keyDown(list, { key: "j" });
    fireEvent.keyDown(list, { key: "j" });
    expect(mailPlace()).toEqual({ account: "a2", mailbox: "inbox" });
    expect(selectedText()).toBe("Inbox1");
  });

  it("follows a place chosen from the thread list", async () => {
    mockMail();
    render(() => <MailSidebar />);
    await screen.findByRole("listbox", { name: "Mailboxes" });
    setMailPlace({ account: "a2", mailbox: "trash" });
    await waitFor(() => expect(selectedText()).toBe("Trash"));
  });
});
