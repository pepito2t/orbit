import { describe, expect, it } from "vitest";
import { moduleTitle, subViewLabel } from "./breadcrumb";
import { setMailPlace } from "./mail";

describe("subViewLabel", () => {
  it("names the mailbox, or the folder", () => {
    setMailPlace({ account: null, mailbox: "inbox" });
    expect(subViewLabel("mail")).toBe("Inbox");
    setMailPlace({ account: "work", mailbox: "folder", folder: "Receipts" });
    expect(subViewLabel("mail")).toBe("Receipts");
  });

  it("names Docs after its sidebar, Notes", () => {
    expect(moduleTitle("docs")).toBe("Notes");
    expect(moduleTitle("tasks")).toBe("Tasks");
  });

  it("names nothing for a module without sub-views", () => {
    expect(subViewLabel("home")).toBeNull();
  });
});
