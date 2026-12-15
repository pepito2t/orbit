import { fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { afterEach, describe, expect, it } from "vitest";
import type { MailView } from "../bindings";
import { createKeymap } from "../keymap/keymap";
import { notifyDataChanged } from "./blocks";
import { attachmentKind, MailThread } from "./MailThread";
import { mailCommands } from "./mail-keys";
import { dismissToast, toast } from "./state";

afterEach(() => {
  clearMocks();
  dismissToast();
});

const message: MailView = {
  id: "m1",
  account_id: "acc",
  subject: "Pricing",
  from: { name: "Maya", address: "maya@x.ch" },
  reply_to: [],
  to: [{ name: null, address: "me@orbit.test" }],
  cc: [],
  sent_at: new Date().toISOString(),
  body: "The sheet.",
  attachments: [
    { name: "notes.txt", size: 10 },
    { name: "pricing.xlsx", size: 38_000 },
  ],
  truncated: false,
  outgoing: false,
  draft: false,
  starred: false,
  labels: [],
};

function setup(download: () => unknown) {
  const asked: unknown[] = [];
  mockIPC((command, args) => {
    if (command === "mail_thread") return [message];
    if (command === "mail_accounts") return [];
    if (command === "download_mail_attachment") {
      asked.push(args);
      return download();
    }
    return null;
  });
  render(() => <MailThread id="t1" archived={false} />);
  return asked;
}

describe("MailThread attachments", () => {
  it("downloads the clicked attachment by its place in the message", async () => {
    const asked = setup(() => "/Downloads/pricing.xlsx");
    fireEvent.click(await screen.findByRole("button", { name: "Download pricing.xlsx" }));
    await waitFor(() => expect(toast()?.message).toBe("Saved to Downloads"));
    expect(asked).toEqual([{ message: "m1", index: 1 }]);
  });

  it("says so when the download fails", async () => {
    setup(() => {
      throw { kind: "invalid", message: "This message is no longer on the server." };
    });
    fireEvent.click(await screen.findByRole("button", { name: "Download notes.txt" }));
    await waitFor(() => expect(toast()?.tone).toBe("error"));
  });

  it("names a file's kind from its extension", () => {
    expect(attachmentKind("Q1.XLSX")).toBe("sheet");
    expect(attachmentKind("scan.pdf")).toBe("pdf");
    expect(attachmentKind("README")).toBe("other");
  });
});

describe("MailThread order", () => {
  const older: MailView = {
    ...message,
    id: "m0",
    body: "First mail.",
    attachments: [],
    sent_at: "2026-01-01T10:00:00Z",
  };
  const newer: MailView = {
    ...message,
    id: "m1",
    body: "Latest reply.",
    attachments: [],
    sent_at: "2026-01-02T10:00:00Z",
  };

  it("shows the newest message first and keeps it in place when the data refreshes", async () => {
    let fetches = 0;
    mockIPC((command) => {
      if (command === "mail_thread") {
        fetches += 1;
        return [{ ...older }, { ...newer }];
      }
      if (command === "mail_accounts") return [];
      return null;
    });
    render(() => <MailThread id="t1" archived={false} />);
    const latest = await screen.findByText("Latest reply.");
    const first = screen.getByText("First mail.");
    expect(latest.compareDocumentPosition(first) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    const before = fetches;
    notifyDataChanged();
    await waitFor(() => expect(fetches).toBeGreaterThan(before));
    await new Promise((settle) => setTimeout(settle, 50));
    expect(screen.getByText("Latest reply.")).toBe(latest);
  });
});

describe("MailThread keys outside Mail", () => {
  it("a thread opened as a page takes the mail keys, Shift+U and Shift+I included", async () => {
    const keymap = createKeymap(mailCommands);
    window.addEventListener("keydown", keymap.handleKeyDown);
    const calls: { command: string; args: unknown }[] = [];
    mockIPC((command, args) => {
      calls.push({ command, args });
      return command === "mail_thread" ? [message] : null;
    });
    render(() => (
      <article tabIndex={-1} aria-label="Page">
        <MailThread id="t1" archived={false} />
      </article>
    ));
    await screen.findByText("The sheet.");
    const page = screen.getByRole("article", { name: "Page" });
    page.focus();
    for (const key of [
      { key: "U", shiftKey: true },
      { key: "I", shiftKey: true },
      { key: "u" },
      { key: "s" },
    ]) {
      fireEvent.keyDown(page, key);
    }
    await waitFor(() =>
      expect(
        calls
          .filter((call) => ["set_mail_thread_seen", "star_mail_thread"].includes(call.command))
          .map((call) => [call.command, call.args]),
      ).toEqual([
        ["set_mail_thread_seen", { id: "t1", seen: false }],
        ["set_mail_thread_seen", { id: "t1", seen: true }],
        ["set_mail_thread_seen", { id: "t1", seen: false }],
        ["star_mail_thread", { id: "t1", starred: true }],
      ]),
    );
    window.removeEventListener("keydown", keymap.handleKeyDown);
  });
});
