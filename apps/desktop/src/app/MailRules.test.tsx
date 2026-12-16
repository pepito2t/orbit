import { fireEvent, render, screen, waitFor, within } from "@solidjs/testing-library";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { afterEach, describe, expect, it } from "vitest";
import type { MailAccountView, MailFolderView, MailRuleForm, MailRuleView } from "../bindings";
import { MailRules } from "./MailRules";
import { MailThread } from "./MailThread";
import { dismissToast, toast } from "./state";

afterEach(() => {
  clearMocks();
  dismissToast();
});

const account = (id: string, email: string): MailAccountView => ({
  id,
  name: "Me",
  email,
  google: false,
  provider: "imap",
  has_mail: true,
  avatar: null,
  last_sync_at: null,
  last_error: null,
});
const folder = (
  account_id: string,
  name: string,
  role: MailFolderView["role"] = null,
): MailFolderView => ({
  account_id,
  name,
  display: name,
  delimiter: "/",
  role,
  selectable: true,
});
const form: MailRuleForm = {
  enabled: true,
  account_id: "a1",
  sender: "",
  recipient: "",
  subject: "",
  has_attachment: false,
  archive: false,
  folder: null,
  mark_read: false,
  star: false,
  category: null,
};
const rule = (id: string, change: Partial<MailRuleForm>, broken = false): MailRuleView => ({
  id,
  broken,
  rule: { ...form, ...change },
});

/** Answers as the backend does, and records every change asked. */
function backend(rules: MailRuleView[], answers: Record<string, () => unknown> = {}) {
  const changes: [string, unknown][] = [];
  mockIPC((command, args) => {
    if (command === "mail_rules") return rules;
    if (command === "mail_accounts") return [account("a1", "me@x.ch"), account("a2", "me@y.ch")];
    if (command === "mail_folders") {
      return [folder("a1", "Shops"), folder("a1", "Trash", "trash"), folder("a2", "Family")];
    }
    if (command.includes("mail_rule")) {
      changes.push([command, args]);
      return answers[command]?.() ?? null;
    }
    return null;
  });
  return changes;
}

const openMenu = async (row: HTMLElement) => {
  const trigger = within(row).getByRole("button", { name: "More actions" });
  fireEvent.pointerDown(trigger, { button: 0, pointerType: "mouse" });
  fireEvent.click(trigger);
};
const pick = async (name: string) => {
  const item = await screen.findByRole("menuitem", { name });
  fireEvent.pointerUp(item, { button: 0, pointerType: "mouse" });
  fireEvent.click(item);
};

describe("MailRules", () => {
  it("lists rules in words, shows the broken one, and turns one off", async () => {
    const shops = rule("r1", { sender: "shop.ch", folder: "Shops", mark_read: true });
    const gone = rule("r2", { subject: "Invoice", folder: "Old" }, true);
    const changes = backend([shops, gone]);
    render(() => <MailRules />);
    await waitFor(() => expect(screen.getAllByRole("listitem")).toHaveLength(2));
    const [first, second] = screen.getAllByRole("listitem") as [HTMLElement, HTMLElement];
    await waitFor(() =>
      expect(first.textContent).toContain("From shop.chMove to Shops · Mark as read · me@x.ch"),
    );
    expect(first.textContent).not.toContain("gone");
    expect(second.textContent).toContain("This folder is gone");
    expect(screen.getByText(/only while Orbit is open/)).toBeTruthy();

    fireEvent.click(within(first).getByRole("switch", { name: "Use this rule" }));
    await waitFor(() =>
      expect(changes).toEqual([
        ["save_mail_rule", { id: "r1", rule: { ...shops.rule, enabled: false } }],
      ]),
    );
  });

  it("adds a rule, offering only the chosen account's own folders", async () => {
    const changes = backend([]);
    render(() => <MailRules />);
    fireEvent.click(screen.getByRole("button", { name: /New rule/ }));
    const dialog = await screen.findByRole("dialog", { name: "New rule" });
    const place = within(dialog).getByRole("combobox", { name: "Move to" });
    const places = () => [...place.querySelectorAll("option")].map((option) => option.textContent);
    expect(places()).toEqual(["Keep in the inbox", "Archive"]);

    await within(dialog).findByRole("option", { name: "me@x.ch" });
    fireEvent.change(within(dialog).getByRole("combobox", { name: "Account" }), {
      target: { value: "a1" },
    });
    await waitFor(() => expect(places()).toEqual(["Keep in the inbox", "Archive", "Shops"]));
    fireEvent.input(within(dialog).getByRole("textbox", { name: "From" }), {
      target: { value: "shop.ch" },
    });
    fireEvent.change(place, { target: { value: "folder:Shops" } });
    fireEvent.click(within(dialog).getByRole("checkbox", { name: "Mark as read" }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
    const saved = { ...form, sender: "shop.ch", folder: "Shops", mark_read: true };
    await waitFor(() => expect(changes).toEqual([["save_mail_rule", { id: null, rule: saved }]]));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("keeps the dialog open with the reason when a rule is refused", async () => {
    backend([], {
      save_mail_rule: () => {
        throw { kind: "Invalid", message: "Add at least one condition." };
      },
    });
    render(() => <MailRules />);
    fireEvent.click(screen.getByRole("button", { name: /New rule/ }));
    const dialog = await screen.findByRole("dialog", { name: "New rule" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
    expect((await within(dialog).findByRole("alert")).textContent).toBe(
      "Add at least one condition.",
    );
  });

  it("reorders, and deletes only once confirmed", async () => {
    const changes = backend([rule("r1", { sender: "a.ch" }), rule("r2", { sender: "b.ch" })]);
    render(() => <MailRules />);
    await waitFor(() => expect(screen.getAllByRole("listitem")).toHaveLength(2));
    await openMenu(screen.getAllByRole("listitem")[1] as HTMLElement);
    expect(screen.queryByRole("menuitem", { name: "Move down" })).toBeNull();
    await pick("Move up");
    await waitFor(() => expect(changes).toEqual([["order_mail_rules", { ids: ["r2", "r1"] }]]));

    changes.length = 0;
    await openMenu(screen.getAllByRole("listitem")[0] as HTMLElement);
    await pick("Delete");
    const asked = await screen.findByRole("dialog", { name: "Delete this rule?" });
    expect(changes).toEqual([]);
    fireEvent.click(within(asked).getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(changes).toEqual([["delete_mail_rule", { id: "r1" }]]));
  });

  it("applies to existing mail only after showing how many conversations match", async () => {
    const changes = backend([rule("r1", { sender: "a.ch", archive: true })], {
      count_mail_rule_matches: () => 12,
      apply_mail_rule: () => 12,
    });
    render(() => <MailRules />);
    await openMenu(await screen.findByRole("listitem"));
    await pick("Apply to existing mail…");
    const asked = await screen.findByRole("dialog", { name: "Apply to existing mail?" });
    expect(asked.textContent).toContain("12 conversations in your inbox match");
    expect(changes.map(([command]) => command)).toEqual(["count_mail_rule_matches"]);
    fireEvent.click(within(asked).getByRole("button", { name: "Apply" }));
    await waitFor(() => expect(toast()?.message).toBe("12 conversations sorted"));
    expect(changes.at(-1)).toEqual(["apply_mail_rule", { id: "r1" }]);
  });

  it("starts a rule from an open mail with its sender and account", async () => {
    const message = {
      id: "m1",
      account_id: "a1",
      subject: "Sale",
      from: { name: "Shop", address: "news@shop.ch" },
      reply_to: [],
      to: [{ name: null, address: "me@x.ch" }],
      cc: [],
      sent_at: new Date().toISOString(),
      body: "Hello",
      html: "",
      attachments: [],
      truncated: false,
      seen: true,
      outgoing: false,
      draft: false,
      starred: false,
      labels: [],
      unsubscribe: null,
    };
    const mine = {
      ...message,
      id: "m2",
      body: "Thanks",
      from: { name: "Me", address: "me@x.ch" },
      outgoing: true,
    };
    const changes: unknown[] = [];
    mockIPC((command, args) => {
      if (command === "mail_thread") return [message, mine];
      if (command === "mail_accounts") return [account("a1", "me@x.ch")];
      if (command === "mail_folders") return [folder("a1", "Shops")];
      if (command === "save_mail_rule") changes.push(args);
      return null;
    });
    render(() => <MailThread id="t1" archived={false} />);
    await screen.findByText("Hello");
    await openMenu(screen.getByRole("toolbar", { name: "Actions" }));
    await pick("Create a rule for this sender…");
    const dialog = await screen.findByRole("dialog", { name: "New rule" });
    const sender = within(dialog).getByRole<HTMLInputElement>("textbox", { name: "From" });
    expect(sender.value).toBe("news@shop.ch");
    fireEvent.change(within(dialog).getByRole("combobox", { name: "Move to" }), {
      target: { value: "archive" },
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(changes).toEqual([
        { id: null, rule: { ...form, sender: "news@shop.ch", archive: true } },
      ]),
    );
  });
});
