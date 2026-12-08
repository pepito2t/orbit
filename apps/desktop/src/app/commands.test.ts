import { afterEach, describe, expect, it } from "vitest";
import { appCommands } from "./commands";
import { gitPlace, setGitPlace, setGitRepo } from "./git";
import { currentRoute } from "./layout";
import { layout } from "./state";

afterEach(() => setGitRepo(null));

describe("g r", () => {
  it("opens Forges on the repo rather than the inbox", () => {
    setGitRepo("/r/orbit");
    setGitPlace({ kind: "inbox" });
    appCommands()
      .find((command) => command.id === "go.repos")
      ?.run();
    expect(gitPlace()).toEqual({ kind: "changes" });
    const pane = layout.panes[layout.focused];
    expect(pane && currentRoute(pane)).toEqual({ type: "module", module: "forges" });
  });
});
