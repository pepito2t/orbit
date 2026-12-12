import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { MailAccountView, MailFolderRole, MailFolderView, MailView } from "../bindings";
import { type MailEntry, mailEntries, placeTarget, replyTo, threadMessages } from "./mail";

const message = (overrides: Partial<MailView>): MailView => ({
  id: "m1",
  account_id: "a1",
  subject: "Budget",
  from: { name: "Camille", address: "camille@x.ch" },
  reply_to: [],
  to: [
    { name: null, address: "me@orbit.test" },
    { name: null, address: "ana@y.com" },
  ],
  cc: [{ name: null, address: "leo@z.io" }],
  sent_at: "2026-12-07T10:00:00Z",
  body: "Salut",
  html: null,
  attachments: [],
  truncated: false,
  outgoing: false,
  draft: false,
  starred: false,
  labels: [],
  ...overrides,
});

describe("replyTo", () => {
  it("answers the sender, and everyone else in copy for reply-all", () => {
    expect(replyTo(message({}), false, ["me@orbit.test"])).toMatchObject({
      to: "Camille <camille@x.ch>",
      cc: "",
      subject: "Re: Budget",
      replyTo: "m1",
      accountId: "a1",
    });
    expect(replyTo(message({}), true, ["me@orbit.test"]).cc).toBe("ana@y.com, leo@z.io");
  });

  it("answers the Reply-To address when the sender set one", () => {
    const reply_to = [{ name: "Support", address: "help@x.ch" }];
    expect(replyTo(message({ reply_to }), false, ["me@orbit.test"]).to).toBe("Support <help@x.ch>");
    const list = [{ name: null, address: "Liste@x.ch" }];
    const toList = message({ reply_to: list, cc: [{ name: "Liste", address: "liste@x.ch" }] });
    expect(replyTo(toList, true, ["me@orbit.test"]).cc).toBe("ana@y.com");
  });

  it("quotes a sender name holding a comma so the list still splits", () => {
    const from = { name: "Dupont, Marie", address: "m@x.ch" };
    expect(replyTo(message({ from }), false, ["me@orbit.test"]).to).toBe(
      '"Dupont, Marie" <m@x.ch>',
    );
  });

  it("answers my own message to its recipients and keeps an existing Re:", () => {
    const mine = message({ outgoing: true, subject: "RE: Budget", cc: [] });
    expect(replyTo(mine, false, ["me@orbit.test"])).toMatchObject({
      to: "ana@y.com",
      subject: "RE: Budget",
    });
  });
});

describe("mailEntries", () => {
  const account = (id: string, has_mail = true): MailAccountView => ({
    id,
    name: id,
    email: `${id}@orbit.test`,
    google: false,
    provider: "imap",
    has_mail,
    avatar: null,
    last_sync_at: null,
    last_error: null,
  });
  const keys = (accounts: MailAccountView[], scope: string | null = null) =>
    mailEntries(accounts, [], new Set(), [], scope).map((entry) => entry.key);

  it("lists the boxes of every account, then the accounts", () => {
    expect(keys([account("a"), account("b"), account("cal", false)])).toEqual([
      "all:inbox",
      "all:signal",
      "all:noise",
      "all:snoozed",
      "all:sent",
      "all:archive",
      "all:trash",
      "account:a",
      "account:b",
    ]);
  });

  it("narrows the boxes to the account picked as scope", () => {
    expect(keys([account("a"), account("b")], "b")).toEqual([
      "b:inbox",
      "b:signal",
      "b:noise",
      "b:snoozed",
      "b:sent",
      "b:archive",
      "b:trash",
      "account:a",
      "account:b",
    ]);
    const scoped = mailEntries([account("a"), account("b")], [], new Set(), [], "b");
    expect(scoped.filter((entry) => entry.kind === "account" && entry.scoped)).toHaveLength(1);
  });

  const folder = (
    account_id: string,
    display: string,
    role: MailFolderRole | null = null,
    selectable = true,
  ): MailFolderView => ({
    account_id,
    name: `srv:${display}`,
    display,
    delimiter: "/",
    role,
    selectable,
  });
  const rows = (entries: MailEntry[]) =>
    entries.map((entry) =>
      entry.kind === "account"
        ? entry.key
        : `${"  ".repeat(entry.depth ?? 0)}${entry.kind === "group" ? "+" : ""}${entry.label}${
            entry.kind === "mailbox" && entry.unread ? ` ${entry.unread}` : ""
          }`,
    );
  const FOLDERS = [
    folder("a", "INBOX", "inbox"),
    folder("a", "[Gmail]", null, false),
    folder("a", "[Gmail]/Sent Mail", "sent"),
    folder("a", "[Gmail]/Spam", "spam"),
    folder("a", "Travel/2026"),
    folder("a", "Projects"),
    folder("a", "Projects/Orbit"),
    folder("a", "Clients"),
  ];

  it("shows the special folders the scope has, then the scope's own folders as a tree", () => {
    const counts = [
      {
        account_id: "a",
        folder: "INBOX",
        role: "inbox" as const,
        category: "signal" as const,
        unread: 2,
      },
      {
        account_id: "a",
        folder: "INBOX",
        role: "inbox" as const,
        category: "noise" as const,
        unread: 1,
      },
      { account_id: "a", folder: "[Gmail]/Spam", role: "spam" as const, category: null, unread: 4 },
      { account_id: "a", folder: "srv:Projects/Orbit", role: null, category: null, unread: 5 },
    ];
    const entries = mailEntries([account("a"), account("b")], counts, new Set(), FOLDERS, "a");
    expect(rows(entries)).toEqual([
      "Inbox 3",
      "Important 2",
      "Other 1",
      "Snoozed",
      "Sent",
      "Archived",
      "Spam",
      "account:a",
      "account:b",
      "Clients",
      "Projects",
      "  Orbit 5",
      "+Travel",
      "  2026",
    ]);
    const orbit = entries.find((entry) => entry.kind === "mailbox" && entry.label === "Orbit");
    expect(orbit?.kind === "mailbox" && orbit.place).toEqual({
      account: "a",
      mailbox: "folder",
      folder: "srv:Projects/Orbit",
    });
    // Every account at once: their folders would mix, so none show.
    expect(
      rows(mailEntries([account("a"), account("b")], counts, new Set(), FOLDERS)),
    ).not.toContain("Clients");
  });

  it("folds a parent folder, and shows a single account's folders without a scope", () => {
    const collapsed = new Set(["folder:a:Projects", "folder:a:Travel"]);
    expect(rows(mailEntries([account("a")], [], collapsed, FOLDERS))).toEqual([
      "Inbox",
      "Important",
      "Other",
      "Snoozed",
      "Sent",
      "Archived",
      "Spam",
      "account:a",
      "Clients",
      "Projects",
      "+Travel",
    ]);
  });
});

describe("placeTarget", () => {
  it("moves from the inbox for its categories, else from the place's own folder", () => {
    expect(placeTarget({ account: null, mailbox: "signal" })).toEqual({ role: "inbox" });
    expect(placeTarget({ account: "a", mailbox: "spam" })).toEqual({ role: "spam" });
    expect(placeTarget({ account: "a", mailbox: "folder", folder: "X" })).toEqual({ folder: "X" });
  });
});

describe("threadMessages", () => {
  afterEach(() => clearMocks());

  function serve(stored: MailView[], loaded: () => MailView[]): string[] {
    const calls: string[] = [];
    mockIPC((command) => {
      calls.push(command);
      if (command === "mail_thread") return stored;
      if (command === "load_mail_bodies") return loaded();
      return null;
    });
    return calls;
  }

  it("downloads the bodies of old messages once, then shows them", async () => {
    const fetched = message({ html: "<p>Hi</p>" });
    const calls = serve([message({})], () => [fetched]);
    expect(await threadMessages("t-old")).toEqual([fetched]);
    expect(await threadMessages("t-old")).toEqual([message({})]);
    expect(calls.filter((call) => call === "load_mail_bodies")).toHaveLength(1);
  });

  it("leaves messages that already have their body, or are too large, alone", async () => {
    const calls = serve([message({ html: "" }), message({ truncated: true })], () => []);
    await threadMessages("t-new");
    expect(calls).toEqual(["mail_thread"]);
  });

  it("keeps the stored text when the download fails", async () => {
    serve([message({})], () => {
      throw new Error("offline");
    });
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await threadMessages("t-offline")).toEqual([message({})]);
    expect(logged).toHaveBeenCalledOnce();
    logged.mockRestore();
  });
});
