import { fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { afterEach, describe, expect, it } from "vitest";
import type { MailAccountView, ThreadView } from "../bindings";
import { MailView } from "./MailView";
import { toast, undoLast } from "./state";

afterEach(() => clearMocks());

const account: MailAccountView = {
  id: "a1",
  name: "Thomas",
  email: "me@orbit.test",
  google: false,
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
});

describe("MailView", () => {
  it("archives with e at once, undo brings it back, and 2 shows Noise", async () => {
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
    const list = await screen.findByRole("listbox", { name: "Signal" });
    await waitFor(() => expect(list.textContent).toContain("Budget Q1"));
    expect(list.textContent).not.toContain("Promo");

    fireEvent.keyDown(list, { key: "e" });
    await waitFor(() => expect(calls).toEqual([true]));
    await waitFor(() => expect(toast()?.message).toContain("Conversation archivée"));
    await waitFor(() =>
      expect(screen.queryByRole("listbox", { name: "Signal" })?.textContent ?? "").not.toContain(
        "Budget Q1",
      ),
    );
    await undoLast();
    await waitFor(() =>
      expect(screen.getByRole("listbox", { name: "Signal" }).textContent).toContain("Budget Q1"),
    );
    expect(calls).toEqual([true, false]);

    fireEvent.keyDown(screen.getByRole("listbox", { name: "Signal" }), { key: "2" });
    const noise = await screen.findByRole("listbox", { name: "Noise" });
    await waitFor(() => expect(noise.textContent).toContain("Promo -50%"));
    expect(boxes).toContain("noise");
  });

  it("asks to connect an account when there is none", async () => {
    mockIPC((command) => (command === "mail_accounts" || command === "mail_threads" ? [] : null));
    render(() => <MailView paneIndex={0} focused={false} />);
    expect(await screen.findByRole("button", { name: "Connecter un compte" })).toBeTruthy();
  });
});
