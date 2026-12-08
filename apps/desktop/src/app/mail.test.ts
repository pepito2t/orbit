import { describe, expect, it } from "vitest";
import type { MailAccountView, MailView } from "../bindings";
import { mailEntries, replyTo } from "./mail";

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
  attachments: [],
  truncated: false,
  outgoing: false,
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
  const keys = (accounts: MailAccountView[]) =>
    mailEntries(accounts, [], new Set()).map((entry) => entry.key);

  it("puts the inboxes of every account first, then one group per account", () => {
    expect(keys([account("a"), account("b"), account("cal", false)])).toEqual([
      "all:inbox",
      "all:signal",
      "all:noise",
      "all:archive",
      "account:a",
      "a:inbox",
      "a:sent",
      "a:archive",
      "a:trash",
      "account:b",
      "b:inbox",
      "b:sent",
      "b:archive",
      "b:trash",
    ]);
  });

  it("folds the unified section into a single account's group", () => {
    expect(keys([account("a")])).toEqual([
      "account:a",
      "all:inbox",
      "all:signal",
      "all:noise",
      "all:sent",
      "all:archive",
      "all:trash",
    ]);
  });
});
