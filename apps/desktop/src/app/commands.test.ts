import { afterEach, describe, expect, it } from "vitest";
import { agentsChat, setAgentsChat } from "./agents";
import { appCommands } from "./commands";
import { gitPlace, setGitPlace, setGitRepo } from "./git";
import { currentRoute, navigate } from "./layout";
import { layout, updateLayout } from "./state";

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

describe("c", () => {
  afterEach(() => setAgentsChat(null));

  it("starts a new chat on the Agents page", () => {
    updateLayout((current) => navigate(current, { type: "module", module: "agents" }));
    setAgentsChat("chat-1");
    const create = appCommands().find((command) => command.id === "create");
    expect(create?.when?.()).toBe(true);
    create?.run();
    expect(agentsChat()).toBeNull();
  });
});
