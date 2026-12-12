import { render, screen, waitFor } from "@solidjs/testing-library";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { afterEach, describe, expect, it } from "vitest";
import type { MailAccountView, ThreadView } from "../bindings";
import { writeSetting } from "../settings/settings-file";
import { initialLayout, splitFocused } from "./layout";
import { MailView } from "./MailView";
import { setMailPlace } from "./mail";
import { updateLayout } from "./state";

Object.defineProperty(HTMLElement.prototype, "clientWidth", { configurable: true, value: 1200 });

afterEach(() => {
  clearMocks();
  writeSetting("mail.senderPhotos", null);
  setMailPlace({ account: null, mailbox: "signal" });
  updateLayout(() => initialLayout());
});

const PHOTO = "data:image/png;base64,iVBORw0KGgo=";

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

const thread = (id: string, subject: string, person: string, sender: string): ThreadView => ({
  id,
  account_id: account.id,
  subject,
  category: "signal",
  last_at: new Date().toISOString(),
  account_email: account.email,
  people: [person],
  sender,
  snippet: "",
  messages: 1,
  unread: 0,
  starred: false,
  has_attachments: false,
  labels: [],
});

function mockMail(threads: ThreadView[], photos: Record<string, string>): string[][] {
  const batches: string[][] = [];
  mockIPC((command, args) => {
    if (command === "mail_accounts") return [account];
    if (command === "mail_threads") return threads;
    if (command === "mail_sender_photos") {
      const { emails } = args as { emails: string[] };
      batches.push(emails);
      return emails.map((email) => photos[email] ?? null);
    }
    return null;
  });
  return batches;
}

describe("MailView sender photos", () => {
  it("shows a sender's photo when one comes back, initials otherwise, in one batched call", async () => {
    // Split panes show the sender's face on each row.
    updateLayout((current) => splitFocused(current));
    const batches = mockMail(
      [
        thread("t1", "Budget Q1", "Ana Lopez", "Ana@Photo.test"),
        thread("t2", "Roadmap", "Bo Chen", "bo@photo.test"),
      ],
      { "ana@photo.test": PHOTO },
    );
    render(() => <MailView paneIndex={0} focused={false} />);
    const list = await screen.findByRole("listbox");
    await waitFor(() => expect(list.querySelector(`img[src="${PHOTO}"]`)).not.toBeNull());
    expect(list.querySelectorAll("img")).toHaveLength(1);
    expect(list.textContent).toContain("BC");
    expect(batches).toEqual([["ana@photo.test", "bo@photo.test"]]);
  });

  it("asks nothing when the setting is off", async () => {
    writeSetting("mail.senderPhotos", false);
    const batches = mockMail([thread("t3", "Hello", "Cy Doe", "cy@photo.test")], {
      "cy@photo.test": PHOTO,
    });
    render(() => <MailView paneIndex={0} focused={false} />);
    const list = await screen.findByRole("listbox");
    await waitFor(() => expect(list.textContent).toContain("Hello"));
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(list.querySelector("img")).toBeNull();
    expect(batches).toEqual([]);
  });
});
