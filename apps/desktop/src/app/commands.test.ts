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

describe("Notes", () => {
  const run = (id: string) =>
    appCommands()
      .find((command) => command.id === id)
      ?.run();
  const route = () => {
    const pane = layout.panes[layout.focused];
    return pane && currentRoute(pane);
  };

  it("lands g t on Tasks, g d on Docs and Go to Notes on Tasks", () => {
    const keys = (id: string) => appCommands().find((command) => command.id === id)?.keys;
    expect(keys("go.tasks")).toEqual(["g t"]);
    expect(keys("go.docs")).toEqual(["g d"]);
    run("go.docs");
    expect(route()).toEqual({ type: "module", module: "docs" });
    run("go.tasks");
    expect(route()).toEqual({ type: "module", module: "tasks" });
    run("go.docs");
    run("go.notes");
    expect(route()).toEqual({ type: "module", module: "tasks" });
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
