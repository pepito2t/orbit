import { describe, expect, it } from "vitest";
import type { ForgeItemView } from "../bindings";
import { firstPerAccount, inboxOrder, inInbox, reference } from "./forges";

const item = (number: number, involvement: string, updated: string): ForgeItemView => ({
  block_id: `b${number}`,
  account_id: "a",
  account_login: "thomas",
  host: "github.com",
  kind: "pull_request",
  title: "T",
  repo: "orbit/app",
  number,
  state: "open",
  url: "https://github.com/orbit/app/pull/1",
  author: "camille",
  involvement,
  ci: null,
  labels: [],
  updated_at: updated,
  additions: null,
  deletions: null,
  in_inbox: true,
});

describe("forge inbox", () => {
  it("puts reviews first, then newest", () => {
    const ordered = inboxOrder([
      item(1, "authored", "2026-12-07T12:00:00Z"),
      item(2, "review_requested", "2026-12-01T00:00:00Z"),
      item(3, "authored", "2026-12-07T13:00:00Z"),
    ]);
    expect(ordered.map((entry) => entry.number)).toEqual([2, 3, 1]);
  });

  it("writes GitLab merge requests with !", () => {
    expect(reference(item(5, "assigned", ""), true)).toBe("orbit/app!5");
    expect(reference(item(5, "assigned", ""), false)).toBe("orbit/app#5");
  });

  it("keeps one involvement or one repo's items", () => {
    const review = item(1, "review_requested", "2026-12-07T12:00:00Z");
    expect(inInbox(review, {})).toBe(true);
    expect(inInbox(review, { involvement: "authored" })).toBe(false);
    expect(inInbox(review, { forgeRepo: "orbit/app" })).toBe(true);
    expect(inInbox(review, { forgeRepo: "orbit/site" })).toBe(false);
  });
});

describe("firstPerAccount", () => {
  it("keeps each account's first items in order and counts the rest", () => {
    const of = (number: number, account: string) => ({
      ...item(number, "review_requested", "2026-12-01T00:00:00Z"),
      account_id: account,
    });
    const items = [of(1, "a"), of(2, "b"), of(3, "a"), of(4, "a"), of(5, "b"), of(6, "a")];
    const { shown, hidden, hiddenAccounts } = firstPerAccount(items, 2);
    expect(shown.map((entry) => entry.number)).toEqual([1, 2, 3, 5]);
    expect([hidden, hiddenAccounts]).toEqual([2, 1]);
    expect(firstPerAccount(items, 9).hidden).toBe(0);
  });
});
