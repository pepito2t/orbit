import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { afterEach, describe, expect, it } from "vitest";
import { currentRoute } from "../app/layout";
import { layout } from "../app/state";
import { theme } from "../theme/theme";
import { completeEx, parseEx, runEx } from "./ex";

afterEach(() => clearMocks());

const block = (id: string, title: string, kind = "doc") => ({
  id,
  kind,
  title,
  created_at: "2026-12-07T10:00:00Z",
  updated_at: "2026-12-07T10:00:00Z",
  archived_at: null,
  done_at: null,
});

const route = () => {
  const pane = layout.panes[layout.focused];
  return pane ? currentRoute(pane) : undefined;
};

describe("parseEx", () => {
  it("splits name, bang and arguments", () => {
    expect(parseEx(":vs! Plan de lancement")).toEqual({
      name: "vs",
      bang: true,
      args: "Plan de lancement",
    });
    expect(parseEx("q")).toEqual({ name: "q", bang: false, args: "" });
    expect(parseEx(":  ")).toBeNull();
  });
});

describe("runEx", () => {
  it("opens a block by title, preferring an exact match", async () => {
    mockIPC((command) =>
      command === "search_blocks"
        ? [block("a", "Plan de lancement v2"), block("b", "Plan de lancement")]
        : null,
    );
    expect(await runEx(":e plan de lancement")).toEqual({});
    expect(route()).toEqual({ type: "block", id: "b" });
  });

  it("creates a task and opens it", async () => {
    const created: unknown[] = [];
    mockIPC((command, args) => {
      if (command === "create_block") {
        created.push(args);
        return block("t", String((args as { title: string }).title), "task");
      }
      return null;
    });
    const result = await runEx(":task Appeler Camille");
    expect(created).toEqual([{ kind: "task", title: "Appeler Camille" }]);
    expect(result.message).toContain("Appeler Camille");
    expect(route()).toEqual({ type: "block", id: "t" });
  });

  it("changes the theme and reports unknown commands and options", async () => {
    await runEx(":set theme=light");
    expect(theme()).toBe("light");
    await runEx(":set theme=dark");
    expect(await runEx(":frobnicate")).toEqual({
      message: "Pas une commande : frobnicate",
      error: true,
    });
    expect((await runEx(":set color=red")).error).toBe(true);
  });

  it("refuses to close the last split", async () => {
    expect((await runEx(":q")).message).toContain("dernier split");
  });
});

describe("completeEx", () => {
  it("completes command names, then block titles", async () => {
    expect(await completeEx("vsp")).toBe("vsplit ");
    mockIPC((command) => (command === "search_blocks" ? [block("b", "Plan de lancement")] : null));
    expect(await completeEx(":e pla")).toBe("e Plan de lancement");
  });
});
