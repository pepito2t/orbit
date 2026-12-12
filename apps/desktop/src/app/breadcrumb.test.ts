import { describe, expect, it } from "vitest";
import { subViewLabel } from "./breadcrumb";
import { setGitPlace } from "./git";
import { setMailPlace } from "./mail";
import { setTaskView } from "./state";

describe("subViewLabel", () => {
  it("names the mailbox, or the folder", () => {
    setMailPlace({ account: null, mailbox: "inbox" });
    expect(subViewLabel("mail")).toBe("Inbox");
    setMailPlace({ account: "work", mailbox: "folder", folder: "Receipts" });
    expect(subViewLabel("mail")).toBe("Receipts");
  });

  it("names the task view", () => {
    setTaskView("board");
    expect(subViewLabel("tasks")).toBe("Kanban");
    setTaskView("list");
    expect(subViewLabel("tasks")).toBe("List");
  });

  it("names the forge inbox, the only place left without a repo", () => {
    setGitPlace({ kind: "changes" });
    expect(subViewLabel("forges")).toBe("Pull requests & issues");
  });

  it("names nothing for a module without sub-views", () => {
    expect(subViewLabel("home")).toBeNull();
  });
});
