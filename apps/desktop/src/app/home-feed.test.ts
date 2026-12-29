import { describe, expect, it } from "vitest";
import type { FeedItem, ThreadView } from "../bindings";
import { type FeedContext, feedDetail } from "./home-feed";

const item = (
  kind: FeedItem["summary"]["block"]["kind"],
  createdMinutesBefore = 30,
  tag?: string,
): FeedItem => ({
  summary: {
    block: {
      id: "b1",
      kind,
      title: "Pricing model",
      created_at: new Date(Date.UTC(2026, 11, 8, 9, 0)).toISOString(),
      updated_at: new Date(Date.UTC(2026, 11, 8, 9, createdMinutesBefore)).toISOString(),
      archived_at: null,
      done_at: null,
    },
    status: null,
    priority: null,
    due: null,
    remind_at: null,
    tags: tag ? [{ id: "t1", name: tag, color: "#5b8def" }] : [],
    assignees: [],
    favorite: false,
    in_vault: false,
  },
  unread: false,
});

const none: FeedContext = { threads: new Map() };
describe("feed rows", () => {
  it("says whether a block was created or changed, then its first tag", () => {
    expect(feedDetail(item("doc", 0), none)).toBe("Doc created");
    expect(feedDetail(item("doc", 30, "launch"), none)).toBe("Doc edited · launch");
    expect(feedDetail(item("person", 30), none)).toBe("Contact updated");
  });

  it("says who wrote a mail the inbox knows", () => {
    const thread = { id: "b1", people: ["Priya Shah"], messages: 3 } as ThreadView;
    expect(feedDetail(item("mail_thread"), { threads: new Map([["b1", thread]]) })).toBe(
      "Priya Shah · 3 messages",
    );
  });
});
