import { describe, expect, it } from "vitest";
import { moduleTitle, subViewLabel } from "./breadcrumb";
import { setForgeAccount } from "./forges";
import { setGitPlace, setGitRepo, showRepo } from "./git";
import { setMailPlace } from "./mail";

describe("subViewLabel", () => {
  it("names the mailbox, or the folder", () => {
    setMailPlace({ account: null, mailbox: "inbox" });
    expect(subViewLabel("mail")).toBe("Inbox");
    setMailPlace({ account: "work", mailbox: "folder", folder: "Receipts" });
    expect(subViewLabel("mail")).toBe("Receipts");
  });

  it("falls back to the forge inbox while no repo is open", () => {
    setGitRepo(null);
    setGitPlace({ kind: "changes" });
    expect(subViewLabel("forges")).toBe("To review");
  });

  it("reads Forges everywhere, with the open repo before its view", () => {
    showRepo("/code/orbit");
    expect(moduleTitle("forges")).toBe("Forges");
    expect(subViewLabel("forges")).toBe("orbit / Changes");
    setGitPlace({ kind: "inbox", repo: "/code/orbit" });
    expect(subViewLabel("forges")).toBe("orbit / Pull requests & issues");
    setGitPlace({ kind: "inbox", involvement: "review_requested" });
    expect(subViewLabel("forges")).toBe("To review");
    setGitPlace({
      kind: "review",
      id: "pr",
      tab: "conversation",
      from: { kind: "inbox", involvement: "review_requested" },
    });
    expect(subViewLabel("forges")).toBe("To review");
    showRepo("ssh://dev@lumen-server/srv/orbit-dayz");
    expect(subViewLabel("forges")).toBe("orbit-dayz");
    setGitRepo(null);
  });

  it("names the forge inbox All accounts when it shows several", () => {
    const accounts = [
      { id: "a", name: "anamartins" },
      { id: "b", name: "lumen-studio" },
    ];
    showRepo("/code/orbit");
    setGitPlace({ kind: "inbox", involvement: "review_requested" });
    expect(subViewLabel("forges", accounts)).toBe("All accounts");
    setForgeAccount("b");
    expect(subViewLabel("forges", accounts)).toBe("To review");
    setForgeAccount(null);
    setGitPlace({ kind: "inbox", forgeRepo: "lumen/site" });
    expect(subViewLabel("forges", accounts)).toBe("lumen/site");
    setGitRepo(null);
  });

  it("names Docs after its sidebar, Notes", () => {
    expect(moduleTitle("docs")).toBe("Notes");
    expect(moduleTitle("tasks")).toBe("Tasks");
  });

  it("names nothing for a module without sub-views", () => {
    expect(subViewLabel("home")).toBeNull();
  });
});
