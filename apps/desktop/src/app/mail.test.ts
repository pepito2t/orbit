import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { MailAccountView, MailFolderRole, MailFolderView, MailView } from "../bindings";
import {
  type ComposeInit,
  composeFromMailto,
  folderLabel,
  forwardOf,
  loadThreads,
  type MailEntry,
  mailEntries,
  myAddresses,
  openingHtml,
  placeTarget,
  replyTarget,
  replyTo,
  SIDEBAR_BOXES,
  setSignature,
  threadMessages,
} from "./mail";
import { mailBody } from "./mail-body";
import { mailFrame } from "./mail-html";
import { splitQuotedText } from "./mail-quote";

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
  seen: true,
  outgoing: false,
  draft: false,
  starred: false,
  labels: [],
  ...overrides,
});

const openingText = (init: ComposeInit, accountId: string) =>
  mailBody(openingHtml(init, accountId)).text;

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

describe("replies, forwards and signatures", () => {
  afterEach(() => setSignature("a1", ""));

  it("answers my mail sent only to myself to myself, not to nobody", () => {
    const toSelf = message({
      outgoing: true,
      from: { name: null, address: "me@orbit.test" },
      to: [{ name: null, address: "me@orbit.test" }],
      cc: [],
    });
    expect(replyTo(toSelf, false, ["me@orbit.test"]).to).toBe("me@orbit.test");
  });

  it("treats an alias I sent from as me, in any case", () => {
    const sent = message({
      id: "m2",
      outgoing: true,
      from: { name: null, address: "Alias@Orbit.test" },
      to: [{ name: null, address: "camille@x.ch" }],
    });
    const received = message({
      to: [
        { name: null, address: "alias@orbit.test" },
        { name: null, address: "ana@y.com" },
      ],
    });
    const mine = myAddresses([{ email: "Me@Orbit.test" }], [received, sent]);
    expect(mine).toEqual(["me@orbit.test", "alias@orbit.test"]);
    expect(replyTo(received, true, mine).cc).toBe("ana@y.com, leo@z.io");
  });

  it("answers the thread's last message, mine included, but never a draft", () => {
    const received = message({ id: "r" });
    const sent = message({ id: "s", outgoing: true });
    const draft = message({ id: "d", outgoing: true, draft: true });
    expect(replyTarget([received, sent, draft])?.id).toBe("s");
  });

  it("quotes the original under the reply, after the signature", () => {
    setSignature("a1", "Thomas\n");
    const reply = replyTo(message({ body: "Salut\n\n> avant" }), false, ["me@orbit.test"]);
    const text = openingText({ ...reply, text: "Merci" }, "a1");
    expect(text).toMatch(/^Merci\n\n-- \nThomas\n\nOn .+, Camille wrote:\n> Salut\n>\n>> avant$/);
  });

  it("quotes an HTML original with its formatting, in replies and forwards", () => {
    const original = message({ html: "<h1>Hi</h1><script>x()</script>" });
    for (const init of [replyTo(original, false, ["me@orbit.test"]), forwardOf(original)]) {
      const { text, html } = mailBody(openingHtml(init, "none"));
      expect(html).toMatch(/<blockquote type="cite"[^>]*><h1>Hi<\/h1><\/blockquote>$/);
      expect(text.endsWith("\n> Hi")).toBe(true);
    }
  });

  it("sends replies whose history folds when read, and forwards that stay open", () => {
    const history = '<blockquote type="cite"><p>Older</p></blockquote>';
    const originals = [
      message({ html: `<div><b>Numbers</b></div><p>On 3 Dec 2026, Ana wrote:</p>${history}` }),
      message({ body: "Numbers\n\nOn 3 Dec 2026, Ana wrote:\n> Older" }),
    ];
    for (const original of originals) {
      const sent = (init: ComposeInit) => {
        const { text, html } = mailBody(openingHtml({ ...init, html: "<p><b>Mine</b></p>" }, "x"));
        return { text, html: html ?? "", subject: init.subject };
      };
      const reply = sent(replyTo(original, false, ["me@orbit.test"]));
      const read = mailFrame(reply.html, false, reply.subject);
      expect(read.quoted).toBe(true);
      const body = new DOMParser().parseFromString(read.srcdoc, "text/html").body;
      for (const hidden of body.querySelectorAll("[data-orbit-quoted]")) hidden.remove();
      expect(body.textContent.trim()).toBe("Mine");
      expect(splitQuotedText(reply.text, reply.subject).text).toBe("Mine");

      const forward = sent(forwardOf(original));
      // The forward mark is enough: the user may have changed the subject.
      for (const subject of [forward.subject, "Budget"]) {
        expect(mailFrame(forward.html, false, subject).quoted).toBe(false);
        expect(splitQuotedText(forward.text, subject).quoted).toBe("");
      }
    }
  });

  it("forwards with Fwd:, no recipient, the original headers and its files", () => {
    const original = message({ attachments: [{ name: "a.pdf", size: 3 }] });
    const forward = forwardOf(original);
    expect(forward).toMatchObject({
      to: "",
      subject: "Fwd: Budget",
      forwarding: "m1",
      replyTo: null,
    });
    const text = openingText(forward, "none");
    expect(text).toContain("From: Camille <camille@x.ch>");
    expect(text).toContain("To: me@orbit.test, ana@y.com");
    expect(text).toContain("Cc: leo@z.io");
    expect(text.endsWith("\n\nSalut")).toBe(true);
    expect(forwardOf(message({ subject: "FWD: Budget" })).subject).toBe("FWD: Budget");
  });

  it("adds no signature where none was written or none is wanted", () => {
    expect(openingText({ to: "", cc: "", subject: "", replyTo: null, signed: true }, "a1")).toBe(
      "",
    );
    setSignature("a1", "Thomas");
    expect(openingText({ to: "", cc: "", subject: "", replyTo: null, text: "Hi" }, "a1")).toBe(
      "Hi",
    );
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
  const keys = (accounts: MailAccountView[]) =>
    mailEntries(accounts, [], new Set()).map((entry) => entry.key);

  it("lists the boxes, then one row per account with mail", () => {
    expect(keys([account("a"), account("b"), account("cal", false)])).toEqual([
      "all:inbox",
      "all:snoozed",
      "all:starred",
      "all:sent",
      "all:drafts",
      "all:archive",
      "all:trash",
      "a:inbox",
      "b:inbox",
    ]);
  });

  it("counts the items held for Snoozed and Drafts", () => {
    const entries = mailEntries([account("a")], [], new Set(), [], { snoozed: 3, drafts: 2 });
    const unread = (key: string) => {
      const entry = entries.find((candidate) => candidate.key === key);
      return entry && "unread" in entry ? entry.unread : undefined;
    };
    expect(unread("all:snoozed")).toBe(3);
    expect(unread("all:drafts")).toBe(2);
    expect(unread("all:sent")).toBe(0);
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

  it("puts each account's own folders under its row, as a tree", () => {
    const counts = [
      { account_id: "a", folder: "INBOX", role: "inbox" as const, category: null, unread: 3 },
      { account_id: "a", folder: "srv:Projects/Orbit", role: null, category: null, unread: 5 },
    ];
    const entries = mailEntries([account("a"), account("b")], counts, new Set(), [
      ...FOLDERS,
      folder("b", "Receipts"),
    ]);
    expect(rows(entries)).toEqual([
      "Inbox 3",
      "Snoozed",
      "Starred",
      "Sent",
      "Drafts",
      "Archive (mailbox)",
      "Trash",
      "a:inbox",
      "Clients",
      "Projects",
      "  Orbit 5",
      "Travel/2026",
      "b:inbox",
      "Receipts",
    ]);
    const accountRow = entries.find((entry) => entry.key === "a:inbox");
    expect(accountRow?.kind === "account" && accountRow.fold).toEqual({
      key: "a",
      collapsed: false,
    });
    const orbit = entries.find((entry) => entry.kind === "mailbox" && entry.label === "Orbit");
    expect(orbit?.kind === "mailbox" && orbit.place).toEqual({
      account: "a",
      mailbox: "folder",
      folder: "srv:Projects/Orbit",
    });
  });

  it("folds a parent folder", () => {
    const collapsed = new Set(["folder:a:Projects"]);
    expect(
      rows(mailEntries([account("a")], [], collapsed, FOLDERS)).slice(SIDEBAR_BOXES.length),
    ).toEqual(["a:inbox", "Clients", "Projects", "Travel/2026"]);
  });

  it("folds an account's folders under its row", () => {
    const accounts = [account("a"), account("b")];
    const all = [...FOLDERS, folder("b", "Receipts")];
    expect(
      rows(mailEntries(accounts, [], new Set(["a"]), all)).slice(SIDEBAR_BOXES.length),
    ).toEqual(["a:inbox", "b:inbox", "Receipts"]);
  });

  it("splits a folder name only where a listed parent ends", () => {
    const crew = [
      folder("a", "<crew/>"),
      folder("a", "<crew/>/Hackathon"),
      folder("a", "Clients"),
      folder("a", "Clients/ACME"),
    ];
    expect(
      rows(mailEntries([account("a")], [], new Set(), crew)).slice(SIDEBAR_BOXES.length),
    ).toEqual(["a:inbox", "<crew/>", "  Hackathon", "Clients", "  ACME"]);
    expect(folderLabel(crew[1] as MailFolderView, crew)).toBe("Hackathon");
    expect(folderLabel(crew[0] as MailFolderView, crew)).toBe("<crew/>");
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

describe("loadThreads", () => {
  afterEach(() => clearMocks());

  it("names a conversation without a subject", async () => {
    mockIPC((command) =>
      command === "mail_threads"
        ? [
            { id: "t1", subject: "" },
            { id: "t2", subject: "Budget" },
          ]
        : null,
    );
    const threads = await loadThreads("inbox", null, null);
    expect(threads.map((thread) => thread.subject)).toEqual(["(no subject)", "Budget"]);
  });
});

describe("composeFromMailto", () => {
  it("fills recipients, subject and body from the link", () => {
    expect(
      composeFromMailto(
        "mailto:lea@x.ch?cc=max@x.ch&subject=Hello%20there&body=1+1%3D2&to=bob@x.ch",
      ),
    ).toEqual({
      to: "lea@x.ch, bob@x.ch",
      cc: "max@x.ch",
      subject: "Hello there",
      text: "1+1=2",
      replyTo: null,
      signed: true,
    });
  });

  it("keeps a badly encoded part as written and ignores other links", () => {
    expect(composeFromMailto("mailto:?subject=100%")?.subject).toBe("100%");
    expect(composeFromMailto("https://x.ch")).toBeNull();
  });
});
