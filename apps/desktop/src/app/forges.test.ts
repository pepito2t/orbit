import { describe, expect, it } from "vitest";
import type { ForgeItemView } from "../bindings";
import { inboxOrder, inInbox, reference } from "./forges";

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
    expect(inInbox(review, { repos: ["Orbit/App"] })).toBe(true);
    expect(inInbox(review, { repos: ["orbit/site"] })).toBe(false);
  });
});
