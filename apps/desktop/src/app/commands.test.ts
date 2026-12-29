import { describe, expect, it } from "vitest";
import { appCommands } from "./commands";
import { currentRoute } from "./layout";
import { layout } from "./state";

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
