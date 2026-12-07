import { describe, expect, it } from "vitest";
import {
  back,
  closeFocused,
  currentRoute,
  focusPane,
  forward,
  initialLayout,
  type Layout,
  navigate,
  openInNewPane,
  parseLayout,
  type Route,
  splitFocused,
  toggleMaximize,
} from "./layout";

const docs: Route = { type: "module", module: "docs" };
const tasks: Route = { type: "module", module: "tasks" };
const block = (id: string): Route => ({ type: "block", id });

const routeOf = (layout: Layout, pane = layout.focused) => {
  const target = layout.panes[pane];
  if (!target) throw new Error(`no pane ${pane}`);
  return currentRoute(target);
};

describe("layout history", () => {
  it("navigates, goes back and forward", () => {
    let layout = navigate(navigate(initialLayout(), docs), block("a"));
    expect(routeOf(layout)).toEqual(block("a"));

    layout = back(layout);
    expect(routeOf(layout)).toEqual(docs);
    layout = forward(layout);
    expect(routeOf(layout)).toEqual(block("a"));
  });

  it("drops the forward history when navigating after going back", () => {
    let layout = navigate(navigate(initialLayout(), docs), tasks);
    layout = navigate(back(layout), block("a"));
    expect(forward(layout)).toEqual(layout);
    expect(layout.panes[0]?.history).toEqual([
      { type: "module", module: "home" },
      docs,
      block("a"),
    ]);
  });

  it("does not stack the same route twice", () => {
    const layout = navigate(navigate(initialLayout(), docs), docs);
    expect(layout.panes[0]?.history).toHaveLength(2);
  });

  it("stops at both ends of the history", () => {
    const layout = initialLayout();
    expect(back(layout)).toEqual(layout);
    expect(forward(layout)).toEqual(layout);
  });
});

describe("layout panes", () => {
  it("opens a pane to the right of the focused one and focuses it", () => {
    let layout = openInNewPane(initialLayout(), docs);
    layout = focusPane(layout, 0);
    layout = openInNewPane(layout, tasks);
    expect(layout.panes.map((pane) => currentRoute(pane))).toEqual([
      { type: "module", module: "home" },
      tasks,
      docs,
    ]);
    expect(layout.focused).toBe(1);
  });

  it("keeps each pane's history separate", () => {
    let layout = splitFocused(navigate(initialLayout(), docs));
    layout = navigate(layout, block("a"));
    expect(routeOf(layout, 0)).toEqual(docs);
    expect(routeOf(layout, 1)).toEqual(block("a"));
    expect(routeOf(back(layout), 1)).toEqual(docs);
  });

  it("reuses the last pane once four are open", () => {
    let layout = initialLayout();
    for (const id of ["a", "b", "c", "d", "e"]) layout = openInNewPane(layout, block(id));
    expect(layout.panes).toHaveLength(4);
    expect(routeOf(layout)).toEqual(block("e"));
  });

  it("closes the focused pane, focuses a neighbour, never closes the last one", () => {
    let layout = openInNewPane(openInNewPane(initialLayout(), docs), tasks);
    layout = closeFocused(layout);
    expect(layout.panes).toHaveLength(2);
    expect(routeOf(layout)).toEqual(docs);
    layout = closeFocused(closeFocused(layout));
    expect(layout.panes).toHaveLength(1);
  });

  it("clamps focus moves and toggles maximize only with several panes", () => {
    expect(toggleMaximize(initialLayout()).maximized).toBe(false);
    const layout = openInNewPane(initialLayout(), docs);
    expect(focusPane(layout, 9).focused).toBe(1);
    expect(focusPane(layout, -3).focused).toBe(0);
    expect(toggleMaximize(layout).maximized).toBe(true);
    expect(closeFocused(toggleMaximize(layout)).maximized).toBe(false);
  });
});

describe("parseLayout", () => {
  it("round-trips a valid layout", () => {
    const layout = openInNewPane(navigate(initialLayout(), docs), block("a"));
    expect(parseLayout(JSON.parse(JSON.stringify(layout)))).toEqual(layout);
  });

  it("drops malformed panes and routes and falls back to home", () => {
    expect(parseLayout("nope").panes).toHaveLength(1);
    const parsed = parseLayout({
      panes: [
        {
          id: "p1",
          history: [{ type: "module", module: "nope" }, docs, { type: "block" }],
          index: 7,
        },
        { id: 3, history: [] },
      ],
      focused: 5,
      maximized: true,
    });
    expect(parsed.panes).toEqual([{ id: "p1", history: [docs], index: 0 }]);
    expect(parsed.focused).toBe(0);
    expect(parsed.maximized).toBe(false);
  });
});
