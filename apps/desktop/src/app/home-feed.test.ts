import { describe, expect, it } from "vitest";
import type { FeedItem, ForgeItemView, ThreadView } from "../bindings";
import { type FeedContext, feedDetail, feedTitle } from "./home-feed";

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

const pull = (extra: Partial<ForgeItemView>): ForgeItemView => ({
  block_id: "b1",
  account_id: "gh",
  account_login: "me",
  host: "github.com",
  kind: "pull_request",
  title: "Add the dune palette",
  repo: "lumen-app/lumen",
  number: 482,
  state: "open",
  url: "",
  author: "maya",
  author_avatar: null,
  involvement: "review_requested",
  ci: null,
  additions: null,
  deletions: null,
  labels: [],
  updated_at: "",
  in_inbox: true,
  ...extra,
});

const none: FeedContext = { forge: new Map(), threads: new Map() };
const withPull = (extra: Partial<ForgeItemView>): FeedContext => ({
  forge: new Map([["b1", pull(extra)]]),
  threads: new Map(),
});

describe("feed rows", () => {
  it("says whether a block was created or changed, then its first tag", () => {
    expect(feedDetail(item("doc", 0), none)).toBe("Doc created");
    expect(feedDetail(item("doc", 30, "launch"), none)).toBe("Doc edited · launch");
    expect(feedDetail(item("person", 30), none)).toBe("Contact updated");
    expect(feedDetail(item("agent_chat", 0), none)).toBe("New agent conversation");
  });

  it("names pull requests by number and says why they are there", () => {
    const pr = item("pull_request");
    expect(feedTitle(pr, withPull({}))).toBe("PR #482 · Add the dune palette");
    expect(feedTitle(pr, withPull({ kind: "issue" }))).toBe("Issue #482 · Add the dune palette");
    expect(feedTitle(pr, none)).toBe("Pricing model");
    expect(feedDetail(pr, withPull({}))).toBe("maya requested your review");
    expect(feedDetail(pr, withPull({ involvement: "authored", ci: "failure" }))).toBe(
      "Checks failed · lumen",
    );
    expect(feedDetail(pr, withPull({ involvement: "assigned" }))).toBe("Assigned to you · lumen");
  });

  it("says who wrote a mail the inbox knows", () => {
    const thread = { id: "b1", people: ["Priya Shah"], messages: 3 } as ThreadView;
    expect(
      feedDetail(item("mail_thread"), { forge: new Map(), threads: new Map([["b1", thread]]) }),
    ).toBe("Priya Shah · 3 messages");
  });
});
