import { fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { afterEach, describe, expect, it } from "vitest";
import type { MailAccountView, ThreadView } from "../bindings";
import { MailView } from "./MailView";
import { layout, toast, undoLast } from "./state";

afterEach(() => clearMocks());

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
  subject,
  category,
  last_at: new Date().toISOString(),
  account_email: account.email,
  people: ["Camille"],
  snippet: "Les chiffres sont prêts",
  messages: 2,
  unread: 1,
  starred: false,
  labels: [],
});

describe("MailView", () => {
  it("archives with e at once, undo brings it back, and 2 shows Other", async () => {
    const archived = new Set<string>();
    const calls: unknown[] = [];
    const boxes: unknown[] = [];
    mockIPC((command, args) => {
      if (command === "mail_accounts") return [account];
      if (command === "mail_threads") {
        const { category, archived: inArchive } = args as { category: string; archived: boolean };
        boxes.push(category);
        const all = [thread("t1", "Budget Q1", "signal"), thread("t2", "Promo -50%", "noise")];
        return all.filter((t) => t.category === category && archived.has(t.id) === inArchive);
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

  it("undoing a refile forgets the sender rule when there was none", async () => {
    const calls: unknown[] = [];
    mockIPC((command, args) => {
      if (command === "mail_accounts") return [account];
      if (command === "mail_threads") {
        const { category } = args as { category: string };
        return category === "signal" ? [thread("t1", "Budget Q1", "signal")] : [];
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

  it("asks to connect an account when there is none", async () => {
    mockIPC((command) => (command === "mail_accounts" || command === "mail_threads" ? [] : null));
    render(() => <MailView paneIndex={0} focused={false} />);
    expect(await screen.findByRole("button", { name: "Connect an account" })).toBeTruthy();
    expect(screen.queryByText(/archiver/)).toBeNull();
  });

  it("stars with s, trashes with #, and undo takes it out of the trash", async () => {
    const calls: unknown[] = [];
    const trashed = new Set<string>();
    mockIPC((command, args) => {
      if (command === "mail_accounts") return [account];
      if (command === "mail_threads") {
        const { category } = args as { category: string };
        return category === "signal" && !trashed.has("t1")
          ? [thread("t1", "Budget Q1", "signal")]
          : [];
      }
      if (command === "star_mail_thread")
        calls.push(["star", (args as { starred: boolean }).starred]);
      if (command === "trash_mail_thread") {
        calls.push("trash");
        trashed.add("t1");
      }
      if (command === "untrash_mail_thread") {
        calls.push("untrash");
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
    await waitFor(() => expect(calls).toContain("untrash"));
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
            starred: false,
            labels: [],
          },
        ];
      }
      return null;
    });
    const before = JSON.stringify(layout);
    render(() => <MailView paneIndex={0} focused={false} />);
    const list = await screen.findByRole("listbox", { name: "Important" });
    await waitFor(() => expect(list.textContent).toContain("Budget Q1"));
    expect(calls).not.toContain("mail_thread");

    fireEvent.keyDown(list, { key: "Enter" });
    await screen.findByText("Les chiffres sont en pièce jointe.");
    const reader = screen.getByRole("article", { name: "Budget Q1" });
    await waitFor(() => expect(document.activeElement).toBe(reader));
    await waitFor(() => expect(calls).toContain("open_mail_thread"));
    expect(screen.getByRole("listbox", { name: "Important" })).toBeTruthy();
    expect(JSON.stringify(layout)).toBe(before);

    fireEvent.keyDown(reader, { key: "Escape" });
    expect(document.activeElement).toBe(screen.getByRole("listbox", { name: "Important" }));

    fireEvent.keyDown(screen.getByRole("listbox", { name: "Important" }), { key: "Enter" });
    const again = await screen.findByRole("article", { name: "Budget Q1" });
    fireEvent.keyDown(again, { key: "e" });
    await waitFor(() => expect(calls).toContain("archive_mail_thread"));
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole("listbox", { name: "Important" })),
    );
    expect(JSON.stringify(layout)).toBe(before);
  });
});
